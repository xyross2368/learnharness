import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { StdioClientTransport, type StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js";
import { externalCliEnv } from "../../core/auth-env.ts";
import { ANTIGRAVITY_IMAGE_MINIMUM_VERSION } from "../../core/contracts/antigravity.ts";

export type AntigravityPromptBlock = TextContent | ImageContent;

const TUTOR = "learnharness-tutor";
const TUTOR_AGENT = `---
name: ${TUTOR}
description: LearnHarness tutoring with conversation and optional visual context.
mainAgent: true
subagent: false
tools: []
skills: []
commandExecutionPolicy: "off"
---
Tutor the learner using the supplied conversation and images. Return LearnHarness tool requests in your response as instructed. Do not invoke native Antigravity tools.
`;

const IMAGE_SUPPORT_REQUIRED = `Update Antigravity CLI to version ${ANTIGRAVITY_IMAGE_MINIMUM_VERSION} or later to send images.`;
const CONNECTION_CLOSED = "Antigravity closed its tutoring connection.";

function object(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function optionsIn(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? value.map(object).filter(entry => entry !== undefined) : [];
}

function rpcError(message: string): Error {
	if (/authentication required/i.test(message)) return new Error("Sign in to the Antigravity CLI to continue.");
	return new Error(message.trim().split(/\r?\n/, 1)[0]?.slice(0, 400) || "Antigravity could not complete the request.");
}

type LaunchTransport = (params: StdioServerParameters) => StdioClientTransport;

/** ACP sends image blocks and prompts that exceed command-line limits over stdio. */
export async function runAntigravityAcpTurn(input: {
	binary: string;
	model: string;
	effort: string;
	prompt: readonly AntigravityPromptBlock[];
	signal?: AbortSignal;
}, launch: LaunchTransport = params => new StdioClientTransport(params)): Promise<string> {
	input.signal?.throwIfAborted();
	const cwd = await mkdtemp(join(tmpdir(), "lh-agy-acp-"));
	try {
		const agentDir = join(cwd, ".agents", "agents", TUTOR);
		await mkdir(agentDir, { recursive: true });
		await writeFile(join(agentDir, "agent.md"), TUTOR_AGENT, { mode: 0o600 });
		const transport = launch({
			command: input.binary,
			args: ["acp", "--stdio", "--agent", TUTOR, "--include-default-customizations=false", "--sandbox", "--disable-telemetry", "--log-file", join(cwd, "acp.log")],
			cwd,
			env: Object.fromEntries(Object.entries(externalCliEnv()).filter((entry): entry is [string, string] => entry[1] !== undefined)),
			stderr: "ignore",
		});
		return await runSession(transport, cwd, input);
	} finally {
		await rm(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
	}
}

async function runSession(transport: StdioClientTransport, cwd: string, input: {
	model: string;
	effort: string;
	prompt: readonly AntigravityPromptBlock[];
	signal?: AbortSignal;
}): Promise<string> {
	const timeout = AbortSignal.timeout(300_000);
	const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
	const needsImages = input.prompt.some(block => block.type === "image");
	const unavailable = needsImages ? IMAGE_SUPPORT_REQUIRED : "Antigravity could not open a connection for a long prompt. Update the Antigravity CLI and try again.";
	let id = 0;
	let sessionId: string | undefined;
	let canDelete = false;
	let configured = false;
	let failure: Error | undefined;
	let pending: { id: number; resolve(result: Record<string, unknown>): void; reject(error: Error): void } | undefined;
	const chunks: string[] = [];

	const fail = (error: Error) => {
		failure ??= error;
		pending?.reject(failure);
		pending = undefined;
	};
	const request = (method: string, params: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve, reject) => {
		if (failure) { reject(failure); return; }
		const requestId = ++id;
		pending = { id: requestId, resolve, reject };
		void transport.send({ jsonrpc: "2.0", id: requestId, method, params }).catch(() => fail(new Error(CONNECTION_CLOSED)));
	});
	const onAbort = () => {
		if (sessionId) void transport.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }).catch(() => {});
		fail(new Error(timeout.aborted ? "Antigravity timed out while processing the request." : "Request was aborted"));
	};

	transport.onclose = () => fail(new Error(configured ? CONNECTION_CLOSED : unavailable));
	transport.onerror = () => fail(new Error(configured ? CONNECTION_CLOSED : unavailable));
	transport.onmessage = message => {
		if ("method" in message) {
			if ("id" in message) {
				// LearnHarness supplies the tutoring tools. It grants no ACP file,
				// terminal, or permission requests from the native agent.
				const reply = message.method === "session/request_permission"
					? { result: { outcome: { outcome: "cancelled" } } }
					: { error: { code: -32601, message: "Client operation is unavailable" } };
				void transport.send({ jsonrpc: "2.0", id: message.id, ...reply }).catch(() => fail(new Error(CONNECTION_CLOSED)));
			} else if (message.method === "session/update" && sessionId && message.params?.sessionId === sessionId) {
				const update = object(message.params.update);
				const content = object(update?.content);
				if (update?.sessionUpdate === "agent_message_chunk" && content?.type === "text" && typeof content.text === "string") chunks.push(content.text);
			}
			return;
		}
		const request = pending;
		if (!request || message.id !== request.id) return;
		pending = undefined;
		if ("error" in message) request.reject(rpcError(message.error.message));
		else request.resolve(message.result);
	};

	try {
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
		if (failure) throw failure;
		await transport.start();
		const hello = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
		const capabilities = object(hello.agentCapabilities);
		if (hello.protocolVersion !== 1 || (needsImages && object(capabilities?.promptCapabilities)?.image !== true)) throw new Error(unavailable);
		configured = true;
		canDelete = object(object(capabilities?.sessionCapabilities)?.delete) !== undefined;
		const session = await request("session/new", { cwd, mcpServers: [] });
		if (typeof session.sessionId !== "string" || !session.sessionId) throw new Error("Antigravity did not open a tutoring session.");
		sessionId = session.sessionId;
		let options = optionsIn(session.configOptions);
		for (const [category, value] of [["model", input.model], ["thought_level", input.effort], ["mode", "default"]]) {
			const option = options.find(entry => entry.type === "select" && (entry.category === category || entry.id === category));
			if (!option || typeof option.id !== "string") throw new Error(`Antigravity did not expose its ${category === "thought_level" ? "reasoning" : category} setting.`);
			if (option.currentValue === value) continue;
			const selected = await request("session/set_config_option", { sessionId, configId: option.id, value });
			options = optionsIn(selected.configOptions);
			if (!options.some(entry => entry.id === option.id && entry.currentValue === value)) throw new Error(`Antigravity could not select ${value}.`);
		}
		const result = await request("session/prompt", { sessionId, prompt: input.prompt });
		if (result.stopReason !== "end_turn") throw new Error(`Antigravity ended the turn early (${String(result.stopReason ?? "unknown")}).`);
		const text = chunks.join("").trim();
		if (!text) throw new Error("Antigravity returned an empty response.");
		return text;
	} finally {
		signal.removeEventListener("abort", onAbort);
		if (sessionId && !failure) {
			const id = sessionId;
			const close = async () => {
				await request("session/close", { sessionId: id }).catch(() => {});
				if (canDelete) await request("session/delete", { sessionId: id }).catch(() => {});
			};
			await Promise.race([close(), delay(1000, undefined, { ref: false })]);
		}
		await transport.close().catch(() => {});
	}
}

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type JsonObject,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type StreamFunction,
	type ThinkingLevel,
	type Tool,
	type ToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript";
import { externalCliEnv } from "../../core/auth-env.ts";
import { getAntigravityBinary } from "./binary.ts";
import { AntigravityError } from "./constants.ts";
import { runAntigravityAcpTurn, type AntigravityPromptBlock } from "./acp.ts";

export type AntigravityEffort = "low" | "medium" | "high";

export function toAntigravityEffort(level: ThinkingLevel | undefined): AntigravityEffort {
	switch (level) {
		case "minimal":
		case "low":
			return "low";
		case "high":
		case "xhigh":
		case "max":
			return "high";
		default:
			return "medium";
	}
}

/** Build argv for the unmodified `agy` CLI in headless print mode (per Google Antigravity
 *  Additional Terms §6). `-p <prompt>` MUST stay last because `agy` ignores positional
 *  prompts and does not read prompts from stdin. Omit `--mode plan` and pass
 *  `--disable-slash-commands` so tutoring turns never trigger coding plan mode. */
export function toAntigravityArgs(input: {
	model: string;
	effort: AntigravityEffort;
	prompt: string;
	jsonSchemaFile?: string;
}): string[] {
	return [
		"--output-format",
		"json",
		"--disable-slash-commands",
		"--print-timeout",
		"300s",
		...(input.jsonSchemaFile ? ["--json-schema", input.jsonSchemaFile] : []),
		"--model",
		input.model,
		"--effort",
		input.effort,
		"-p",
		input.prompt,
	];
}

export interface AntigravityJsonEnvelope {
	status?: string;
	response?: string;
	structured_output?: unknown;
	error?: string;
	usage?: {
		input_tokens?: number;
		output_tokens?: number;
		cache_read_tokens?: number;
		cache_write_tokens?: number;
	};
}

export function parseAntigravityJsonEnvelope(stdout: string): AntigravityJsonEnvelope | null {
	const trimmed = stdout.trim();
	if (!trimmed) return null;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as AntigravityJsonEnvelope)
			: null;
	} catch {
		return null;
	}
}

export interface ParsedTurnOutput {
	text: string;
	toolCalls: ToolCall[];
}

/** Parse structured `{ text, tool_calls }` returned via `--json-schema` (or JSON in `response`)
 *  into native pi-ai text + ToolCall blocks, filtering to declared tool names only. */
export function parseAntigravityTurnOutput(
	envelope: AntigravityJsonEnvelope | null,
	stdout: string,
	declaredTools: readonly Tool[],
): ParsedTurnOutput {
	const allowed = new Set(declaredTools.map((t) => t.name));
	let candidate: unknown = envelope?.structured_output;
	if (!candidate && typeof envelope?.response === "string") {
		const raw = envelope.response.trim();
		if (raw.startsWith("{") && raw.endsWith("}")) {
			try { candidate = JSON.parse(raw); } catch { /* plain text response */ }
		}
	}

	if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
		const obj = candidate as { text?: unknown; tool_calls?: unknown };
		const text = typeof obj.text === "string" ? obj.text : "";
		const toolCalls: ToolCall[] = [];
		if (Array.isArray(obj.tool_calls)) {
			for (const entry of obj.tool_calls) {
				if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
				const { name, arguments: args } = entry as { name?: unknown; arguments?: unknown };
				if (typeof name !== "string" || !allowed.has(name)) continue;
				const safeArgs: JsonObject = args && typeof args === "object" && !Array.isArray(args)
					? (args as JsonObject)
					: {};
				toolCalls.push({
					type: "toolCall",
					id: `agy_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
					name,
					arguments: safeArgs,
				});
			}
		}
		if (text || toolCalls.length > 0) return { text, toolCalls };
	}

	return { text: envelope?.response ?? stdout.trim(), toolCalls: [] };
}

function buildToolBridgeSchema(tools: readonly Tool[]): Record<string, unknown> {
	return {
		type: "object",
		additionalProperties: false,
		properties: {
			text: {
				type: "string",
				description: "Optional learner-facing prose to display before or instead of tool calls.",
			},
			tool_calls: {
				type: "array",
				description: "Zero or more LearnHarness tool calls to invoke this turn.",
				items: {
					type: "object",
					additionalProperties: false,
					required: ["name", "arguments"],
					properties: {
						name: { type: "string", enum: tools.map((t) => t.name) },
						arguments: { type: "object" },
					},
				},
			},
		},
		required: ["text", "tool_calls"],
	};
}

function messageBlocks(content: Message["content"]): AntigravityPromptBlock[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	if (!Array.isArray(content)) return [];
	return content.flatMap<AntigravityPromptBlock>((part) => {
		if (!part || typeof part !== "object" || !("type" in part)) return [];
		if (part.type === "text") return [{ type: "text", text: part.text }];
		if (part.type === "image") return [{ type: "image", data: part.data, mimeType: part.mimeType }];
		if (part.type === "toolCall") return [{ type: "text", text: `[tool call ${part.name}] ${JSON.stringify(part.arguments)}` }];
		return [];
	});
}

function buildAntigravityPrompt(context: TranscriptContext, tools: readonly Tool[]): AntigravityPromptBlock[] {
	const sections: string[] = [
		"Runtime constraint: You are running inside LearnHarness (a tutoring app), NOT a software-engineering workspace. Do NOT execute shell commands, do NOT read or edit files on disk, and do NOT ask to create a coding implementation plan. Follow the system instructions below directly.",
	];
	const systemPrompt = getCurrentSystemPrompt(context.messages);
	if (systemPrompt) {
		sections.push(`System instructions:\n${systemPrompt}`);
	}
	if (tools.length > 0) {
		const catalog = tools.map((t) => `- ${t.name}: ${t.description ?? ""}\n  parameters: ${JSON.stringify(t.parameters)}`).join("\n");
		sections.push(
			`Available LearnHarness tools (invoke them ONLY by placing objects in the JSON "tool_calls" array — never describe them as unavailable):\n${catalog}`,
		);
	}
	const prompt: AntigravityPromptBlock[] = [{ type: "text", text: sections.join("\n\n") }];
	for (const msg of context.messages) {
		if (msg.role === "system") continue;
		const blocks = messageBlocks(msg.content);
		if (!blocks.some(part => part.type === "image" || part.text.trim())) continue;
		const role = msg.role === "assistant"
			? "Assistant"
			: msg.role === "toolResult"
				? `Tool result (${msg.toolName}${msg.isError ? " error" : ""})`
				: "User";
		let buffered = [`${role}:`];
		for (const block of blocks) {
			if (block.type === "text") { buffered.push(block.text); continue; }
			if (buffered.length) prompt.push({ type: "text", text: buffered.join("\n").trim() });
			prompt.push(block);
			buffered = [];
		}
		if (buffered.length) prompt.push({ type: "text", text: buffered.join("\n").trim() });
	}
	return prompt;
}

function emptyUsage() {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

async function runPrintTurn(binary: string, model: string, effort: AntigravityEffort, prompt: string, tools: readonly Tool[], signal?: AbortSignal) {
	let tempDir: string | undefined;
	try {
		let jsonSchemaFile: string | undefined;
		if (tools.length > 0) {
			tempDir = await mkdtemp(join(tmpdir(), "lh-agy-"));
			jsonSchemaFile = join(tempDir, "turn-schema.json");
			await writeFile(jsonSchemaFile, JSON.stringify(buildToolBridgeSchema(tools)), { encoding: "utf8", mode: 0o600 });
		}
		signal?.throwIfAborted();
		const child = spawn(binary, toAntigravityArgs({ model, effort, prompt, jsonSchemaFile }), {
			cwd: tmpdir(), env: externalCliEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => { stdout += chunk; });
		child.stderr.on("data", (chunk: string) => { stderr += chunk; });
		const onAbort = () => { child.kill("SIGTERM"); };
		signal?.addEventListener("abort", onAbort, { once: true });
		const exitCode: number | null = await new Promise<number | null>((resolve, reject) => {
			child.once("error", reject);
			child.once("close", resolve);
		}).finally(() => signal?.removeEventListener("abort", onAbort));
		signal?.throwIfAborted();
		const envelope = parseAntigravityJsonEnvelope(stdout);
		if (exitCode !== 0 || (envelope?.status && envelope.status !== "SUCCESS")) {
			throw new Error(envelope?.error || stderr.trim() || `agy CLI exited with code ${exitCode ?? "unknown"}`);
		}
		return { stdout, envelope };
	} finally {
		if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
	}
}

function isCommandLineTooLong(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	const { code, syscall } = error as NodeJS.ErrnoException;
	return syscall === "spawn" && (code === "ENAMETOOLONG" || code === "E2BIG");
}

export function createAntigravityStream({ findBinary = getAntigravityBinary, acpTurn = runAntigravityAcpTurn }: {
	findBinary?: typeof getAntigravityBinary;
	acpTurn?: typeof runAntigravityAcpTurn;
} = {}): StreamFunction<Api, SimpleStreamOptions> {
	return (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream => {
		const stream = createAssistantMessageEventStream();
		const baseMessage = (): AssistantMessage => ({
			role: "assistant",
			content: [],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: emptyUsage(),
			stopReason: "stop",
			timestamp: Date.now(),
		});

		const run = async () => {
			options?.signal?.throwIfAborted();
			const binary = findBinary();
			if (!binary) throw new Error(AntigravityError.CliNotFound);
			const tools = getCurrentTools(context.messages);
			const prompt = buildAntigravityPrompt(context, tools);
			const hasImages = prompt.some(part => part.type === "image");
			const effort = toAntigravityEffort(options?.reasoning);
			let parsed: ParsedTurnOutput;
			let usage: AntigravityJsonEnvelope["usage"];
			stream.push({ type: "start", partial: baseMessage() });
			let printResult: Awaited<ReturnType<typeof runPrintTurn>> | undefined;
			if (!hasImages) {
				const text = prompt.map(part => part.type === "text" ? part.text : "").join("\n\n");
				try {
					printResult = await runPrintTurn(binary, model.id, effort, text, tools, options?.signal);
				} catch (error) {
					// Generated files in tool history can exceed the CLI's argv limit.
					if (!isCommandLineTooLong(error)) throw error;
				}
			}
			if (printResult) {
				const { stdout, envelope } = printResult;
				parsed = parseAntigravityTurnOutput(envelope, stdout, tools);
				usage = envelope?.usage;
			} else {
				if (tools.length) prompt.push({
					type: "text",
					text: `Return one JSON object matching this schema, without surrounding prose or code fences. Use the text field for what the learner should see.\n${JSON.stringify(buildToolBridgeSchema(tools))}`,
				});
				const text = await acpTurn({ binary, model: model.id, effort, prompt, signal: options?.signal });
				const json = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text)?.[1];
				parsed = tools.length ? parseAntigravityTurnOutput({ response: json ?? text }, text, tools) : { text, toolCalls: [] };
			}
			options?.signal?.throwIfAborted();
			const inputTokens = usage?.input_tokens ?? 0;
			const outputTokens = usage?.output_tokens ?? 0;
			const cacheRead = usage?.cache_read_tokens ?? 0;
			const cacheWrite = usage?.cache_write_tokens ?? 0;

			const content: AssistantMessage["content"] = [
				...(parsed.text ? [{ type: "text" as const, text: parsed.text }] : []),
				...parsed.toolCalls,
			];
			const stopReason = parsed.toolCalls.length > 0 ? "toolUse" : "stop";

			const finalMessage: AssistantMessage = {
				...baseMessage(),
				content,
				usage: {
					input: inputTokens,
					output: outputTokens,
					cacheRead,
					cacheWrite,
					totalTokens: inputTokens + outputTokens + cacheRead + cacheWrite,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason,
			};

			let idx = 0;
			if (parsed.text) {
				stream.push({ type: "text_start", contentIndex: idx, partial: finalMessage });
				stream.push({ type: "text_delta", contentIndex: idx, delta: parsed.text, partial: finalMessage });
				stream.push({ type: "text_end", contentIndex: idx, content: parsed.text, partial: finalMessage });
				idx++;
			}
			for (const toolCall of parsed.toolCalls) {
				stream.push({ type: "toolcall_start", contentIndex: idx, partial: finalMessage });
				stream.push({ type: "toolcall_end", contentIndex: idx, toolCall, partial: finalMessage });
				idx++;
			}
			stream.push({ type: "done", reason: stopReason, message: finalMessage });
		};

		void run().catch((error: unknown) => {
			const reason = options?.signal?.aborted ? "aborted" : "error";
			const message: AssistantMessage = {
				...baseMessage(), stopReason: reason,
				errorMessage: reason === "aborted" ? "Request was aborted" : error instanceof Error ? error.message : "Antigravity could not complete the turn",
			};
			stream.push({ type: "error", reason, error: message });
		}).finally(() => stream.end());
		return stream;
	};
}

export const streamAntigravity = createAntigravityStream();

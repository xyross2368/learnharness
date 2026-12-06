import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeContext, type Tool } from "@earendil-works/pi-ai";
import { StdioClientTransport, type StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js";
import { runAntigravityAcpTurn } from "../src/agent/antigravity/acp.ts";
import { resolveAntigravityBinary } from "../src/agent/antigravity/binary.ts";
import { inspectAntigravityInstallation } from "../src/agent/antigravity/installation.ts";
import { ANTIGRAVITY_MODELS } from "../src/agent/antigravity/provider.ts";
import {
	createAntigravityStream,
	parseAntigravityJsonEnvelope,
	parseAntigravityTurnOutput,
	toAntigravityArgs,
	toAntigravityEffort,
} from "../src/agent/antigravity/stream.ts";
import { ANTIGRAVITY_MINIMUM_VERSION } from "../src/core/contracts/antigravity.ts";

const longHtml = `<html>${"x".repeat(300_000)}</html>`;

function fakeAcp(params: StdioServerParameters, supportsImages: boolean, longText = false): StdioClientTransport {
	const script = `
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
let model = "different-model";
let effort = "low";
const configOptions = () => [
  { type: "select", id: "model", category: "model", currentValue: model },
  { type: "select", id: "thought_level", category: "thought_level", currentValue: effort },
  { type: "select", id: "mode", category: "mode", currentValue: "default" },
];
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    assert.deepEqual(params.clientCapabilities, {});
    send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: ${supportsImages} } } } });
  } else if (method === "session/new") {
    assert.ok(${supportsImages || longText}, "must negotiate images before opening an image session");
    assert.equal(params.cwd, process.cwd());
    assert.deepEqual(params.mcpServers, []);
    send({ id, result: { sessionId: "test-session", configOptions: configOptions() } });
  } else if (method === "session/set_config_option") {
    if (params.configId === "model") model = params.value;
    if (params.configId === "thought_level") effort = params.value;
    send({ id, result: { configOptions: configOptions() } });
  } else if (method === "session/prompt") {
    assert.equal(model, "gemini-4-hydrogen");
    assert.equal(effort, "high");
    if (${longText}) {
      assert.ok(params.prompt.every(part => part.type === "text"));
      assert.ok(params.prompt.some(part => part.text === "Tool result (write_demo):\\n<html>" + "x".repeat(300_000) + "</html>"));
    } else {
      assert.deepEqual(params.prompt.filter(part => part.type === "image"), [
        { type: "image", mimeType: "image/png", data: "AQID" },
        { type: "image", mimeType: "image/jpeg", data: "BAUG" },
      ]);
      const userImage = params.prompt.findIndex(part => part.type === "image");
      assert.equal(params.prompt[userImage - 1].text, "User:");
      const toolImage = params.prompt.findLastIndex(part => part.type === "image");
      assert.equal(params.prompt[toolImage - 1].text, "Tool result (read):");
      assert.equal(params.prompt[toolImage + 1].text, "User:\\nCheck both again");
    }
    const reply = JSON.stringify({ text: ${longText} ? "I can test the demo." : "I see both pictures.", tool_calls: [{ name: "probe", arguments: { question: "What changes?" } }] });
    for (const text of [reply.slice(0, 24), reply.slice(24)]) {
      send({ method: "session/update", params: { sessionId: "test-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
    }
    send({ id, result: { stopReason: "end_turn" } });
  } else if (method === "session/close") {
    send({ id, result: {} });
  } else {
    assert.fail("Unexpected ACP message: " + method);
  }
}`;
	return new StdioClientTransport({ ...params, command: process.execPath, args: ["--input-type=module", "-e", script] });
}

describe("Antigravity CLI provider", () => {
	it("discovers agy binary on POSIX and Windows installer paths", () => {
		const posix = resolveAntigravityBinary({
			env: { PATH: "" },
			platform: "darwin",
			homeDir: "/Users/ada",
			cwd: "/Users/ada",
			isExecutable: (p) => p === "/Users/ada/.local/bin/agy",
		});
		assert.equal(posix, "/Users/ada/.local/bin/agy");

		const win = resolveAntigravityBinary({
			env: { PATH: "", LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local" },
			platform: "win32",
			homeDir: "C:\\Users\\ada",
			cwd: "C:\\Users\\ada",
			isExecutable: (p) => p === "C:\\Users\\ada\\AppData\\Local\\agy\\bin\\agy.exe",
		});
		assert.equal(win, "C:\\Users\\ada\\AppData\\Local\\agy\\bin\\agy.exe");
	});

	it("inspects agy version against ANTIGRAVITY_MINIMUM_VERSION", async () => {
		assert.deepEqual(
			await inspectAntigravityInstallation(() => null),
			{ state: "not-found", version: null, minimumVersion: ANTIGRAVITY_MINIMUM_VERSION },
		);
		assert.deepEqual(
			await inspectAntigravityInstallation(() => "/usr/local/bin/agy", async () => "agy 1.5.17\n"),
			{ state: "meets-minimum", version: "1.5.17", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION },
		);
		assert.deepEqual(
			await inspectAntigravityInstallation(() => "/usr/local/bin/agy", async () => "1.0.9"),
			{ state: "update-required", version: "1.0.9", minimumVersion: ANTIGRAVITY_MINIMUM_VERSION },
		);
	});

	it("exposes the newest Gemini 4 Antigravity models", () => {
		const ids = ANTIGRAVITY_MODELS.map((m) => m.id);
		assert.ok(ids.includes("gemini-4-neon"));
		assert.ok(ids.includes("gemini-4-hydrogen"));
		assert.ok(ids.includes("gemini-4-carbon"));
		assert.ok(ids.includes("gemini-4-argon"));
		assert.ok(ids.includes("gemini-3.8-flash"));
	});

	it("disables slash commands, omits --mode plan, and places -p <prompt> last", () => {
		const args = toAntigravityArgs({
			model: "gemini-4-neon",
			effort: toAntigravityEffort("high"),
			prompt: "Explain backpropagation",
			jsonSchemaFile: "/tmp/schema.json",
		});
		assert.equal(args.at(-2), "-p");
		assert.equal(args.at(-1), "Explain backpropagation");
		assert.ok(args.includes("--disable-slash-commands"));
		assert.ok(!args.includes("--mode"));
		assert.ok(args.includes("--json-schema"));
	});

	it("parses structured tool calls into pi-ai ToolCall blocks and ignores undeclared tools", () => {
		const envelope = parseAntigravityJsonEnvelope(JSON.stringify({
			status: "SUCCESS",
			structured_output: {
				text: "Let's check your baseline first.",
				tool_calls: [
					{ name: "probe", arguments: { question: "What is a derivative?" } },
					{ name: "not_a_real_tool", arguments: {} },
				],
			},
			usage: { input_tokens: 120, output_tokens: 45 },
		}));
		const declared = [{ name: "probe", description: "Probe", parameters: {} }] as unknown as Tool[];
		const parsed = parseAntigravityTurnOutput(envelope, "", declared);
		assert.equal(parsed.text, "Let's check your baseline first.");
		assert.equal(parsed.toolCalls.length, 1);
		assert.equal(parsed.toolCalls[0]?.name, "probe");
		assert.deepEqual(parsed.toolCalls[0]?.arguments, { question: "What is a derivative?" });
	});

	it("sends composer and tool-result images through ACP and preserves the LearnHarness tool bridge", async () => {
		const stream = createAntigravityStream({ findBinary: () => process.execPath, acpTurn: input => runAntigravityAcpTurn(input, params => fakeAcp(params, true)) });
		const model = ANTIGRAVITY_MODELS.find(candidate => candidate.id === "gemini-4-hydrogen")!;
		const tool = { name: "probe", description: "Probe", parameters: { type: "object" } } as Tool;
		const context = normalizeContext({ messages: [
			{ role: "system", content: "Teach the learner", toolsAdded: [tool], timestamp: 1 },
			{ role: "user", content: [{ type: "image", mimeType: "image/png", data: "AQID" }], timestamp: 2 },
			{ role: "toolResult", toolName: "read", toolCallId: "read_1", content: [{ type: "image", mimeType: "image/jpeg", data: "BAUG" }], isError: false, timestamp: 3 },
			{ role: "user", content: "Check both again", timestamp: 4 },
		] });
		const result = await stream(model, context, { reasoning: "high" }).result();
		assert.equal(result.stopReason, "toolUse", result.errorMessage);
		assert.deepEqual(result.content[0], { type: "text", text: "I see both pictures." });
		const call = result.content[1];
		assert.ok(call?.type === "toolCall");
		assert.equal(call.name, "probe");
		assert.deepEqual(call.arguments, { question: "What changes?" });
	});

	it("retries an oversized text tool history over ACP without dropping content or tool calls", async () => {
		const stream = createAntigravityStream({ findBinary: () => process.execPath, acpTurn: input => runAntigravityAcpTurn(input, params => fakeAcp(params, false, true)) });
		const model = ANTIGRAVITY_MODELS.find(candidate => candidate.id === "gemini-4-hydrogen")!;
		const tool = { name: "probe", description: "Probe", parameters: { type: "object" } } as Tool;
		const context = normalizeContext({ messages: [
			{ role: "system", content: "Teach the learner", toolsAdded: [tool], timestamp: 1 },
			{ role: "toolResult", toolName: "write_demo", toolCallId: "demo_1", content: [{ type: "text", text: longHtml }], isError: false, timestamp: 2 },
		] });
		const result = await stream(model, context, { reasoning: "high" }).result();
		assert.equal(result.stopReason, "toolUse", result.errorMessage);
		assert.deepEqual(result.content[0], { type: "text", text: "I can test the demo." });
		const call = result.content[1];
		assert.ok(call?.type === "toolCall");
		assert.equal(call.name, "probe");
		assert.deepEqual(call.arguments, { question: "What changes?" });
	});

	it("returns an explicit error when the Antigravity CLI cannot receive images", async () => {
		const stream = createAntigravityStream({ findBinary: () => process.execPath, acpTurn: input => runAntigravityAcpTurn(input, params => fakeAcp(params, false)) });
		const result = await stream(ANTIGRAVITY_MODELS[0]!, normalizeContext({ messages: [
			{ role: "user", content: [{ type: "image", mimeType: "image/png", data: "AQID" }], timestamp: 1 },
		] })).result();
		assert.equal(result.stopReason, "error");
		assert.match(result.errorMessage ?? "", /Update Antigravity CLI.*to send images/);
	});
});

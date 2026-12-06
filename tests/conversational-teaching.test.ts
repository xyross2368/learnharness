import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "lh-conversational-teaching-"));
process.env.LH_DATA_DIR = path.join(sandbox, "data");
process.env.LH_AUTH_FILE = path.join(sandbox, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { PUT } = await import("../app/api/chats/[id]/teaching-mode/route.ts");
const { POST } = await import("../app/api/chats/route.ts");
const { stores } = await import("../src/server/index.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

const change = (id: string, mode: string) => PUT(new Request(`http://localhost/api/chats/${id}/teaching-mode`, {
	method: "PUT", body: JSON.stringify({ mode }),
}), { params: Promise.resolve({ id }) });

it("creates optional conversational Teaching without changing legacy or Practice records", async () => {
	const create = async (body: object) => {
		const response = await POST(new Request("http://localhost/api/chats", { method: "POST", body: JSON.stringify(body) }));
		return stores.chatStore.getChat((await response.json()).id);
	};
	assert.equal((await create({ title: "Conversation", teachingMode: "conversational" }))?.teachingMode, "conversational");
	assert.equal((await create({ title: "Guided" }))?.teachingMode, undefined);
	const practice = await create({ title: "Practice", kind: "practice", teachingMode: "conversational" });
	assert.equal(practice?.teachingMode, undefined);
	assert.equal((await change(practice!.id, "conversational")).status, 400);
});

it("switches mode without touching the transcript and refuses to change an open question", async () => {
	const chat = stores.chatStore.createChat("Switch modes");
	const user: LhMessage = { id: "opening", role: "user", timestamp: 1, content: "Please explain the force law." };
	stores.chatStore.saveMessages(chat.id, [user]);
	assert.equal((await change(chat.id, "conversational")).status, 200);
	assert.deepEqual(stores.chatStore.getChat(chat.id)?.messages, [user]);
	assert.equal((await change(chat.id, "guided")).status, 200);
	assert.equal(stores.chatStore.getChat(chat.id)?.teachingMode, undefined);

	const question = {
		...fauxAssistantMessage([fauxToolCall("recall", { question: "What is a force?", correctAnswer: "A push or pull." }, { id: "pending-recall" })]),
		id: "question",
	};
	stores.chatStore.saveMessages(chat.id, [user, question]);
	assert.equal((await change(chat.id, "conversational")).status, 409);
	assert.equal(stores.chatStore.getChat(chat.id)?.teachingMode, undefined);
	assert.deepEqual(stores.chatStore.getChat(chat.id)?.messages, [user, question]);
});

it("uses conversational instructions and supporting tools without the guided question tools", () => {
	const faux = createFauxCore({ tokenSize: { min: 64, max: 64 } });
	const chat = stores.chatStore.createChat("Agent mode");
	const ctx = { chatId: chat.id, chatStore: stores.chatStore, jobStore: stores.jobStore, spawn() {} };
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const guided = createTeacherAgent(ctx, { engine });
	const conversational = createTeacherAgent(ctx, { engine, conversationalTeaching: true });
	const actual = conversational.state.tools.map(tool => tool.name);
	assert.match(conversational.state.systemPrompt, /Answer the learner's question directly/);
	assert.doesNotMatch(conversational.state.systemPrompt, /## The plan map/);
	for (const tool of ["quiz", "ask_user_question", "plan_init"]) {
		assert.ok(guided.state.tools.some(candidate => candidate.name === tool), `guided teacher has ${tool}`);
		assert.ok(!actual.includes(tool), `conversation excludes ${tool}`);
	}
	assert.ok(!actual.includes("explain"));
	for (const tool of ["read", "demo", "visual"]) assert.ok(actual.includes(tool));
});

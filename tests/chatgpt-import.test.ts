import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
	CHATGPT_EXPORT_MAX_BYTES, chatGptMarkdown, chatGptRecord, normalizeChatGptMath, parseChatGptExport,
} from "../src/core/chatgpt-import.ts";

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chatgpt-import-test-"));
process.env.LH_DATA_DIR = path.join(sandbox, "data");
process.env.LH_AUTH_FILE = path.join(sandbox, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { POST } = await import("../app/api/chats/import/chatgpt/route.ts");
const { stores, sourceDirectory } = await import("../src/server/index.ts");
after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

function node(parent: string | null, role: string, parts: unknown[], content_type = "text") {
	return { parent, message: { author: { role }, create_time: 1760000000, content: { content_type, parts } } };
}

function exported(id: string, title = "STEM discussion", active?: string) {
	return {
		id, title, create_time: 1760000000, update_time: 1760000001, current_node: active,
		mapping: {
			root: { parent: null, message: null },
			ask: node("root", "user", ["Why \\(F=ma\\)?"]),
			unused: node("ask", "assistant", ["Off branch"]),
			superseded: node("unused", "user", ["Longer unused branch"]),
			active: node("ask", "assistant", ["Use the force law:", "\\[F=ma\\]", { content_type: "image_asset_pointer" }], "multimodal_text"),
			orphan: node("missing", "assistant", ["Orphan"]),
			cycleA: node("cycleB", "assistant", ["Bad"]),
			cycleB: node("cycleA", "user", ["Cycle"]),
		},
	};
}

describe("ChatGPT export parsing", () => {
	it("copies the active branch and multimodal text, preserving code and noting omitted images", () => {
		const [conversation] = parseChatGptExport([exported("physics", "Forces", "active")]);
		assert.ok(conversation);
		assert.equal(conversation.turns.length, 2);
		assert.equal(conversation.turns[0]!.text, "Why $F=ma$?");
		assert.match(conversation.turns[1]!.text, /\$\$\nF=ma\n\$\$/);
		assert.match(conversation.turns[1]!.text, /Non-text content/);
		assert.doesNotMatch(conversation.turns.map(turn => turn.text).join(" "), /Off branch|Orphan|Cycle/);
		assert.equal(normalizeChatGptMath("Code: `\\(x\\)` and math \\(y\\)."), "Code: `\\(x\\)` and math $y$.");
		const record = chatGptRecord(conversation, "chat_fixture");
		assert.equal(record.version, 2);
		assert.equal(record.chatgptId, "physics");
		assert.match(chatGptMarkdown(record), /# Forces/);
		assert.match(chatGptMarkdown(record), /\$F=ma\$/);
	});

	it("falls back to the longest valid branch and deduplicates repeated export rows", () => {
		const [conversation, extra] = parseChatGptExport([exported("same"), exported("same"), null, { id: "bad" }]);
		assert.equal(extra, undefined);
		assert.equal(conversation?.turns.length, 3);
		assert.equal(conversation.turns.at(-1)?.text, "Longer unused branch");
	});
});

const endpoint = "http://localhost:4141/api/chats/import/chatgpt";
const jsonRequest = (body: unknown) => new Request(endpoint, {
	method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

describe("ChatGPT import route", () => {
	it("previews, imports only selected chats, places them in a folder, and leaves later edits intact", async () => {
		const conversations = [exported("choose", "Chosen", "active"), exported("skip", "Skipped")];
		const preview = await POST(jsonRequest(conversations));
		assert.equal(preview.status, 200);
		const { conversations: rows } = await preview.json();
		assert.equal(rows.length, 2);
		assert.deepEqual(rows[0], { chatgptId: "choose", title: "Chosen", updatedAt: new Date(1760000001000).toISOString(), messageCount: 2, alreadyImported: false });
		const empty = await POST(jsonRequest({ mode: "import", selectedIds: [], conversations }));
		assert.deepEqual((await empty.json()).imported, []);
		const form = new FormData();
		form.append("file", new File([JSON.stringify(conversations)], "conversations.json"));
		form.append("options", JSON.stringify({ mode: "import", selectedIds: ["choose"], folderName: "Study imports" }));
		const result = await POST(new Request(endpoint, { method: "POST", body: form }));
		assert.equal(result.status, 200);
		const { imported, skipped, warnings } = await result.json();
		assert.equal(imported.length, 1);
		assert.equal(skipped, 0);
		assert.deepEqual(warnings, []);
		const id = imported[0].id;
		assert.equal(stores.chatStore.getChat(id)?.messages.length, 2);
		assert.equal(stores.chatStore.listChats().length, 1);
		const { organization } = sourceDirectory.read();
		assert.equal(organization.folders.find(folder => folder.id === organization.placements[id]?.folderId)?.name, "Study imports");

		stores.chatStore.renameChat(id, "Renamed in LearnHarness");
		const duplicate = await POST(jsonRequest({ mode: "import", selectedIds: ["choose"], conversations }));
		assert.deepEqual(await duplicate.json(), { imported: [], skipped: 1, warnings: [] });
		assert.equal(stores.chatStore.getChat(id)?.title, "Renamed in LearnHarness");
		assert.equal((await (await POST(jsonRequest(conversations))).json()).conversations[0].alreadyImported, true);
	});

	it("handles concurrent imports without replacing the first copy", async () => {
		const request = { mode: "import", conversations: [exported("concurrent", "Concurrent")] };
		const results = await Promise.all([POST(jsonRequest(request)), POST(jsonRequest(request))]);
		const bodies = await Promise.all(results.map(result => result.json()));
		assert.equal(bodies.reduce((count, body) => count + body.imported.length, 0), 1);
		assert.equal(bodies.reduce((count, body) => count + body.skipped, 0), 1);
	});

	it("keeps the copied chat when optional Knowledge Graph extraction is refused", async () => {
		const response = await POST(jsonRequest({
			mode: "import", conversations: [exported("graph-refusal", "Graph refusal")], extractToGraph: true,
		}));
		const { imported, warnings } = await response.json();
		assert.equal(imported[0].graph, "failed");
		assert.ok(stores.chatStore.getChat(imported[0].id));
		assert.match(warnings[0], /Knowledge Graph for Graph refusal/);
	});

	it("refuses malformed, oversized, and cross-site requests", async () => {
		assert.equal((await POST(new Request(endpoint, { method: "POST", body: "{" }))).status, 400);
		assert.equal((await POST(jsonRequest({ mode: "unknown", conversations: [] }))).status, 400);
		assert.equal((await POST(new Request(endpoint, { method: "POST", body: "[]", headers: {
			"content-length": String(CHATGPT_EXPORT_MAX_BYTES + 1),
		} }))).status, 413);
		assert.equal((await POST(new Request(endpoint, { method: "POST", body: "[]", headers: {
			origin: "http://elsewhere.invalid",
		} }))).status, 403);
	});
});

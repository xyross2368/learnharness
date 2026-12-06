import { createHash } from "node:crypto";
import { FormBodyLimitError, readBoundedBody, readBoundedFormData } from "../../lib/bounded-form-data.ts";
import {
	CHATGPT_EXPORT_MAX_BYTES, CHATGPT_IMPORT_FOLDER, chatGptMarkdown, chatGptRecord, parseChatGptExport,
	type ChatGptImportPreview, type ChatGptImportResult,
} from "../core/chatgpt-import.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { emit } from "../core/events.ts";
import { stores } from "./stores.ts";
import { sourceDirectory } from "./source-organization.ts";
import { extraction } from "./chat-handler.ts";

const MULTIPART_OVERHEAD = 1024 * 1024;
const GRAPH_WORKERS = 3;

function chatId(chatgptId: string): string {
	return `chat_chatgpt_${createHash("sha256").update(chatgptId).digest("hex")}`;
}

interface ImportRequest {
	mode: "preview" | "import";
	conversations: unknown;
	selectedIds?: Set<string>;
	folderName: string;
	extractToGraph: boolean;
}

function parameters(raw: unknown, conversations: unknown): ImportRequest {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid import options.");
	const options = raw as Record<string, unknown>;
	const { mode = "preview", selectedIds, folderName, extractToGraph = false } = options;
	if (mode !== "preview" && mode !== "import") throw new Error("Invalid import mode.");
	if (selectedIds !== undefined && (!Array.isArray(selectedIds) || !selectedIds.every(id => typeof id === "string"))) {
		throw new Error("Invalid ChatGPT conversation selection.");
	}
	if (folderName !== undefined && (typeof folderName !== "string" || folderName.length > 150 || /[\x00-\x1f]/.test(folderName))) {
		throw new Error("Enter a folder name of 150 characters or fewer.");
	}
	if (typeof extractToGraph !== "boolean") throw new Error("Invalid Knowledge Graph option.");
	return {
		mode, conversations, selectedIds: selectedIds ? new Set<string>(selectedIds) : undefined,
		folderName: folderName?.trim() || CHATGPT_IMPORT_FOLDER, extractToGraph,
	};
}

async function readImportRequest(request: Request): Promise<ImportRequest> {
	if (request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
		const form = await readBoundedFormData(request, CHATGPT_EXPORT_MAX_BYTES + MULTIPART_OVERHEAD, request.signal);
		const file = form.get("file");
		const options = form.get("options");
		if (!(file instanceof File)) throw new Error("Choose your conversations.json export.");
		if (file.size > CHATGPT_EXPORT_MAX_BYTES) throw new FormBodyLimitError();
		return parameters(typeof options === "string" ? JSON.parse(options) : {}, JSON.parse((await file.text()).replace(/^\uFEFF/, "")));
	}
	const text = new TextDecoder().decode(await readBoundedBody(request, CHATGPT_EXPORT_MAX_BYTES, request.signal));
	const json: unknown = JSON.parse(text);
	if (Array.isArray(json)) return parameters({}, json);
	return parameters(json, (json as { conversations?: unknown } | null)?.conversations);
}

function graphPath(record: ChatRecord): string {
	const name = record.title.replace(/[^\p{Letter}\p{Number} ._-]/gu, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 90);
	return `ChatGPT Import/${name || "Session"}--${record.id.slice(-12)}.md`;
}

async function extractChats(records: readonly ChatRecord[], result: ChatGptImportResult, signal: AbortSignal): Promise<void> {
	let next = 0;
	await Promise.all(Array.from({ length: Math.min(records.length, GRAPH_WORKERS) }, async () => {
		for (; next < records.length && !signal.aborted;) {
			const index = next++;
			const record = records[index]!;
			const row = result.imported[index]!;
			const filePath = graphPath(record);
			try {
				sourceDirectory.registerImport(filePath);
				await extraction.importNotes({ filePath, text: chatGptMarkdown(record) });
				row.graph = "completed";
			} catch (error) {
				row.graph = "failed";
				const detail = error instanceof Error ? error.message : "Import failed.";
				result.warnings.push(`Knowledge Graph for ${record.title}: ${detail}`);
			} finally {
				emit("sources-changed", {});
			}
		}
	}));
}

export async function handleChatGptImport(request: Request): Promise<Response> {
	let options: ImportRequest;
	let conversations: ReturnType<typeof parseChatGptExport>;
	try {
		options = await readImportRequest(request);
		conversations = parseChatGptExport(options.conversations);
	} catch (error) {
		const limited = error instanceof FormBodyLimitError;
		const message = limited ? "ChatGPT export exceeds the 50 MiB limit."
			: error instanceof SyntaxError ? "Could not read the ChatGPT export JSON."
				: error instanceof Error ? error.message : "Could not read the ChatGPT export.";
		return Response.json({ error: message }, { status: limited ? 413 : 400 });
	}

	if (options.mode === "preview") {
		const rows = conversations.map<ChatGptImportPreview>(({ chatgptId, title, updatedAt, turns }) => ({
			chatgptId, title, updatedAt, messageCount: turns.length,
			alreadyImported: stores.chatStore.getChat(chatId(chatgptId)) !== null,
		}));
		return Response.json({ conversations: rows });
	}

	const result: ChatGptImportResult = { imported: [], skipped: 0, warnings: [] };
	const records: ChatRecord[] = [];
	for (const conversation of conversations) {
		if (options.selectedIds && !options.selectedIds.has(conversation.chatgptId)) continue;
		try {
			const record = chatGptRecord(conversation, chatId(conversation.chatgptId));
			if (!stores.chatStore.createImportedChat(record)) {
				result.skipped++;
				continue;
			}
			result.imported.push({ id: record.id, title: record.title });
			records.push(record);
		} catch {
			result.warnings.push(`Could not save ${conversation.title}.`);
		}
	}
	if (records.length) {
		try {
			sourceDirectory.placeImportedChats(records.map(record => record.id), options.folderName);
		} catch {
			result.warnings.push("Chats were saved at the top level because the folder could not be written.");
		}
		emit("chats-changed", {});
		if (options.extractToGraph) await extractChats(records, result, request.signal);
	}
	return Response.json(result);
}

import { CURRENT_CHAT_VERSION, type ChatRecord } from "./contracts/chat.ts";
import { readContentSpans } from "./content-reader.ts";
import type { LhMessage } from "./native-messages.ts";
import { sessionMarkdown } from "./session-markdown.ts";

export const CHATGPT_EXPORT_MAX_BYTES = 50 * 1024 * 1024;
export const CHATGPT_IMPORT_FOLDER = "ChatGPT Import";

interface ImportedTurn {
	role: "user" | "assistant";
	text: string;
	timestamp: number;
}

export interface ChatGptConversation {
	chatgptId: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	turns: ImportedTurn[];
}

export interface ChatGptImportPreview {
	chatgptId: string;
	title: string;
	updatedAt: string;
	messageCount: number;
	alreadyImported: boolean;
}

export interface ChatGptImportResult {
	imported: { id: string; title: string; graph?: "completed" | "failed" }[];
	skipped: number;
	warnings: string[];
}

const ownRecord = (value: unknown): Record<string, unknown> | undefined =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function timestamp(value: unknown): number | undefined {
	return typeof value === "number" && value >= 0 && value <= 8.64e12 ? Math.round(value * 1000) : undefined;
}

export function normalizeChatGptMath(markdown: string): string {
	return readContentSpans(markdown).map(span => {
		if (span.kind !== "math" || !span.body.trim()) return span.raw;
		if (span.open === "\\(") return `$${span.body.trim()}$`;
		if (span.open === "\\[") return `\n\n$$\n${span.body.trim()}\n$$\n\n`;
		return span.raw;
	}).join("").trim();
}

interface BranchNode {
	id: string;
	parent: string | null;
	message: unknown;
}

function selectBranch(nodes: ReadonlyMap<string, BranchNode>, current: unknown): BranchNode[] {
	function walk(start: BranchNode | undefined): BranchNode[] {
		const branch: BranchNode[] = [];
		const seen = new Set<string>();
		for (let node = start; node; node = nodes.get(node.parent ?? "")) {
			if (seen.has(node.id)) return [];
			seen.add(node.id);
			branch.push(node);
			if (node.parent === null) return branch.reverse();
		}
		return [];
	}
	const selected = typeof current === "string" ? walk(nodes.get(current)) : [];
	if (selected.length) return selected;

	// Memoize parent depths so large or malformed export trees stay linear.
	const depths = new Map<string, number>();
	let deepest: BranchNode | undefined;
	let maxDepth = 0;
	for (const start of nodes.values()) {
		const path: BranchNode[] = [];
		const seen = new Set<string>();
		let node: BranchNode | undefined = start;
		let depth = 0;
		while (node) {
			const known = depths.get(node.id);
			if (known !== undefined) { depth = known; break; }
			if (seen.has(node.id)) { depth = 0; break; }
			seen.add(node.id);
			path.push(node);
			if (node.parent === null) { depth = 1; break; }
			node = nodes.get(node.parent);
		}
		// Zero marks a cycle or missing parent. A real root has depth 1.
		for (let index = path.length - 1; index >= 0; index--) {
			const entry = path[index]!;
			if (depth && entry.parent !== null) depth++;
			depths.set(entry.id, depth);
		}
		if (depth > maxDepth) {
			deepest = start;
			maxDepth = depth;
		}
	}
	return walk(deepest);
}

function readTurn(raw: unknown, fallback: number): ImportedTurn | null {
	const message = ownRecord(raw);
	const role = ownRecord(message?.author)?.role;
	if (!message || (role !== "user" && role !== "assistant")) return null;
	if (ownRecord(message.metadata)?.is_visually_hidden_from_conversation === true) return null;
	const content = ownRecord(message.content);
	if (!content) return null;
	const kind = content.content_type;
	if (kind === "thoughts" || kind === "reasoning_recap") return null;
	const parts: string[] = [];
	let omitted = false;
	if (kind === "text" || kind === "multimodal_text") {
		for (const part of Array.isArray(content.parts) ? content.parts : []) {
			const text = typeof part === "string" ? part : ownRecord(part)?.text;
			if (typeof text === "string") parts.push(text);
			else if (part != null) omitted = true;
		}
		if (!parts.length && typeof content.text === "string") parts.push(content.text);
	} else if (typeof kind === "string") {
		omitted = true;
	}
	const body = normalizeChatGptMath(parts.join("\n\n"));
	const attachmentNote = omitted ? "[Non-text content from the ChatGPT export was omitted.]" : "";
	const text = [body, attachmentNote].filter(Boolean).join("\n\n");
	return text ? { role, text, timestamp: timestamp(message.create_time) ?? fallback } : null;
}

export function parseChatGptExport(raw: unknown): ChatGptConversation[] {
	if (!Array.isArray(raw)) throw new Error("Choose the conversations.json file from your ChatGPT export.");
	const result = new Map<string, ChatGptConversation>();
	for (const item of raw) {
		const conversation = ownRecord(item);
		const chatgptId = conversation?.id ?? conversation?.conversation_id;
		const mapping = ownRecord(conversation?.mapping);
		if (!conversation || typeof chatgptId !== "string" || !chatgptId.trim() || !mapping || result.has(chatgptId)) continue;
		const nodes = new Map<string, BranchNode>();
		for (const [id, value] of Object.entries(mapping)) {
			const node = ownRecord(value);
			if (node && (node.parent === null || typeof node.parent === "string")) {
				nodes.set(id, { id, parent: node.parent, message: node.message });
			}
		}
		const started = timestamp(conversation.create_time);
		const branch = selectBranch(nodes, conversation.current_node);
		const turns = branch.flatMap(node => {
			const turn = readTurn(node.message, started ?? 0);
			return turn ? [turn] : [];
		});
		if (!turns.length) continue;
		const created = started ?? turns[0]!.timestamp;
		const updated = timestamp(conversation.update_time) ?? turns[turns.length - 1]!.timestamp;
		const title = typeof conversation.title === "string" ? conversation.title.trim() : "";
		result.set(chatgptId, {
			chatgptId, title: title || "Untitled session", turns,
			createdAt: new Date(created).toISOString(),
			updatedAt: new Date(Math.max(created, updated)).toISOString(),
		});
	}
	return [...result.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function chatGptRecord(conversation: ChatGptConversation, id: string): ChatRecord {
	const { chatgptId, title, createdAt, updatedAt, turns } = conversation;
	const messages = turns.map<LhMessage>((turn, index) => {
		const identity = { id: `${id}_m${index + 1}`, timestamp: turn.timestamp };
		if (turn.role === "user") return { ...identity, role: "user", content: turn.text };
		return {
			...identity, role: "assistant", content: [{ type: "text", text: turn.text }],
			api: "openai-completions", provider: "chatgpt-import", model: "imported", stopReason: "stop",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		};
	});
	return { id, chatgptId, title, createdAt, updatedAt, messages, version: CURRENT_CHAT_VERSION };
}

export function chatGptMarkdown(record: ChatRecord): string {
	return sessionMarkdown(record.messages, { title: record.title, anchors: false });
}

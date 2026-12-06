import { extractMistakes, MISTAKE_PAGE_SIZE, type StudyMistake } from "../core/mistake-vault.ts";
import { stores } from "./stores.ts";

export function readMistakeVault(request: Request): Response {
	const params = new URL(request.url).searchParams;
	const query = (params.get("q") ?? "").trim().toLowerCase().slice(0, 180);
	const number = Number(params.get("offset"));
	const offset = Number.isSafeInteger(number) && number >= 0 ? number : 0;
	const names = new Map(stores.graphStore.readNodes().map(node => [node.id, node.name]));
	const all: StudyMistake[] = [];
	for (const { id } of stores.chatStore.listChats()) {
		const chat = stores.chatStore.getChat(id);
		if (!chat) continue;
		for (const entry of extractMistakes(chat, names)) {
			if (!query || [entry.topic, entry.prompt, entry.text, entry.feedback, entry.correction].some(value => value?.toLowerCase().includes(query))) all.push(entry);
		}
	}
	all.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
	return Response.json({ entries: all.slice(offset, offset + MISTAKE_PAGE_SIZE), total: all.length }, { headers: { "Cache-Control": "no-store" } });
}

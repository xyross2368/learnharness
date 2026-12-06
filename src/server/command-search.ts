import { commandSearchRank, type CommandSearchItem } from "../core/command-search.ts";
import { sessionSummary } from "../core/session-summary.ts";
import { stores } from "./stores.ts";

export function searchStudyCommands(request: Request): Response {
	const query = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 120);
	const chats = stores.chatStore.listChats();
	const candidates: Array<CommandSearchItem & { score: number }> = [];
	const add = (item: CommandSearchItem, ...terms: string[]) => {
		const score = commandSearchRank(query, item.label, item.detail ?? "", ...terms);
		if (score >= 0) candidates.push({ ...item, score });
	};
	for (const summary of query ? chats : chats.slice(0, 8)) {
		const href = `/chat/${encodeURIComponent(summary.id)}`;
		add({ id: summary.id, kind: "chat", label: summary.title, href });
		if (!query) continue;
		const chat = stores.chatStore.getChat(summary.id);
		if (!chat) continue;
		const formulas = sessionSummary(chat.messages, chat.tree, chat.pinnedFormulas).formulas;
		for (const [index, formula] of formulas.entries()) {
			const searchText = formula.latex.replace(/\\([a-zA-Z]+)|[_^{}]/g, (_, command) => command ? ` ${command} ` : " ");
			add({ id: `${summary.id}-${index}`, kind: "formula", label: formula.latex.slice(0, 160), detail: summary.title, href: `${href}?sheet=1` }, searchText, "formula equation latex");
		}
	}
	if (query) for (const node of stores.graphStore.readNodes()) {
		add({ id: node.id, kind: "concept", label: node.name, detail: node.statement.slice(0, 220), href: `/?concept=${encodeURIComponent(node.id)}` }, ...(node.aliases ?? []));
	}
	const results = candidates.sort((a, b) => b.score - a.score).slice(0, 40).map(({ score, ...item }) => item);
	return Response.json({ results }, { headers: { "Cache-Control": "no-store" } });
}

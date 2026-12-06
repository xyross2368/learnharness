"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Command } from "cmdk";
import { CalculatorIcon, CommandIcon, MessageSquareIcon, WaypointsIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { openChatGptImport } from "@/components/chatgpt-import-dialog";
import { openMistakeVault } from "@/components/mistake-vault-dialog";
import { commandSearchRank, kbdEventForAction, type CommandSearchItem } from "@/src/core";

const row = "flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground";

export function CommandPalette() {
	const [open, setOpen] = useState(false);
	const interactions = useOptionalInteractionLayers();
	useEffect(() => {
		const toggle = () => { if (open || !interactions?.getActiveModal()) setOpen(!open); };
		const event = kbdEventForAction("command-palette");
		window.addEventListener(event, toggle);
		return () => window.removeEventListener(event, toggle);
	}, [open, interactions]);
	return <HostDialog open={open} onClose={() => { setOpen(false); return "closed"; }} aria-label="Command palette"
		backdropProps={{ className: "fixed inset-0 flex items-start justify-center bg-black/45 px-4 pt-[14vh]" }}
		frame={<section className="w-full max-w-xl rounded-xl border bg-card text-card-foreground shadow-xl" />}>
		<PaletteBody close={() => setOpen(false)} />
	</HostDialog>;
}

function PaletteBody({ close }: { close(): void }) {
	const router = useRouter();
	const pathname = usePathname();
	const [query, setQuery] = useState("");
	const [results, setResults] = useState<CommandSearchItem[]>([]);
	const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
	useEffect(() => {
		const request = new AbortController();
		const timer = window.setTimeout(async () => {
			try {
				const response = await fetch(`/api/study-search?q=${encodeURIComponent(query)}`, { signal: request.signal });
				if (!response.ok) throw new Error("Search failed");
				const data = await response.json();
				if (!request.signal.aborted) { setResults(data.results); setStatus("ready"); }
			} catch { if (!request.signal.aborted) setStatus("failed"); }
		}, query ? 150 : 0);
		return () => { window.clearTimeout(timer); request.abort(); };
	}, [query]);
	const jump = (href: string) => router.push(href);
	const studyAction = (action: "compact" | "fork-summary") => window.dispatchEvent(new CustomEvent("lh:session-study-action", { detail: action }));
	const shortcuts = [
		{ label: "New Teaching", select: () => jump("/chat/new") },
		{ label: "New Practice", select: () => jump("/chat/new?mode=practice") },
		{ label: "Import ChatGPT", select: openChatGptImport },
		{ label: "Open Mistake Vault", select: openMistakeVault },
		{ label: "Open syllabus tracker", select: () => jump("/syllabus") },
		...(/^\/chat\/(?!new$)[^/]+$/.test(pathname) ? [
			{ label: "Compact now", select: () => studyAction("compact") },
			{ label: "Fork clean session", select: () => studyAction("fork-summary") },
		] : []),
	].filter(action => commandSearchRank(query, action.label) >= 0);
	function run(select: () => void) {
		close();
		requestAnimationFrame(select);
	}
	return <Command shouldFilter={false} label="Search LearnHarness" className="overflow-hidden rounded-xl">
		<div className="flex items-center gap-2 border-b px-4">
			<CommandIcon className="size-4 text-muted-foreground" aria-hidden />
			<Command.Input value={query} onValueChange={value => { setQuery(value); setStatus("loading"); setResults([]); }}
				maxLength={120} placeholder="Search chats, concepts, formulas, or actions…" aria-label="Search LearnHarness"
				className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
		</div>
		<Command.List className="max-h-[58dvh] overflow-y-auto p-2">
			{shortcuts.length > 0 && <Command.Group heading="Actions" className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground">
				{shortcuts.map(action => <Command.Item key={action.label} value={`action-${action.label}`} className={row} onSelect={() => run(action.select)}>{action.label}</Command.Item>)}
			</Command.Group>}
			{results.length > 0 && <Command.Group heading="Study results" className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground">
				{results.map(item => {
					const Icon = item.kind === "chat" ? MessageSquareIcon : item.kind === "formula" ? CalculatorIcon : WaypointsIcon;
					return <Command.Item key={`${item.kind}-${item.id}`} value={`${item.kind}-${item.id}`} className={row} onSelect={() => run(() => {
						if (item.kind === "formula" && item.href.split("?")[0] === pathname) window.dispatchEvent(new Event("lh:open-formula-sheet"));
						else jump(item.href);
					})}>
						<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
						<span className="min-w-0 flex-1"><span className="block truncate">{item.label}</span>{item.detail && <span className="block truncate text-xs text-muted-foreground">{item.detail}</span>}</span>
					</Command.Item>;
				})}
			</Command.Group>}
			{status !== "ready" && <p role="status" className="px-3 py-2 text-xs text-muted-foreground">{status === "failed" ? "Could not search study material." : "Searching…"}</p>}
			{status === "ready" && !results.length && !shortcuts.length && <p className="px-3 py-2 text-sm text-muted-foreground">No matches.</p>}
		</Command.List>
	</Command>;
}

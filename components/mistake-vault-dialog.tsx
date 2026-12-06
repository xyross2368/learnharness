"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BookOpenCheckIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { copyText } from "@/components/md-blocks";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { usePlugins } from "@/components/plugins";
import { sendStudyFlashcards } from "@/components/study-flashcards";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { MISTAKE_PAGE_SIZE, messageAnchorId, mistakeRetestPrompt, type StudyMistake } from "@/src/core";

const openEvent = "lh:open-mistake-vault";
export function openMistakeVault() { window.dispatchEvent(new Event(openEvent)); }

export function MistakeVaultButton() {
	return <Hint label="Mistake Vault" side="bottom">
		<button type="button" aria-label="Mistake Vault" onClick={openMistakeVault}
			className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground">
			<BookOpenCheckIcon className="size-3.5" aria-hidden />
		</button>
	</Hint>;
}

interface MistakePage { entries: StudyMistake[]; total: number }

export function MistakeVaultDialog() {
	const [open, setOpen] = useState(false);
	useEffect(() => {
		const show = () => setOpen(true);
		window.addEventListener(openEvent, show);
		return () => window.removeEventListener(openEvent, show);
	}, []);
	const close = () => setOpen(false);
	return <HostDialog open={open} onClose={() => { close(); return "closed"; }} aria-label="Mistake Vault"
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-black/45 p-4" }}
		frame={<section className="flex max-h-[88dvh] w-full max-w-2xl flex-col rounded-xl border bg-card text-card-foreground shadow-xl" />}>
		<VaultBody onClose={close} />
	</HostDialog>;
}

function VaultBody({ onClose }: { onClose(): void }) {
	const router = useRouter();
	const { snapshot } = usePlugins();
	const flashcards = snapshot.plugins.some(plugin => plugin.info.id === "flashcards" && plugin.info.enabled && plugin.phase === "active");
	const [search, setSearch] = useState({ text: "", offset: 0 });
	const [page, setPage] = useState<MistakePage>();
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const [pending, setPending] = useState(false);
	const [selected, setSelected] = useState<string>();
	useEffect(() => {
		const cancel = new AbortController();
		const timer = window.setTimeout(async () => {
			try {
				const query = new URLSearchParams({ q: search.text, offset: String(search.offset) });
				const response = await fetch(`/api/mistakes?${query}`, { signal: cancel.signal });
				if (!response.ok) throw new Error("Could not load the Mistake Vault.");
				const result = await response.json() as MistakePage;
				if (!cancel.signal.aborted) { setPage(result); setError(""); }
			} catch (error) {
				if (!cancel.signal.aborted) setError(error instanceof Error ? error.message : "Could not load the Mistake Vault.");
			}
		}, search.text ? 180 : 0);
		return () => { window.clearTimeout(timer); cancel.abort(); };
	}, [search]);

	async function runAction(entry: StudyMistake, action: "retest" | "share") {
		setPending(true);
		setStatus("");
		try {
			if (action === "retest") {
				const prompt = mistakeRetestPrompt(entry);
				const response = await fetch("/api/chats", { method: "POST", headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ kind: "practice", title: `Retest · ${entry.topic}` }) });
				if (!response.ok) throw new Error("Could not start the Practice session.");
				const { id } = await response.json();
				const route = `/chat/${encodeURIComponent(id)}`;
				const stored = stashOpeningPrompt(id, prompt);
				onClose();
				router.push(stored ? route : `${route}?prompt=${encodeURIComponent(prompt)}`);
			} else if (flashcards) {
				await sendStudyFlashcards([{ key: `${entry.chatId}:${entry.id}`, name: entry.topic, question: entry.prompt, answer: entry.correction }]);
				setStatus("Saved to LearnHarness Revision.");
			} else {
				const copied = await copyText(`## ${entry.topic}\n\n${entry.prompt}\n\n### Correction\n\n${entry.correction}`);
				setStatus(copied ? "Question and correction copied." : "Could not copy the question and correction.");
			}
		} catch (error) { setStatus(error instanceof Error ? error.message : "Could not complete the action."); }
		finally { setPending(false); }
	}

	function changeSearch(text: string, offset = 0) {
		setPage(undefined);
		setSelected(undefined);
		setError("");
		setSearch({ text, offset });
	}

	return <>
		<header className="flex items-center gap-3 border-b px-5 py-3">
			<h2 className="flex-1 text-lg font-semibold">Mistake Vault</h2>
			<Button type="button" size="icon" variant="ghost" aria-label="Close Mistake Vault" onClick={onClose}><XIcon className="size-4" /></Button>
		</header>
		<div className="border-b px-5 py-3">
			<input aria-label="Search mistakes" type="search" maxLength={180} placeholder="Search by topic or question…" value={search.text}
				onChange={event => changeSearch(event.target.value)} className="w-full rounded-md border bg-background px-3 py-2 text-sm" />
			{status && <p role="status" className="mt-2 text-xs text-muted-foreground">{status}</p>}
		</div>
		<div className="min-h-0 overflow-y-auto px-5 py-3">
			{error ? <p role="alert">{error}</p> : !page ? <p role="status" className="text-sm text-muted-foreground">Loading mistakes…</p>
				: page.total === 0 && <p className="text-sm text-muted-foreground">{search.text ? "No mistakes match your search." : "Missed and partially correct answers appear here after grading."}</p>}
			<ul className="space-y-2">
				{page?.entries.map(entry => {
					const key = `${entry.chatId}:${entry.id}`;
					const expanded = selected === key;
					return <li key={key} className="rounded-lg border bg-background p-3">
						<button type="button" aria-expanded={expanded} onClick={() => setSelected(expanded ? undefined : key)} className="flex w-full items-start gap-3 text-left text-sm">
							<span className="min-w-0 flex-1"><strong className="block truncate">{entry.topic}</strong><span className="mt-1 line-clamp-2 whitespace-pre-wrap text-muted-foreground">{entry.prompt}</span></span>
							<span className="shrink-0 text-xs text-muted-foreground">{entry.status === "missed" ? "Missed" : "Partly correct"}</span>
						</button>
						{expanded && <div className="mt-3 space-y-2 border-t pt-3 text-sm">
							<HostMarkdown text={entry.prompt} />
							<h3 className="font-medium">Your attempt</h3>
							{entry.text ? <HostMarkdown text={entry.text} /> : <p className="text-muted-foreground">{entry.imageCount ? "Image submission" : "No attempt recorded."}</p>}
							{entry.feedback && <HostMarkdown text={entry.feedback} />}
							{entry.correction && <><h3 className="font-medium">Correction</h3><HostMarkdown text={entry.correction} /></>}
							<div className="flex flex-wrap gap-2">
								<Button type="button" size="sm" disabled={pending} onClick={() => void runAction(entry, "retest")}>Retest me now</Button>
								<Button type="button" size="sm" variant="outline" disabled={pending || !entry.correction} onClick={() => void runAction(entry, "share")}>{flashcards ? "Send to Flashcards" : "Copy question and correction"}</Button>
								<Button type="button" size="sm" variant="ghost" onClick={() => { onClose(); router.push(`/chat/${entry.chatId}#${messageAnchorId(entry.messageId)}`); }}>Open original{entry.imageCount ? " with images" : ""}</Button>
							</div>
						</div>}
					</li>;
				})}
			</ul>
			{page && (search.offset > 0 || search.offset + page.entries.length < page.total) && <div className="my-3 flex justify-between">
				<Button type="button" size="sm" variant="outline" disabled={search.offset === 0}
					onClick={() => changeSearch(search.text, Math.max(0, search.offset - MISTAKE_PAGE_SIZE))}>Previous</Button>
				<Button type="button" size="sm" variant="outline" disabled={search.offset + page.entries.length >= page.total}
					onClick={() => changeSearch(search.text, search.offset + MISTAKE_PAGE_SIZE)}>Next</Button>
			</div>}
		</div>
	</>;
}

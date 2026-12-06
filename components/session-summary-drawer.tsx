"use client";

import { useState } from "react";
import { PanelRightOpenIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { copyText } from "@/components/md-blocks";
import { usePlugins } from "@/components/plugins";
import { Button } from "@/components/ui/button";
import { sendStudyFlashcards } from "@/components/study-flashcards";
import { sessionSummaryMarkdown, type SessionSummary } from "@/src/core";

export function SessionSummaryDrawer({ open, onClose, summary, chatId, title, onPin, pinStatus, embedded, onWorkspacePin }: {
	open: boolean;
	onClose(): void;
	summary: SessionSummary;
	chatId: string;
	title: string;
	onPin(latex: string, pinned: boolean): void;
	pinStatus?: string;
	embedded?: boolean;
	onWorkspacePin?(): void;
}) {
	const { snapshot } = usePlugins();
	const canSend = snapshot.plugins.some(plugin => plugin.info.id === "flashcards" && plugin.info.enabled && plugin.phase === "active");
	const [status, setStatus] = useState("");
	const [busy, setBusy] = useState(false);
	const { formulas, definitions, coveredTopics } = summary;
	const hasContent = formulas.length > 0 || definitions.length > 0 || coveredTopics.length > 0;
	const shareCards = async () => {
		setBusy(true);
		setStatus("");
		try {
			const count = await sendStudyFlashcards([
				...formulas.map(({ latex }) => {
					const equals = latex.indexOf("=");
					const variable = equals > 0 ? latex.slice(0, equals).trim() : "";
					return { key: `${chatId}:formula:${latex}`, name: `Formula · ${title}`,
						question: variable ? `What is the expression for $${variable}$?` : `Recall the relation from ${title}.`,
						answer: `$$\n${latex}\n$$` };
				}),
				...definitions.map(({ term, meaning }) => ({
					key: `${chatId}:definition:${term}`, name: term, question: `What does ${term} mean?`, answer: meaning,
				})),
			]);
			setStatus(`Saved ${count} ${count === 1 ? "card" : "cards"} to LearnHarness Revision.`);
		} catch (error) {
			setStatus(error instanceof Error ? error.message : "Could not save to Flashcards.");
		} finally {
			setBusy(false);
		}
	};
	const content = <>
		<div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
			<Button type="button" size="sm" variant="outline" disabled={!hasContent}
				onClick={() => { void copyText(sessionSummaryMarkdown(summary, title)).then(ok => setStatus(ok ? "Markdown copied." : "Could not copy Markdown.")); }}>
				Copy Markdown
			</Button>
			{canSend && <Button type="button" size="sm" variant="outline" disabled={busy || (!formulas.length && !definitions.length)} onClick={() => void shareCards()}>
				{busy ? "Saving cards…" : "Send to Flashcards"}
			</Button>}
			<Button asChild size="sm" variant="outline"><a href={`/api/chats/${chatId}/study-export?scope=revision`} download>Printable sheet</a></Button>
			<Button asChild size="sm" variant="ghost"><a href={`/api/chats/${chatId}/study-export?scope=session`} download>Printable session</a></Button>
			{(status || pinStatus) && <p role="status" className="w-full text-xs text-muted-foreground">{status || pinStatus}</p>}
		</div>
		<div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-4">
			{!hasContent && <p className="text-sm text-muted-foreground">Formulas and definitions appear here as the session develops.</p>}
			{formulas.length > 0 && <section aria-label="Formulas" className="space-y-2">
				<h3 className="text-sm font-semibold">Formulas</h3>
				{formulas.map(({ latex, pinned }) => <div key={latex} className="rounded-lg border bg-background px-3">
					<HostMarkdown text={`$$\n${latex}\n$$`} />
					<div className="flex justify-end gap-1 border-t py-1">
						<Button type="button" size="sm" variant="ghost" onClick={() => { void copyText(latex).then(ok => setStatus(ok ? "LaTeX copied." : "Could not copy LaTeX.")); }}>Copy LaTeX</Button>
						<Button type="button" size="sm" variant="ghost" aria-pressed={pinned} onClick={() => { setStatus(""); onPin(latex, !pinned); }}>{pinned ? "Unpin" : "Pin"}</Button>
					</div>
				</div>)}
			</section>}
			{definitions.length > 0 && <section aria-label="Definitions" className="space-y-2">
				<h3 className="text-sm font-semibold">Definitions</h3>
				<HostMarkdown text={definitions.map(({ term, meaning }) => `- **${term}** — ${meaning}`).join("\n")} />
			</section>}
			{coveredTopics.length > 0 && <section aria-label="Covered topics" className="space-y-2">
				<h3 className="text-sm font-semibold">Covered topics</h3>
				<ul className="list-disc space-y-1 pl-5 text-sm">
					{coveredTopics.map((topic, index) => <li key={`${topic}-${index}`}>{topic}</li>)}
				</ul>
			</section>}
		</div>
	</>;
	if (embedded) return content;
	return <HostDialog open={open} onClose={() => { onClose(); return "closed"; }} aria-label="Key takeaways and formula sheet"
		backdropProps={{ className: "fixed inset-0 flex justify-end bg-black/40" }}
		frame={<section className="flex h-full w-full max-w-xl flex-col border-l bg-card text-card-foreground shadow-xl" />}
	>
		<header className="flex items-center gap-2 border-b px-5 py-4">
			<h2 className="min-w-0 flex-1 text-lg font-semibold">Key takeaways and formula sheet</h2>
			{onWorkspacePin && <Button type="button" size="icon" variant="ghost" aria-label="Pin formula sheet in artifact workspace" onClick={onWorkspacePin}>
				<PanelRightOpenIcon className="size-4" aria-hidden />
			</Button>}
			<Button type="button" size="icon" variant="ghost" aria-label="Close formula sheet" onClick={onClose}><XIcon className="size-4" /></Button>
		</header>
		{content}
	</HostDialog>;
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { TopBar } from "@/components/top-bar";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { Button } from "@/components/ui/button";
import { SYLLABUS_STATUSES, type SyllabusChapter, type SyllabusStatus } from "@/src/core";

interface SyllabusView { chapters: SyllabusChapter[]; nextId: string | null }
const statusLabel: Record<SyllabusStatus, string> = { "not-started": "Not started", learning: "Learning", practiced: "Practiced", mastered: "Mastered" };

export function SyllabusTracker() {
	const router = useRouter();
	const [draft, setDraft] = useState("");
	const [view, setView] = useState<SyllabusView>();
	const [chats, setChats] = useState<Array<{ id: string; title: string }>>([]);
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	useEffect(() => {
		const controller = new AbortController();
		const get = async (url: string) => {
			const response = await fetch(url, { signal: controller.signal });
			if (!response.ok) throw new Error("Could not load the syllabus tracker.");
			return response.json();
		};
		void Promise.all([get("/api/syllabus"), get("/api/chats")])
			.then(([syllabus, sessions]) => { setView(syllabus); setChats(sessions.chats); })
			.catch(error => { if (!controller.signal.aborted) setError(error.message); });
		return () => controller.abort();
	}, []);

	async function act(action: Record<string, unknown>) {
		setStatus("");
		setError("");
		setBusy(true);
		try {
			const response = await fetch("/api/syllabus", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
			const value = await response.json();
			if (!response.ok) throw new Error(value.error ?? "Could not save the syllabus.");
			setView(value as SyllabusView);
			if (action.action === "add") {
				setDraft("");
				setStatus(value.added ? `Added ${value.added} ${value.added === 1 ? "chapter" : "chapters"}.` : "No new chapters to add.");
			}
			if (value.chatId && value.prompt) {
				const route = `/chat/${encodeURIComponent(value.chatId)}`;
				router.push(stashOpeningPrompt(value.chatId, value.prompt) ? route : `${route}?prompt=${encodeURIComponent(value.prompt)}`);
			}
		} catch (error) { setError(error instanceof Error ? error.message : "Could not save the syllabus."); }
		finally { setBusy(false); }
	}

	const next = view?.chapters.find(chapter => chapter.id === view.nextId);
	return <div className="flex h-dvh flex-col">
		<TopBar><h1 className="font-title text-3xl tracking-tight">Syllabus tracker</h1></TopBar>
		<main className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
			<div className="mx-auto max-w-3xl space-y-5">
				<form onSubmit={event => { event.preventDefault(); if (draft.trim()) void act({ action: "add", text: draft }); }} className="space-y-2 rounded-lg border bg-card p-4">
					<label htmlFor="syllabus-paste" className="text-sm font-medium">Paste chapters, one per line</label>
					<textarea id="syllabus-paste" value={draft} onChange={event => setDraft(event.target.value)} rows={4} maxLength={30_000}
						className="w-full resize-y rounded-md border bg-background p-2 text-sm" />
					<div className="flex flex-wrap items-center gap-2">
						<Button type="submit" size="sm" disabled={busy || !view || !draft.trim()}>Add chapters</Button>
						{status && <p role="status" className="text-xs text-muted-foreground">{status}</p>}
					</div>
				</form>
				{error && <p role="alert" className="text-sm text-error">{error}</p>}
				{next && <div className="flex flex-wrap items-center justify-between gap-3">
					<p className="text-sm">Next topic <strong>{next.title}</strong></p>
					<Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void act({ action: "launch", id: next.id })}>Start next weak topic</Button>
				</div>}
				<ul className="space-y-2">
					{view?.chapters.map(chapter => <li key={chapter.id} className="space-y-3 rounded-lg border bg-card p-3">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<h2 className="font-medium">{chapter.title}</h2>
							<select aria-label={`Progress for ${chapter.title}`} value={chapter.status} disabled={busy} className="rounded-md border bg-background p-1.5 text-sm"
								onChange={event => void act({ action: "status", id: chapter.id, status: event.target.value })}>
								{SYLLABUS_STATUSES.map(value => <option key={value} value={value}>{statusLabel[value]}</option>)}
							</select>
						</div>
						<div className="flex flex-wrap items-center gap-2 text-xs">
							{chats.filter(chat => chapter.sessionIds.includes(chat.id)).map(chat => <Link key={chat.id} href={`/chat/${encodeURIComponent(chat.id)}`}
								className="max-w-full truncate rounded border px-2 py-1 hover:bg-accent">{chat.title}</Link>)}
							<select aria-label={`Link a session to ${chapter.title}`} value="" disabled={busy || chats.length === 0} className="min-w-0 max-w-full rounded border bg-background p-1"
								onChange={event => { if (event.target.value) void act({ action: "link", id: chapter.id, chatId: event.target.value }); }}>
								<option value="">Link a session…</option>
								{chats.filter(chat => !chapter.sessionIds.includes(chat.id)).map(chat => <option key={chat.id} value={chat.id}>{chat.title}</option>)}
							</select>
						</div>
					</li>)}
				</ul>
			</div>
		</main>
	</div>;
}

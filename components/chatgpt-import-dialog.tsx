"use client";

import Link from "next/link";
import { ImportIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { HostDialog } from "@/components/host-dialog";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { Input } from "@/components/ui/input";
import {
	CHATGPT_EXPORT_MAX_BYTES, CHATGPT_IMPORT_FOLDER, type ChatGptImportPreview, type ChatGptImportResult,
} from "@/src/core";

type ImportOptions = { mode: "preview" } | { mode: "import"; selectedIds: string[]; folderName: string; extractToGraph: boolean };

async function upload<T>(file: File, options: ImportOptions, signal?: AbortSignal): Promise<T> {
	const body = new FormData();
	body.append("file", file);
	body.append("options", JSON.stringify(options));
	const response = await fetch("/api/chats/import/chatgpt", { method: "POST", body, signal });
	const value = await response.json();
	if (!response.ok) throw new Error(typeof value.error === "string" ? value.error : "Could not import the ChatGPT export.");
	return value as T;
}

const openImportEvent = "lh:open-chatgpt-import";
export function openChatGptImport() { window.dispatchEvent(new Event(openImportEvent)); }

export function ChatGptImportHost() {
	const [open, setOpen] = useState(false);
	useEffect(() => {
		const show = () => setOpen(true);
		window.addEventListener(openImportEvent, show);
		return () => window.removeEventListener(openImportEvent, show);
	}, []);
	return open ? <ChatGptImportDialog onClose={() => setOpen(false)} /> : null;
}

export function ChatGptImportButton() {
	const interactions = useOptionalInteractionLayers();
	return (
		<Hint label="Import ChatGPT chats" side="bottom">
			<button
				type="button"
				aria-label="Import ChatGPT chats"
				data-testid="chatgpt-import-open"
				className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				onClick={event => {
					if (!interactions || interactions.isElementEligible(event.currentTarget)) openChatGptImport();
				}}
			>
				<ImportIcon className="size-3.5" />
			</button>
		</Hint>
	);
}

function ChatGptImportDialog({ onClose }: { onClose: () => void }) {
	const inputRef = useRef<HTMLInputElement>(null);
	const previewRequest = useRef<AbortController | null>(null);
	const [file, setFile] = useState<File | null>(null);
	const [rows, setRows] = useState<ChatGptImportPreview[] | null>(null);
	const [result, setResult] = useState<ChatGptImportResult | null>(null);
	const [status, setStatus] = useState<"previewing" | "importing" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [folderName, setFolderName] = useState(CHATGPT_IMPORT_FOLDER);
	const [extractToGraph, setExtractToGraph] = useState(false);
	const visibleRows = useMemo(() => {
		const needle = query.trim().toLowerCase();
		return (rows ?? []).filter(row => row.title.toLowerCase().includes(needle));
	}, [query, rows]);
	useEffect(() => () => previewRequest.current?.abort(), []);

	async function preview(picked: File) {
		previewRequest.current?.abort();
		setFile(picked);
		setRows(null);
		setSelected(new Set());
		setQuery("");
		setError(null);
		setResult(null);
		if (picked.size > CHATGPT_EXPORT_MAX_BYTES) {
			setError("ChatGPT export exceeds the 50 MiB limit.");
			setStatus(null);
			return;
		}
		const controller = new AbortController();
		previewRequest.current = controller;
		setStatus("previewing");
		try {
			const next = await upload<{ conversations: ChatGptImportPreview[] }>(picked, { mode: "preview" }, controller.signal);
			if (!controller.signal.aborted) setRows(next.conversations);
		} catch (err) {
			if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not preview the export.");
		} finally {
			if (!controller.signal.aborted) setStatus(null);
		}
	}

	async function importChats() {
		if (!file || selected.size === 0 || status) return;
		setError(null);
		setStatus("importing");
		try {
			setResult(await upload<ChatGptImportResult>(file, {
				mode: "import", selectedIds: [...selected], folderName, extractToGraph,
			}));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not import the selected chats.");
		} finally {
			setStatus(null);
		}
	}

	function close(): "closed" | "blocked" {
		if (status === "importing") return "blocked";
		onClose();
		return "closed";
	}

	return <HostDialog
		open
		onClose={close}
		initialFocusRef={inputRef}
		aria-labelledby="chatgpt-import-title"
		frame={<section className="w-[min(37rem,calc(100vw-2rem))] rounded-xl border bg-card p-5 text-card-foreground shadow-lg" />}
	>
		<div className="flex items-start justify-between gap-3">
			<div>
				<h2 id="chatgpt-import-title" className="text-lg font-semibold">Import ChatGPT chats</h2>
				<p className="mt-1 text-sm text-muted-foreground">Choose <code>conversations.json</code> from your ChatGPT data export to copy selected chats into LearnHarness.</p>
			</div>
			<Button type="button" variant="ghost" size="sm" onClick={close} disabled={status === "importing"}>Close</Button>
		</div>

		{!result && <div className="mt-4 space-y-4">
			<label className="block text-sm">
				<span className="mb-1 block">ChatGPT export</span>
				<Input ref={inputRef} type="file" accept=".json,application/json" disabled={status === "importing"}
					onChange={event => {
						const picked = event.target.files?.[0];
						if (picked) void preview(picked);
					}}
				/>
			</label>
			{status === "previewing" && <p role="status" className="text-sm text-muted-foreground">Reading the export…</p>}
			{rows && rows.length === 0 && <p role="status" className="text-sm text-muted-foreground">The export contains no importable chats.</p>}
			{rows && rows.length > 0 && <fieldset disabled={status === "importing"} className="min-w-0 space-y-3">
				<div className="flex flex-wrap items-center gap-2">
					<Input aria-label="Search ChatGPT chats" placeholder="Search chats…" className="min-w-36 flex-1"
						value={query} onChange={event => setQuery(event.target.value)} />
					<Button size="sm" type="button" variant="outline" onClick={() => setSelected(new Set(rows.filter(row => !row.alreadyImported).map(row => row.chatgptId)))}>
						Select all
					</Button>
					<Button size="sm" type="button" variant="ghost" onClick={() => setSelected(new Set())}>Select none</Button>
				</div>
				<div className="max-h-[30vh] overflow-y-auto rounded-lg border" aria-label="Chats in the export">
					{visibleRows.length === 0 && <p className="p-3 text-sm text-muted-foreground">No chats match your search.</p>}
					{visibleRows.map(row => <label key={row.chatgptId} className="flex items-start gap-3 border-b p-2.5 last:border-b-0">
						<input type="checkbox" checked={selected.has(row.chatgptId)} disabled={row.alreadyImported}
							className="mt-1 accent-current" onChange={event => {
								const checked = event.target.checked;
								setSelected(previous => {
									const next = new Set(previous);
									if (checked) next.add(row.chatgptId);
									else next.delete(row.chatgptId);
									return next;
								});
							}}
						/>
						<span className="min-w-0 flex-1">
							<span className="block truncate text-sm" title={row.title}>{row.title}</span>
							<span className="block text-xs text-muted-foreground">
								{row.messageCount} {row.messageCount === 1 ? "message" : "messages"} · {new Date(row.updatedAt).toLocaleDateString()}
							</span>
						</span>
						{row.alreadyImported && <span className="shrink-0 text-xs text-muted-foreground">Already imported</span>}
					</label>)}
				</div>
				<label className="block text-sm">
					<span className="mb-1 block">Sidebar folder</span>
					<Input value={folderName} maxLength={150} onChange={event => setFolderName(event.target.value)} />
				</label>
				<label className="flex items-start gap-2 text-sm">
					<input type="checkbox" checked={extractToGraph} className="mt-1 accent-current"
						onChange={event => setExtractToGraph(event.target.checked)} />
					<span>Also extract into Knowledge Graph <span className="text-muted-foreground">(uses your configured model)</span></span>
				</label>
			</fieldset>}
			{status === "importing" && <p role="status" className="text-sm text-muted-foreground">
				{extractToGraph ? "Copying the selected chats and extracting graph entries…" : "Copying the selected chats…"}
			</p>}
			{error && <p role="alert" className="text-sm text-error">{error}</p>}
			{rows && rows.length > 0 && <div className="flex justify-end">
				<Button type="button" data-testid="chatgpt-import-submit" onClick={() => void importChats()} disabled={!selected.size || Boolean(status)}>
					Import {selected.size || "selected"} {selected.size === 1 ? "chat" : "chats"}
				</Button>
			</div>}
		</div>}

		{result && <div className="mt-4 space-y-3">
			<p role="status" className="text-sm">Imported {result.imported.length} · Skipped {result.skipped} already imported</p>
			{result.imported.length > 0 && <ul className="max-h-[38vh] space-y-2 overflow-y-auto">
				{result.imported.map(row => <li key={row.id} className="min-w-0 text-sm">
					<Link href={`/chat/${row.id}`} onClick={onClose} className="underline underline-offset-2">{row.title}</Link>
					{row.graph === "completed" && <span className="ml-2 text-xs text-muted-foreground">Added to Knowledge Graph</span>}
				</li>)}
			</ul>}
			{result.warnings.length > 0 && <ul role="alert" className="max-h-[20vh] space-y-1 overflow-y-auto text-sm text-error">
				{result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
			</ul>}
		</div>}
	</HostDialog>;
}

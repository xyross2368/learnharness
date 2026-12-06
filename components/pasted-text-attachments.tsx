"use client";

import { useRef, useState } from "react";
import { DownloadIcon, FileTextIcon, XIcon } from "lucide-react";
import { pastedTextFilename, shouldAttachPastedText, validatePastedTextAttachments } from "@/src/core";
import { HostDialog } from "./host-dialog";

export interface StagedPastedText {
	id: string;
	text: string;
}

export function useStagedPastedText() {
	const [items, setItems] = useState<StagedPastedText[]>([]);
	const [notice, setNotice] = useState("");
	const current = useRef<StagedPastedText[]>([]);
	const nextId = useRef(0);
	const stage = (texts: readonly string[]) => {
		if (!texts.length) return [];
		try {
			validatePastedTextAttachments([...current.current.map(item => item.text), ...texts]);
		} catch (error) {
			setNotice((error as Error).message);
			return [];
		}
		const added = texts.map(text => ({ id: String(++nextId.current), text }));
		current.current = [...current.current, ...added];
		setItems(current.current);
		setNotice("");
		return added;
	};
	return {
		items,
		notice,
		stage,
		paste(text: string) {
			if (!shouldAttachPastedText(text)) return false;
			stage([text]);
			return true;
		},
		capture: () => current.current,
		remove(ids: readonly string[]) {
			const remove = new Set(ids);
			current.current = current.current.filter(item => !remove.has(item.id));
			setItems(current.current);
			setNotice("");
		},
	};
}

function downloadText(name: string, text: string) {
	const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
	try {
		const link = document.createElement("a");
		link.href = url;
		link.download = name;
		link.click();
	} finally {
		setTimeout(() => URL.revokeObjectURL(url), 1_000);
	}
}

export function PastedTextTiles({ items, onRemove }: {
	items: readonly StagedPastedText[];
	onRemove?: (id: string) => void;
}) {
	const [preview, setPreview] = useState<{ name: string; text: string } | null>(null);
	const close = () => setPreview(null);
	if (!items.length) return null;
	return <>
		<ul aria-label={onRemove ? "Text files to send" : "Submitted text files"} className="flex shrink-0 gap-2 px-2 py-2"
			data-testid={onRemove ? "pending-text-attachments" : "submitted-text-attachments"}>
			{items.map(({ id, text }, index) => {
				const name = pastedTextFilename(index);
				return <li key={id} className="relative h-16 w-44 shrink-0 overflow-hidden rounded-lg border bg-background">
					<button type="button" aria-label={`Preview ${name}`} onClick={() => setPreview({ name, text })}
						className="flex h-full w-full items-center gap-2 px-2 pr-8 text-left text-foreground hover:bg-accent">
						<FileTextIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span className="min-w-0">
							<span className="block truncate text-xs font-medium">{name}</span>
							<span className="block text-xs text-muted-foreground">Plain text</span>
						</span>
					</button>
					{onRemove && <button type="button" aria-label={`Remove ${name}`} onClick={() => onRemove(id)}
						className="absolute right-0.5 top-0.5 grid size-6 place-items-center rounded-md border bg-card hover:bg-accent">
						<XIcon className="size-3.5" aria-hidden="true" />
					</button>}
				</li>;
			})}
		</ul>
		{preview && <HostDialog open onClose={close} aria-label={`Preview ${preview.name}`}
			frame={<div className="flex max-h-[85vh] w-[min(50rem,calc(100vw-2rem))] flex-col rounded-xl border bg-card shadow-xl" />}>
			<div className="flex items-center gap-2 border-b px-4 py-3">
				<h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{preview.name}</h2>
				<button type="button" onClick={() => downloadText(preview.name, preview.text)}
					className="flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-accent">
					<DownloadIcon className="size-4" aria-hidden="true" /> Download
				</button>
				<button type="button" aria-label="Close text preview" onClick={close} className="rounded-md p-1 hover:bg-accent">
					<XIcon className="size-4" aria-hidden="true" />
				</button>
			</div>
			<pre className="min-h-0 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-sm leading-relaxed"
				data-testid="pasted-text-preview">{preview.text}</pre>
		</HostDialog>}
	</>;
}

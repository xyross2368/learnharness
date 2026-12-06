"use client";

import { createContext, useContext, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { PanelRightOpenIcon, XIcon } from "lucide-react";
import { ArtifactFullscreenButton, useArtifactFullscreen } from "@/components/artifact-fullscreen";

export type PinnedArtifact = { id: string; title: string } & (
	{ kind: "formula" } | { kind: "artifact"; content: ReactNode }
);

export const ArtifactPinContext = createContext<{
	activeId: string | null;
	pin(artifact: PinnedArtifact): void;
} | null>(null);

export function ArtifactPinButton({ id, label, title, content }: {
	id: string;
	label: string;
	title: string;
	content(): ReactNode;
}) {
	const workspace = useContext(ArtifactPinContext);
	if (!workspace) return null;
	return <button type="button" aria-label={label} title={label} aria-pressed={workspace.activeId === id}
		onClick={() => workspace.pin({ id, title, kind: "artifact", content: content() })}
		className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:text-primary">
		<PanelRightOpenIcon className="size-3.5" aria-hidden />
	</button>;
}

const MIN_WIDTH = 28;
const MAX_WIDTH = 58;

export function artifactPaneWidth(value: number): number {
	return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(value)));
}

export function ArtifactSplitPane({ artifact, children, onClose }: {
	artifact: PinnedArtifact;
	children: ReactNode;
	onClose(): void;
}) {
	const root = useRef<HTMLElement>(null);
	const [width, setWidth] = useState(40);
	const fullscreen = useArtifactFullscreen(root);
	const resize = (pointer: number) => {
		const bounds = root.current?.parentElement?.getBoundingClientRect();
		if (bounds?.width) setWidth(artifactPaneWidth(100 * (bounds.right - pointer) / bounds.width));
	};
	return <aside ref={root} data-artifact-pane="" data-testid="artifact-split-pane" aria-label="Artifact workspace"
		className="relative flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden border-l bg-card text-card-foreground"
		style={{ "--artifact-pane-width": `${width}%` } as CSSProperties}>
		{!fullscreen.expanded && <div role="separator" tabIndex={0} aria-label="Resize artifact workspace" aria-orientation="vertical"
			aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} aria-valuenow={width} aria-valuetext={`${width}% of workspace width`}
			className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize touch-none hover:bg-primary/50 focus-visible:bg-primary"
			onPointerDown={event => {
				if (event.button !== 0) return;
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.clientX); }}
			onKeyDown={event => {
				if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
				event.preventDefault();
				setWidth(previous => artifactPaneWidth(previous + (event.key === "ArrowLeft" ? 2 : -2)));
			}} />}
		<header className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
			<h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{artifact.title}</h2>
			<ArtifactFullscreenButton state={fullscreen} noun="artifact workspace" />
			{!fullscreen.expanded && <button type="button" aria-label="Unpin artifact" title="Unpin artifact" onClick={onClose}
				className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"><XIcon className="size-4" aria-hidden /></button>}
		</header>
		{fullscreen.error && <p role="status" className="px-3 py-1 text-xs text-muted-foreground">{fullscreen.error}</p>}
		<div className="min-h-0 min-w-0 flex-1 overflow-auto p-3">{children}</div>
	</aside>;
}

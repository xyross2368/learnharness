"use client";

import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { MaximizeIcon, MinimizeIcon } from "lucide-react";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";

export function useArtifactFullscreen(root: RefObject<HTMLElement | null>) {
	const controller = useOptionalInteractionLayers();
	const layerId = useId();
	const owner = useRef({});
	const [expanded, setExpanded] = useState(false);
	const [error, setError] = useState("");
	const close = useCallback(() => {
		if (document.fullscreenElement !== root.current) return;
		void document.exitFullscreen().catch(() => setError("Could not exit fullscreen."));
	}, [root]);

	useEffect(() => {
		const sync = () => setExpanded(!!root.current && document.fullscreenElement === root.current);
		document.addEventListener("fullscreenchange", sync);
		return () => document.removeEventListener("fullscreenchange", sync);
	}, [root]);

	useEffect(() => {
		if (!expanded || !controller) return;
		return controller.register({
			id: layerId, kind: "view", rootRef: root,
			ownerId: controller.ownerOf(root.current?.parentElement ?? null)?.id,
			onClose: () => { close(); return "handled-without-close"; },
		}, owner.current);
	}, [expanded, root, close, layerId, controller]);

	function toggle() {
		setError("");
		if (expanded) { close(); return; }
		const element = root.current;
		if (!element?.requestFullscreen) { setError("Fullscreen is unavailable in this window."); return; }
		void element.requestFullscreen().catch(() => setError("Fullscreen is unavailable in this window."));
	}

	return { expanded, error, toggle };
}

export function ArtifactFullscreenButton({ state, noun }: {
	state: ReturnType<typeof useArtifactFullscreen>;
	noun: string;
}) {
	const label = state.expanded ? `Exit ${noun} fullscreen` : `Open ${noun} fullscreen`;
	const Icon = state.expanded ? MinimizeIcon : MaximizeIcon;
	return <button type="button" aria-label={label} title={label} aria-pressed={state.expanded}
		onClick={state.toggle} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground">
		<Icon className="size-3.5" aria-hidden />
	</button>;
}

"use client";

import { useCallback, useLayoutEffect, useRef, type ClipboardEvent, type KeyboardEvent } from "react";
import { eventBinding } from "@/src/core";
import { claimClipboardImages } from "./clipboard-images";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { PendingImageStrip } from "./pending-image-strip";
import { usePendingComposerImages } from "./pending-composer-images";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";
import { useSessionMermaid } from "./session-overlay";

export function useDockImageClipboard(enabled: boolean, occurrence?: string | null) {
	const controller = useOptionalInteractionLayers();
	const { images, notice, add, remove, capture } = usePendingComposerImages();
	const owner = useRef(occurrence);
	useLayoutEffect(() => {
		if (owner.current === occurrence) return;
		owner.current = occurrence;
		remove(capture().map(image => image.id));
	}, [occurrence, capture, remove]);
	const captureSubmission: CaptureClipboardSubmission = useCallback(() => {
		const pending = capture();
		return { files: pending.map(image => image.file), accepted: () => { remove(pending.map(image => image.id)); } };
	}, [capture, remove]);

	return {
		images: owner.current === occurrence ? images : [], notice, remove, captureSubmission,
		scope: {
			onPasteCapture(event: ClipboardEvent<HTMLElement>) {
				if (enabled && isInteractionScopeEligible(event.currentTarget, controller)) claimClipboardImages(event.nativeEvent, add);
			},
			onKeyDown(event: KeyboardEvent<HTMLElement>) {
				const binding = eventBinding(event.nativeEvent);
				if (enabled && (binding === "mod+c" || binding === "mod+v") && isInteractionScopeEligible(event.currentTarget, controller)) {
					// Keep application shortcut bindings from replacing native copy/paste.
					event.stopPropagation();
				}
			},
		},
	};
}

export function DockImageStrip({ clipboard }: { clipboard: ReturnType<typeof useDockImageClipboard> }) {
	const openImage = useSessionMermaid()?.openImage;
	return <>
		{clipboard.images.length > 0 && <PendingImageStrip images={clipboard.images} onRemove={(id) => clipboard.remove([id])} onPreview={openImage} />}
		{clipboard.notice && <p role="status" className="px-3 pt-1 text-xs text-muted-foreground">{clipboard.notice}</p>}
	</>;
}

"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { loadAttachmentDraft, saveAttachmentDraft } from "./attachment-draft-store";
import { usePendingComposerImages } from "./pending-composer-images";
import { useStagedPastedText } from "./pasted-text-attachments";

export function useComposerDraftAttachments(key: string, hasOpeningDraft?: () => boolean) {
	const images = usePendingComposerImages();
	const pasted = useStagedPastedText();
	const [loaded, setLoaded] = useState(false);
	const [storageNotice, setStorageNotice] = useState("");
	const restore = useEffectEvent((draft: Awaited<ReturnType<typeof loadAttachmentDraft>>) => {
		if (draft && !hasOpeningDraft?.()) {
			images.add(draft.files);
			pasted.stage(draft.pastedText);
		}
		setLoaded(true);
	});
	useEffect(() => {
		let mounted = true;
		void loadAttachmentDraft(key).then(draft => { if (mounted) restore(draft); });
		return () => { mounted = false; };
	}, [key]);
	useEffect(() => {
		if (!loaded) return;
		let current = true;
		void saveAttachmentDraft(key, images.images.map(image => image.file), pasted.items.map(item => item.text)).then(saved => {
			if (current) setStorageNotice(saved ? "" : "These attachments are available until this page reloads.");
		});
		return () => { current = false; };
	}, [key, loaded, images.images, pasted.items]);
	return {
		images, pasted, storageNotice,
		discard(imageIds: readonly string[], textIds: readonly string[]) {
			images.remove(imageIds);
			pasted.remove(textIds);
			return saveAttachmentDraft(key, images.capture().map(image => image.file), pasted.capture().map(item => item.text));
		},
	};
}

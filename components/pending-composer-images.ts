"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isSubmissionImageMimeType, MAX_COMPOSER_IMAGE_BYTES, MAX_COMPOSER_IMAGES } from "@/src/core";

export interface PendingComposerImage {
	id: string;
	file: File;
	previewUrl: string;
}

export function usePendingComposerImages() {
	const [images, setImages] = useState<PendingComposerImage[]>([]);
	const [notice, setNotice] = useState("");
	const current = useRef<PendingComposerImage[]>([]);
	const nextId = useRef(0);
	useEffect(() => () => {
		for (const image of current.current) URL.revokeObjectURL(image.previewUrl);
		current.current = [];
	}, []);

	function add(files: readonly File[]): PendingComposerImage[] {
		const next = [...current.current];
		const start = next.length;
		const notices = new Set<string>();
		for (const file of files) {
			if (!isSubmissionImageMimeType(file.type) || file.size === 0) {
				notices.add("Paste a PNG, JPEG, WebP, or GIF image with image data.");
			} else if (file.size > MAX_COMPOSER_IMAGE_BYTES) {
				notices.add("Each image must be 25 MiB or smaller.");
			} else if (next.length >= MAX_COMPOSER_IMAGES) {
				notices.add("You can attach up to 10 images per message.");
			} else {
				next.push({ id: String(++nextId.current), file, previewUrl: URL.createObjectURL(file) });
			}
		}
		if (next.length !== current.current.length) {
			current.current = next;
			setImages(next);
		}
		setNotice([...notices].join(" "));
		return next.slice(start);
	}

	const remove = useCallback((ids: readonly string[]): PendingComposerImage[] => {
		const selected = new Set(ids);
		const removed = current.current.filter(image => selected.has(image.id));
		if (!removed.length) return removed;
		current.current = current.current.filter(image => !selected.has(image.id));
		for (const image of removed) URL.revokeObjectURL(image.previewUrl);
		setImages(current.current);
		setNotice("");
		return removed;
	}, []);

	const capture = useCallback(() => current.current, []);
	return { images, notice, add, remove, capture };
}

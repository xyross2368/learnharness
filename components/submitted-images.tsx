"use client";

import type { ImageContent } from "@earendil-works/pi-ai";
import { imagePreviewFilename, useSessionMermaid } from "./session-overlay";

// Use session prose metrics, not the compact labels surrounding thinking/images.
const previewSize = "calc(var(--lh-prose-size) * var(--lh-prose-leading) * 5)";

/** Explicit native image data only. Paths are never interpreted here. */
export function SubmittedImages({ images }: { images?: readonly Readonly<ImageContent>[] }) {
	const viewer = useSessionMermaid();
	if (!images?.length) return null;
	const multiple = images.length > 1;
	return <div className={multiple ? "flex w-full min-w-0 flex-nowrap gap-2 overflow-x-auto overscroll-x-contain py-2" : "w-full"}
		data-testid="submitted-images">
		{images.map((image, index) => {
			const src = `data:${image.mimeType};base64,${image.data}`;
			const label = multiple ? `submitted image ${index + 1}` : "submitted image";
			const preview = (
				// Native accepted bytes have no remote optimization or re-encoding.
				// eslint-disable-next-line @next/next/no-img-element
				<img src={src} alt={multiple ? `Submitted image ${index + 1}` : "Submitted image"} draggable={false}
					className={multiple ? "block size-full object-contain" : "block h-auto max-w-full opacity-100"}
					style={multiple ? undefined : { maxHeight: previewSize, maxWidth: `min(100%, ${previewSize})` }} />
			);
			return <figure key={index} className={multiple ? "h-26 w-32 shrink-0 overflow-hidden rounded-lg border bg-background" : "mx-auto my-3 w-fit max-w-full"}>
				{viewer?.openImage ? <button type="button"
					className={multiple ? "block size-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2" : "block max-w-full cursor-zoom-in"}
					aria-label={`Open ${label} fullscreen`}
					onClick={event => {
						const element = event.currentTarget.querySelector("img");
						if (element?.naturalWidth && element.naturalHeight) viewer.openImage?.({
							src, width: element.naturalWidth, height: element.naturalHeight,
							downloadName: imagePreviewFilename(image.mimeType, `submitted-image-${index + 1}`),
						});
					}}>{preview}</button> : preview}
			</figure>;
		})}
	</div>;
}

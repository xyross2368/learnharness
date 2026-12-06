"use client";

import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { imagePreviewFilename, type SessionImage } from "./session-overlay";
import type { PendingComposerImage } from "./pending-composer-images";

export function PendingImageStrip({ images, onRemove, onPreview, className }: { images: readonly PendingComposerImage[]; onRemove?: (id: string) => void; onPreview?: (image: SessionImage) => void; className?: string }) {
	return (
		<ul aria-label="Images to send" className={cn("flex min-w-0 gap-2 overflow-x-auto px-2 pt-2 pb-0.5", className)} data-testid="pending-images">
			{images.map(({ id, file, previewUrl }, index) => {
				const label = file.name || `pasted image ${index + 1}`;
				const thumbnail = (
					// Clipboard previews use local object URLs.
					// eslint-disable-next-line @next/next/no-img-element
					<img src={previewUrl} alt={label} className="h-full w-full object-contain" draggable={false} />
				);
				return <li key={id} className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg border bg-background">
					{onPreview ? <button type="button" aria-label={`Preview ${label}`} className="block size-full cursor-zoom-in focus-visible:outline-2 focus-visible:-outline-offset-2"
						onClick={event => {
							const image = event.currentTarget.querySelector("img");
							if (image?.naturalWidth && image.naturalHeight) onPreview({
								src: previewUrl, width: image.naturalWidth, height: image.naturalHeight,
								downloadName: imagePreviewFilename(file.type, file.name || `pasted-image-${index + 1}`),
							});
						}}>{thumbnail}</button> : thumbnail}
					{onRemove && <button type="button" aria-label={`Remove ${label}`} onClick={() => onRemove(id)}
						className="absolute top-0.5 right-0.5 flex size-6 items-center justify-center rounded-md border bg-card text-foreground hover:bg-accent">
						<XIcon className="size-3.5" aria-hidden="true" />
					</button>}
				</li>;
			})}
		</ul>
	);
}

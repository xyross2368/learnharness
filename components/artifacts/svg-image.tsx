"use client";

import { useAppearance } from "@/components/settings/appearance";
import { svgImageSource } from "../../lib/svg-image-source";

// Preserve the component module's existing public export.
export { isThemeAwareSvg, svgImageSource } from "../../lib/svg-image-source";

/** Keep generated SVG in an image document, outside the app's CSS and ID scope.
 * This is a display boundary, not a sanitizer for the original SVG download. */
export function SvgImage({
	svg,
	className,
	width,
}: {
	svg: string;
	className?: string;
	width?: number;
}) {
	const { resolvedMode } = useAppearance();
	// The source is already an in-memory vector image; no Next image optimization.
	// eslint-disable-next-line @next/next/no-img-element
	return <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgImageSource(svg, resolvedMode))}`} alt="Figure" className={className} width={width} draggable={false} />;
}

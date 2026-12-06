/** Two render/display-only repairs for inputs the old HTML embedding accepted.
 * Do not rewrite stored artifacts/downloads or attempt general XML repair.
 * Comments, CDATA and processing instructions are copied verbatim. */
export function svgImageSource(svg: string, mode?: "light" | "dark"): string {
	let foundRoot = false;
	const source = svg.replace(
		/<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<\/?[a-zA-Z](?:[^<>"']|"[^"]*"|'[^']*')*>|&nbsp;/g,
		(token) => {
			if (token.startsWith("<!--") || token.startsWith("<![CDATA[") || token.startsWith("<?")) return token;
			if (!foundRoot && /^<svg(?=[\s/>])/i.test(token)) {
				foundRoot = true;
				// Consume complete attribute values, so text mentioning xmlns
				// inside a different attribute cannot masquerade as a declaration.
				const attrs = token.matchAll(/\s([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g);
				const hasNamespace = Array.from(attrs).some((attr) => attr[1] === "xmlns");
				if (!hasNamespace) token = token.replace(/^<svg/i, '$& xmlns="http://www.w3.org/2000/svg"');
			}
			return token.replace(/&nbsp;/g, "&#160;");
		},
	);
	if (!mode || !isThemeAwareSvg(source)) return source;
	// An <img> may retain the SVG's previous media result after the app theme
	// changes. Give the image a mode-specific URL, keeping downloads untouched.
	return source.replace(/<!--[\s\S]*?-->|<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, (style) =>
		style.startsWith("<!--") ? style : style.replace(
			/@media\s*\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)(?=\s*\{)/gi,
			(_, preference: string) => preference.toLowerCase() === mode ? "@media all" : "@media not all",
		),
	);
}

/** Figures can opt into the surrounding app surface and embedded light/dark CSS. */
export function isThemeAwareSvg(svg: string): boolean {
	const tag = /^(?:(?:\s+)|(?:<!--[\s\S]*?-->)|(?:<\?[\s\S]*?\?>))*(<svg(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>)/i.exec(svg)?.[1];
	if (!tag) return false;
	const attrs = tag.matchAll(/\s([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g);
	return Array.from(attrs).some(([, name, double, single]) => name === "data-lh-theme" && (double ?? single) === "adaptive");
}

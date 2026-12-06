import { readFileSync } from "node:fs";
import path from "node:path";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { math, mathHtml } from "micromark-extension-math";
import { svgImageSource } from "../../lib/svg-image-source.ts";
import type { ChatRecord, SteerDetails, VisualResult } from "../core/contracts.ts";
import { embedLearnerImage } from "../core/learner-image-svg.ts";
import { transformMathDelimiters } from "../core/math-delims.ts";
import { sessionMarkdown } from "../core/session-markdown.ts";
import { sessionSummary, sessionSummaryMarkdown } from "../core/session-summary.ts";
import { getChat } from "./chats.ts";

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({
	"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]!);
let offlineMathStyles: string | undefined;

function mathStyles(): string {
	if (offlineMathStyles !== undefined) return offlineMathStyles;
	// The desktop launcher and the generated standalone server set cwd to
	// the standalone root. These are traced files, read directly from disk.
	const directory = path.join(/* turbopackIgnore: true */ process.cwd(), "node_modules", "katex", "dist");
	offlineMathStyles = readFileSync(path.join(/* turbopackIgnore: true */ directory, "katex.min.css"), "utf8").replace(
		/url\(fonts\/([\w-]+\.woff2)\)\s*format\("woff2"\)(?:,url\([^)]+\)\s*format\("[^"]+"\))*/g,
		(_, font: string) => {
			const bytes = readFileSync(path.join(/* turbopackIgnore: true */ directory, "fonts", font));
			return `url("data:font/woff2;base64,${bytes.toString("base64")}") format("woff2")`;
		},
	);
	return offlineMathStyles;
}

function figures(chat: ChatRecord): string {
	const illustrations: string[] = [];
	for (const message of chat.messages) {
		if (message.role !== "custom" || message.customType !== "subagent-steer") continue;
		const details = message.details as SteerDetails | undefined;
		if (details?.kind !== "visual") continue;
		const result = details.result as VisualResult | undefined;
		if (typeof result?.svg !== "string" || !result.svg.trim()) continue;
		const snapshot = result.image ? chat.imageSnapshots?.[result.image.snapshotId] : undefined;
		const raw = snapshot ? embedLearnerImage(result.svg, snapshot) : result.svg;
		const source = Buffer.from(svgImageSource(raw, "light")).toString("base64");
		const caption = result.notes?.trim();
		illustrations.push(`<figure><img alt="Study diagram" src="data:image/svg+xml;base64,${source}">${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>`);
	}
	return illustrations.length ? `<section class="figures"><h2>Figures</h2>${illustrations.join("\n")}</section>` : "";
}

export function renderStudyHtml(chat: ChatRecord, scope: "session" | "revision"): string {
	const markdown = scope === "session" ? sessionMarkdown(chat.messages, { anchors: false })
		: sessionSummaryMarkdown(sessionSummary(chat.messages, chat.tree, chat.pinnedFormulas));
	const content = micromark(transformMathDelimiters(markdown), {
		extensions: [gfm(), math()],
		htmlExtensions: [gfmHtml(), mathHtml({ throwOnError: false, trust: false, maxExpand: 1000 })],
	});
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(chat.title)}</title>
<style>${mathStyles()}
:root{color-scheme:light;background:#fff;color:#192129;font:16px/1.56 system-ui,sans-serif}
body{max-width:760px;margin:2.6rem auto;padding:0 1.4rem}
h1,h2,h3{line-height:1.2;break-after:avoid-page}
h1{font:700 2.25rem/1.15 Georgia,serif;margin:0 0 1.5rem;padding-bottom:.7rem;border-bottom:2px solid #192129}
h2,h3{margin:1.6em 0 .6em}
p,li{orphans:3;widows:3}
pre,blockquote{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f7;padding:.7rem;margin:1rem 0}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #b8c0c8;padding:.4rem;text-align:left}
img{display:block;max-width:100%;height:auto;margin:auto}figure{margin:1.4rem 0;break-inside:avoid}
figcaption{margin-top:.6rem;color:#4c5660;font-size:.9rem}.katex-display{overflow-wrap:anywhere;overflow-x:auto}
@media print{@page{margin:16mm}body{max-width:none;margin:0;padding:0;font-size:11pt}.katex-display{overflow:visible}.figures img{max-height:185mm}a{color:inherit}}
</style></head><body><main><h1>${escapeHtml(chat.title)}</h1>
${content || "<p>No study material has been recorded yet.</p>"}
${figures(chat)}
</main></body></html>`;
}

export function exportStudyHtml(chatId: string, request: Request): Response {
	const chat = getChat(chatId);
	if (!chat) return Response.json({ error: "Session not found." }, { status: 404 });
	const scope = new URL(request.url).searchParams.get("scope") === "session" ? "session" : "revision";
	const base = chat.title.normalize("NFKD").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
	return new Response(renderStudyHtml(chat, scope), { headers: {
		"Content-Type": "text/html; charset=utf-8",
		"Content-Disposition": `attachment; filename="${base || "learnharness"}-${scope}.html"`,
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
	} });
}

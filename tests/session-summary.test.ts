import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatRecord } from "../src/core/contracts.ts";
import { sessionPlanProgress } from "../src/core/plan-tree.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { cleanForkContext, sessionSummary, sessionSummaryMarkdown } from "../src/core/session-summary.ts";
import { renderStudyHtml } from "../src/server/study-export.ts";

const tree = { version: 1, nodes: [{ id: "rays", title: "Ray geometry" }, { id: "lens", title: "Lens equations" }], edges: [] };
const latex = String.raw`\frac{1}{f}=\frac{1}{u}+\frac{1}{v}`;
const solution = ["**Power** — Reciprocal focal length in metres.", "", `$$\n\\boxed{${latex}}\n$$`, "",
	"````md", "$\\boxed{hidden}$", "**Internal** — This example stays code.", "````", "", "`$\\boxed{inlineCode}$`"].join("\n");
const explanation = {
	id: "solution", role: "assistant", content: [{ type: "text", text: solution },
		{ type: "toolCall", id: "first", name: "explain", arguments: { nodeId: "rays" } },
		{ type: "toolCall", id: "second", name: "explain", arguments: { nodeId: "lens" } }],
	timestamp: 1000,
} as LhMessage;

test("extracts nested boxed formulas and definitions, keeps pins, and skips literal code", () => {
	const summary = sessionSummary([explanation], tree, [latex, "v=c/f"]);
	assert.deepEqual(summary.formulas, [{ latex, pinned: true }, { latex: "v=c/f", pinned: true }]);
	assert.deepEqual(summary.definitions, [{ term: "Power", meaning: "Reciprocal focal length in metres." }]);
	assert.deepEqual(summary.coveredTopics, ["Ray geometry"]);
	assert.deepEqual(sessionPlanProgress(tree, [explanation]), { completed: 1, total: 2, currentLabel: "Lens equations" });
	assert.deepEqual(sessionPlanProgress(tree, []), { completed: 0, total: 2, currentLabel: null });
	assert.match(sessionSummaryMarkdown(summary), /\*\*Power\*\*/);
});

test("caps clean fork context while keeping complete formula blocks", () => {
	const pins = Array.from({ length: 16 }, (_, index) => `${index}${"x".repeat(2230)}`);
	const context = cleanForkContext([explanation], sessionSummary([explanation], tree, pins), "Lens practice");
	assert.ok(context.length < 7550);
	assert.ok(context.includes(pins[0]!));
	assert.ok(!context.includes(pins[1]!));
	assert.match(context, /\n\$\$\n/);
	assert.match(context, /Ray geometry/);
});

test("exports portable print HTML with embedded KaTeX fonts and SVG diagrams", () => {
	const visual = {
		id: "figure", role: "custom", customType: "subagent-steer", content: "", display: true, timestamp: 1100,
		details: { kind: "visual", result: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M1 1L9 9"/></svg>', notes: "Principal ray <demo>" } },
	} as LhMessage;
	const chat: ChatRecord = { id: "lens", createdAt: "2026-01-01", updatedAt: "2026-01-01", title: "Lens <revision>", tree, messages: [explanation, visual] };
	const revised = renderStudyHtml(chat, "revision");
	assert.match(revised, /<span class="katex-display">/);
	assert.match(revised, /data:font\/woff2;base64,/);
	assert.match(revised, /data:image\/svg\+xml;base64,/);
	assert.match(revised, /Principal ray &lt;demo&gt;/);
	assert.match(revised, /<title>Lens &lt;revision&gt;<\/title>/);
	assert.match(revised, /@media print/);
	assert.match(revised, /Content-Security-Policy/);
	const transcript = renderStudyHtml(chat, "session");
	assert.match(transcript, /Reciprocal focal length in metres/);
	assert.match(transcript, /<span class="katex-display">/);
});

import { readContentSpans } from "./content-reader.ts";
import { derivePlanStatusesLh, type PlanTree } from "./contracts/plan.ts";
import { failedOutputCallIds, userFacingTextOf, type LhMessage } from "./native-messages.ts";

export interface SessionFormula {
	latex: string;
	pinned: boolean;
}

export interface SessionDefinition {
	term: string;
	meaning: string;
}

export interface SessionSummary {
	formulas: SessionFormula[];
	definitions: SessionDefinition[];
	coveredTopics: string[];
}

export const MAX_PINNED_FORMULAS = 64;
export const MAX_FORMULA_LENGTH = 2400;

export function cleanFormula(value: unknown): string | undefined {
	if (typeof value !== "string" || value.trim().length > MAX_FORMULA_LENGTH) return undefined;
	return value.trim() || undefined;
}

function boxedFormulas(tex: string): string[] {
	const result: string[] = [];
	for (const match of tex.matchAll(/\\boxed\s*\{/g)) {
		const start = match.index + match[0].length;
		let depth = 1;
		for (let cursor = start; cursor < tex.length; cursor++) {
			if (tex[cursor] === "\\") { cursor++; continue; }
			if (tex[cursor] === "{") depth++;
			else if (tex[cursor] === "}" && --depth === 0) {
				const latex = cleanFormula(tex.slice(start, cursor));
				if (latex) result.push(latex);
				break;
			}
		}
	}
	return result;
}

function teacherText(messages: readonly LhMessage[]): string[] {
	const failed = failedOutputCallIds(messages);
	return messages.flatMap(message => message.role === "assistant" ? userFacingTextOf(message.content, failed) : []);
}

export function sessionSummary(
	messages: readonly LhMessage[], tree?: PlanTree | null, pins: readonly string[] = [],
): SessionSummary {
	const formulas = new Map<string, SessionFormula>();
	const definitions = new Map<string, SessionDefinition>();
	const add = (raw: string, pinned = false) => {
		const latex = cleanFormula(raw);
		if (latex && !formulas.has(latex)) formulas.set(latex, { latex, pinned });
	};
	for (const pin of pins) add(pin, true);

	for (const text of teacherText(messages)) {
		const spans = readContentSpans(text);
		for (const span of spans) {
			if (span.kind === "prose") {
				for (const box of boxedFormulas(span.raw)) add(box);
			}
			if (span.kind !== "math") continue;
			const boxes = boxedFormulas(span.body);
			for (const box of boxes) add(box);
			if (span.display || span.open.startsWith("$$")) {
				// A lone boxed display already contributed its unwrapped expression.
				const unwrapped = /^\\boxed\s*\{([\s\S]*)\}$/.exec(span.body.trim())?.[1]?.trim();
				if (boxes.length !== 1 || boxes[0] !== unwrapped) add(span.body);
			}
		}
		const prose = spans.map(span => span.kind === "code" ? span.raw.replace(/[^\n]/g, " ") : span.raw).join("");
		for (const line of prose.split(/\r?\n/)) {
			const match = /^\s*(?:[-*+]\s+|\d+\.\s+)?\*\*([^*]{1,100})\*\*\s*(.*)$/.exec(line);
			if (!match) continue;
			const label = match[1]!.trim(), tail = match[2]!.trim();
			const punctuation = /^[:—–-]\s*(.*)$/.exec(tail);
			const term = label.replace(/:$/, "").trim();
			const meaning = (punctuation?.[1] ?? (label.endsWith(":") || /^(?:is|are|means?)\s/i.test(tail) ? tail : "")).trim();
			if (term && meaning && !definitions.has(term.toLowerCase())) {
				definitions.set(term.toLowerCase(), { term, meaning });
			}
		}
	}
	const visited = tree ? derivePlanStatusesLh(tree, messages).visited : new Set<string>();
	return {
		formulas: [...formulas.values()], definitions: [...definitions.values()],
		coveredTopics: tree?.nodes.filter(node => visited.has(node.id)).map(node => node.title) ?? [],
	};
}

export function sessionSummaryMarkdown(summary: SessionSummary, title?: string): string {
	const sections: string[] = [];
	if (title) sections.push(`# ${title}`);
	if (summary.formulas.length) sections.push(`## Formulas\n\n${summary.formulas.map(formula => `$$\n${formula.latex}\n$$`).join("\n\n")}`);
	if (summary.definitions.length) sections.push(`## Key takeaways\n\n${summary.definitions.map(definition => `- **${definition.term}** — ${definition.meaning}`).join("\n")}`);
	if (summary.coveredTopics.length) sections.push(`## Covered topics\n\n${summary.coveredTopics.map(topic => `- ${topic}`).join("\n")}`);
	return sections.join("\n\n");
}

export function cleanForkContext(messages: readonly LhMessage[], summary: SessionSummary, title: string): string {
	const budget: SessionSummary = { formulas: [], definitions: [], coveredTopics: [] };
	for (const formula of summary.formulas.slice(0, 10)) {
		budget.formulas.push(formula);
		if (sessionSummaryMarkdown(budget).length > 3500) budget.formulas.pop();
	}
	for (const definition of summary.definitions.slice(0, 10)) {
		budget.definitions.push(definition);
		if (sessionSummaryMarkdown(budget).length > 4500) budget.definitions.pop();
	}
	for (const topic of summary.coveredTopics.slice(0, 20)) {
		budget.coveredTopics.push(topic);
		if (sessionSummaryMarkdown(budget).length > 5200) budget.coveredTopics.pop();
	}
	const sheet = sessionSummaryMarkdown(budget);
	const recent = teacherText(messages).slice(-2).join("\n\n").slice(-2200);
	return [`Study context carried from “${title}”`, sheet, recent ? `## Recent explanation\n\n${recent}` : ""].filter(Boolean).join("\n\n");
}

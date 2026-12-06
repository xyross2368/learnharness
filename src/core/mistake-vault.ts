import type { ChatRecord } from "./contracts.ts";
import { PRACTICE_CONCLUDE_TOOL, PRACTICE_PROBLEM_TOOL, type LhMessage } from "./native-messages.ts";
import { readPluginProblemSnapshot, readPluginProblemSubmission } from "./plugin-problems.ts";
import type { QuestionAnswerData } from "./question-core.ts";

type MistakeStatus = "missed" | "partial";
export const MISTAKE_PAGE_SIZE = 30;

export interface StudyAttempt {
	messageId: string;
	text: string;
	imageCount: number;
	submittedAt?: number;
}

export interface PracticeHistoryEntry {
	id: string;
	messageId: string;
	prompt: string;
	correction: string;
	targets: string[];
	posedAt: number;
	attempts: StudyAttempt[];
	conclusion?: { at: number; status: MistakeStatus | "solved"; feedback: string; grades: AttemptGrade[] };
}

interface AttemptGrade { index: number; status: MistakeStatus; feedback?: string }

export interface StudyMistake extends StudyAttempt {
	id: string;
	chatId: string;
	topic: string;
	prompt: string;
	correction: string;
	feedback?: string;
	status: MistakeStatus;
	at: number;
}

const text = (value: unknown, max = 12_000) => typeof value === "string" ? value.trim().slice(0, max) : "";
const strings = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(item => typeof item === "string" ? [item] : []) : [];
const imageCount = (value: unknown) => Array.isArray(value) ? value.length
	: value && typeof value === "object" ? Object.values(value).reduce<number>((count, images) => count + (Array.isArray(images) ? images.length : 0), 0) : 0;

export function practiceHistory(messages: readonly LhMessage[]): PracticeHistoryEntry[] {
	const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
	const problems: PracticeHistoryEntry[] = [];
	let active: PracticeHistoryEntry | undefined;
	let pluginId: string | undefined;
	for (const message of messages) {
		if (message.role === "assistant" && message.stopReason !== "aborted" && message.stopReason !== "error") {
			for (const block of message.content) if (block.type === "toolCall") calls.set(block.id, { name: block.name, args: block.arguments });
		}
		if (message.role === "custom" && active) {
			const details = message.details as { problemCallId?: string; text?: string; images?: unknown } | undefined;
			if (message.customType === "practice-thinking" && details?.problemCallId === active.id) {
				active.attempts.push({ messageId: message.id, text: text(details.text), imageCount: imageCount(details.images), submittedAt: message.timestamp });
			}
			if (message.customType === "plugin-problem-submission" && pluginId) {
				const submitted = readPluginProblemSubmission(message.details);
				if (submitted?.problemId === pluginId) active.attempts.push({ messageId: message.id,
					text: text([submitted.thinking, typeof submitted.submission === "string" ? submitted.submission : JSON.stringify(submitted.submission)].filter(Boolean).join("\n\n")), imageCount: imageCount(submitted.images), submittedAt: message.timestamp });
			}
			if (message.customType === "problem-dismissed" && details?.problemCallId === active.id) {
				active.conclusion = { at: message.timestamp, status: "missed", feedback: "Problem skipped.", grades: [] };
				active = undefined;
			}
		}
		if (message.role !== "toolResult" || message.isError) continue;
		const call = calls.get(message.toolCallId);
		if (!call || call.name !== message.toolName) continue;
		const result = message.details as { ok?: boolean; pluginProblem?: unknown } | undefined;
		if (result?.ok === false) continue;
		const snapshot = readPluginProblemSnapshot(result?.pluginProblem);
		const input = snapshot?.input ?? (call.name === PRACTICE_PROBLEM_TOOL ? call.args : null);
		if (input && text(input.statement)) {
			pluginId = snapshot?.problemId;
			active = { id: message.toolCallId, messageId: message.id, prompt: text(input.statement),
				correction: text(input.modelSolution), targets: strings(input.target), posedAt: message.timestamp, attempts: [] };
			problems.push(active);
		} else if (active && call.name === PRACTICE_CONCLUDE_TOOL) {
			const outcome = call.args.outcome;
			const status = outcome === "solved" ? "solved" : outcome === "solvedWithHints" ? "partial" : "missed";
			const grades = Array.isArray(call.args.attemptGrades) ? call.args.attemptGrades.filter((grade): grade is AttemptGrade =>
				!!grade && Number.isInteger(grade.index) && grade.index > 0 && grade.index <= active!.attempts.length &&
				(grade.status === "missed" || grade.status === "partial")) : [];
			if (["solved", "solvedWithHints", "movedOn", "surrendered", "dismissed"].includes(outcome as string)) {
				active.conclusion = { at: message.timestamp, status, feedback: text(call.args.verdict), grades };
			}
			active = undefined;
		}
	}
	return problems;
}

export function extractMistakes(chat: ChatRecord, graphNames: ReadonlyMap<string, string> = new Map()): StudyMistake[] {
	const mistakes: StudyMistake[] = [];
	const nodes = new Map(chat.tree?.nodes.map(node => [node.id, node.title]));
	const topics = new Map<string, string>();
	for (const message of chat.messages) {
		if (message.role === "assistant") for (const call of message.content) {
			if (call.type !== "toolCall" || call.name !== "quiz") continue;
			const id = call.arguments.nodeId;
			if (typeof id === "string") topics.set(call.id, nodes.get(id) ?? graphNames.get(id) ?? chat.title);
		}
		if (message.role !== "toolResult" || message.isError || message.toolName !== "quiz") continue;
		const details = message.details as Partial<QuestionAnswerData> | undefined;
		const prompt = text(details?.questionText);
		if (!details || !prompt || (details.correct !== false && details.dismissed !== true)) continue;
		const selected = Array.isArray(details.answers) ? details.answers : [];
		const correct = Array.isArray(details.correctIndices) ? details.correctIndices : [];
		const options = Array.isArray(details.options) ? details.options : [];
		const answer = selected.map(option => text(options.find(candidate => candidate.index === option.index)?.label ?? option.label)).filter(Boolean).join("\n");
		const attempt = [details.dismissed ? "Question skipped." : details.dontKnow ? "I don’t know." : answer, text(details.thinking ?? details.note)].filter(Boolean).join("\n\n");
		const expected = correct.map(index => text(options.find(option => option.index === index)?.label)).filter(Boolean).join("\n");
		mistakes.push({ id: message.id, chatId: chat.id, messageId: message.id, topic: topics.get(message.toolCallId) ?? chat.title,
			prompt, text: attempt, imageCount: imageCount(details.images), correction: [expected, text(details.explanation)].filter(Boolean).join("\n\n"),
			status: selected.some(option => correct.includes(option.index)) ? "partial" : "missed", at: message.timestamp });
	}
	if (chat.kind === "practice") for (const problem of practiceHistory(chat.messages)) {
		const outcome = problem.conclusion;
		if (!outcome) continue;
		const topic = problem.targets.map(id => graphNames.get(id) ?? nodes.get(id) ?? id).join(", ") || chat.title;
		const full = { chatId: chat.id, topic, prompt: problem.prompt, correction: problem.correction, at: outcome.at };
		const recorded = new Set<number>();
		for (const grade of outcome.grades) {
			if (recorded.has(grade.index)) continue;
			recorded.add(grade.index);
			mistakes.push({ ...full, ...problem.attempts[grade.index - 1]!, id: `${problem.id}:${grade.index}`,
				status: grade.status, feedback: text(grade.feedback) || undefined });
		}
		if (outcome.status !== "solved" && (recorded.size === 0 || outcome.status === "missed" && !recorded.has(problem.attempts.length))) {
			const last = problem.attempts.at(-1) ?? { messageId: problem.messageId, text: "", imageCount: 0 };
			mistakes.push({ ...full, ...last, id: problem.id, status: outcome.status, feedback: outcome.feedback });
		}
	}
	return mistakes.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

export function mistakeRetestPrompt(mistake: StudyMistake): string {
	return `Give me a fresh Practice problem on ${mistake.topic}. Test the same skill as this earlier problem, using a different setup or numbers. Let me attempt it before showing any solution.\n\n${mistake.prompt.slice(0, 4000)}`;
}

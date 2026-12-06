import type { PracticeHistoryEntry } from "./mistake-vault.ts";

export const PRACTICE_EXAM_LENGTHS = [30, 60, 180] as const;
export const PRACTICE_PACING_TARGETS = [1, 2, 3, 5, 10] as const;
export type PracticeExamLength = typeof PRACTICE_EXAM_LENGTHS[number];
export type PracticePacingTarget = typeof PRACTICE_PACING_TARGETS[number];

export interface PracticeExam {
	id: string;
	startedAt: number;
	minutes: PracticeExamLength;
	targetMinutes: PracticePacingTarget;
	flagged: string[];
	stoppedAt?: number;
	memoryLogged?: boolean;
}

export interface PracticeExamRow {
	id: string;
	messageId: string;
	prompt: string;
	topic: string;
	elapsedMs: number;
	status: "active" | "solved" | "partial" | "missed" | "unanswered";
	flagged: boolean;
	slow: boolean;
}

export function examDeadline(exam: PracticeExam): number {
	return exam.startedAt + exam.minutes * 60_000;
}

export function examRemaining(exam: PracticeExam, now: number): number {
	return exam.stoppedAt === undefined ? Math.max(0, examDeadline(exam) - now) : 0;
}

export function examRows(exam: PracticeExam, history: readonly PracticeHistoryEntry[], now: number, title: string,
	names: ReadonlyMap<string, string> = new Map()): PracticeExamRow[] {
	const end = Math.min(examDeadline(exam), exam.stoppedAt ?? now);
	const finished = examRemaining(exam, now) === 0;
	return history.flatMap(problem => {
		if (problem.posedAt > end || problem.conclusion && problem.conclusion.at < exam.startedAt) return [];
		const lastAttempt = problem.attempts.at(-1)?.submittedAt;
		const graded = problem.conclusion && (problem.conclusion.at <= end || lastAttempt !== undefined && lastAttempt >= exam.startedAt && lastAttempt <= end);
		const stop = graded ? Math.min(problem.conclusion!.at, lastAttempt ?? end, end) : end;
		const elapsedMs = Math.max(0, stop - Math.max(exam.startedAt, problem.posedAt));
		return [{
			id: problem.id, messageId: problem.messageId, prompt: problem.prompt, elapsedMs,
			topic: problem.targets.map(id => names.get(id) ?? id).join(", ") || title,
			status: graded ? problem.conclusion!.status : finished ? "unanswered" : "active",
			flagged: exam.flagged.includes(problem.id), slow: elapsedMs >= exam.targetMinutes * 60_000,
		}];
	});
}

export function formatPracticeDuration(milliseconds: number): string {
	const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
	const hours = Math.floor(seconds / 3600);
	const mins = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
	const secs = String(seconds % 60).padStart(2, "0");
	return hours ? `${hours}:${mins}:${secs}` : `${mins}:${secs}`;
}

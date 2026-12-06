import { randomUUID } from "node:crypto";
import { mergeLearnerDistillation } from "../core/learner-profile.ts";
import { practiceHistory } from "../core/mistake-vault.ts";
import { examDeadline, examRemaining, examRows, PRACTICE_EXAM_LENGTHS, PRACTICE_PACING_TARGETS,
	type PracticeExam, type PracticeExamLength, type PracticePacingTarget } from "../core/practice-exam.ts";
import { learnerProfileStore } from "../store/learner-profile.ts";
import { stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export function settlePracticeExam(chatId: string, now = Date.now(), settledTurn = false): PracticeExam | undefined {
	const chat = stores.chatStore.getChat(chatId);
	const exam = chat?.practiceExam;
	if (!chat || !exam || exam.memoryLogged || examRemaining(exam, now) > 0 || (!settledTurn && isTurnRunning(chatId))) return exam;
	const finished = { ...exam, stoppedAt: exam.stoppedAt ?? examDeadline(exam), memoryLogged: true };
	const names = new Map(stores.graphStore.readNodes().map(node => [node.id, node.name]));
	const rows = examRows(finished, practiceHistory(chat.messages), now, chat.title, names);
	const recurringMistakes = rows.flatMap(row => {
		const patterns: Array<{ topic: string; pattern: string; hint: string }> = [];
		const topic = row.topic.slice(0, 100);
		if (row.slow) patterns.push({ topic, pattern: "Ran over the timed target for this topic.", hint: "Rehearse picking the method before starting the algebra." });
		if (row.status === "missed" || row.status === "partial" || row.status === "unanswered") patterns.push({
			topic, pattern: "Missed or left incomplete under timed Practice conditions.", hint: "Retest the topic with a fresh question and the same time target.",
		});
		return patterns;
	});
	if (recurringMistakes.length) {
		const memory = learnerProfileStore.read();
		if (!memory.pacedExams?.includes(exam.id)) {
			const dated = new Date(Math.max(now, Date.parse(memory.profile.updatedAt) + 1)).toISOString();
			const profile = mergeLearnerDistillation(memory.profile, { goals: [], stylePreferences: [], strengths: [], recurringMistakes }, dated, randomUUID);
			learnerProfileStore.write({ ...memory, profile, pacedExams: [...(memory.pacedExams ?? []), exam.id].slice(-512) });
		}
	}
	stores.chatStore.savePracticeExam(chat, finished);
	return finished;
}

export async function updatePracticeExam(chatId: string, request: Request): Promise<Response> {
	const body = await request.json().catch(() => null) as { action?: unknown; minutes?: unknown; targetMinutes?: unknown; examId?: unknown; problemId?: unknown; flagged?: unknown } | null;
	let chat = stores.chatStore.getChat(chatId);
	if (chat?.kind !== "practice") return Response.json({ error: "Pacing is available in Practice sessions." }, { status: 404 });
	const now = Date.now();
	let exam = chat.practiceExam;
	if (body?.action === "start") {
		const minutes = body.minutes as PracticeExamLength;
		const targetMinutes = body.targetMinutes as PracticePacingTarget;
		if (!PRACTICE_EXAM_LENGTHS.includes(minutes) || !PRACTICE_PACING_TARGETS.includes(targetMinutes)) {
			return Response.json({ error: "Choose an exam length and time target." }, { status: 400 });
		}
		if (exam && (examRemaining(exam, now) > 0 || isTurnRunning(chatId))) return Response.json({ error: "Finish the current exam first." }, { status: 409 });
		if (exam && !exam.memoryLogged) {
			settlePracticeExam(chatId, now);
			chat = stores.chatStore.getChat(chatId)!;
		}
		exam = { id: randomUUID(), startedAt: now, minutes, targetMinutes, flagged: [] };
	} else {
		if (!exam || exam.id !== body?.examId) return Response.json({ error: "This exam has changed. Reopen the session." }, { status: 409 });
		if (body.action === "flag" && typeof body.problemId === "string" && typeof body.flagged === "boolean") {
			const ids = examRows(exam, practiceHistory(chat.messages), now, chat.title).map(row => row.id);
			if (!ids.includes(body.problemId)) return Response.json({ error: "Choose a question from this exam." }, { status: 400 });
			const flagged = new Set(exam.flagged);
			if (body.flagged) flagged.add(body.problemId);
			else flagged.delete(body.problemId);
			exam = { ...exam, flagged: [...flagged] };
		} else if (body.action === "finish") {
			exam = { ...exam, stoppedAt: exam.stoppedAt ?? Math.min(now, examDeadline(exam)) };
		} else return Response.json({ error: "Choose a valid pacing action." }, { status: 400 });
	}
	stores.chatStore.savePracticeExam(chat, exam);
	return Response.json({ exam: settlePracticeExam(chatId, now) ?? exam, now });
}

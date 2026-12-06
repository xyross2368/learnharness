import assert from "node:assert/strict";
import { test } from "node:test";
import { examDeadline, examRemaining, examRows, formatPracticeDuration, type PracticeExam } from "../src/core/practice-exam.ts";
import type { PracticeHistoryEntry } from "../src/core/mistake-vault.ts";

const started = 1_000_000;
const exam: PracticeExam = { id: "practice", startedAt: started, minutes: 30, targetMinutes: 2, flagged: ["done"] };

function pose(id: string, offset: number): PracticeHistoryEntry {
	return { id, messageId: id, prompt: "Work out the peak current.", correction: "Use the impedance.", targets: ["current"], posedAt: started + offset, attempts: [] };
}

test("keeps countdown stable across reloads and stops on expiry or explicit finish", () => {
	assert.equal(examRemaining(exam, started + 60_000), 29 * 60_000);
	assert.equal(examRemaining(exam, examDeadline(exam) + 1), 0);
	assert.equal(examRemaining({ ...exam, stoppedAt: started + 60_000 }, started + 61_000), 0);
	assert.equal(formatPracticeDuration(180 * 60_000), "3:00:00");
});

test("tracks time, flags and outcomes only for questions that overlap the exam", () => {
	const old = { ...pose("old", -60_000), conclusion: { at: started - 20_000, status: "solved" as const, feedback: "", grades: [] } };
	const done = { ...pose("done", -10_000), attempts: [{ messageId: "work", text: "Work", imageCount: 0, submittedAt: started + 125_000 }],
		conclusion: { at: started + 150_000, status: "partial" as const, feedback: "", grades: [] } };
	const current = pose("current", 160_000);
	const future = pose("future", 1_990_000);
	const rows = examRows(exam, [old, done, current, future], started + 200_000, "Circuit session", new Map([["current", "Peak current"]]));
	assert.deepEqual(rows.map(row => [row.id, row.elapsedMs, row.status, row.flagged, row.slow, row.topic]), [
		["done", 125_000, "partial", true, true, "Peak current"], ["current", 40_000, "active", false, false, "Peak current"],
	]);
	assert.equal(examRows(exam, [current, future], examDeadline(exam) + 100, "Circuits")[0]?.status, "unanswered");
});

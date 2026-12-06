import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatRecord } from "../src/core/contracts.ts";
import { extractMistakes, mistakeRetestPrompt, practiceHistory } from "../src/core/mistake-vault.ts";
import { newThinkingMessage, type LhMessage } from "../src/core/native-messages.ts";

function chat(messages: LhMessage[], practice = false): ChatRecord {
	return { id: "study", title: "Optics", createdAt: "2026-01-01", updatedAt: "2026-01-01", messages, ...(practice ? { kind: "practice" } : {}) };
}

function call(id: string, name: string, args: Record<string, unknown>, timestamp = 1000): LhMessage {
	return { id: `assistant_${id}`, role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], timestamp, stopReason: "toolUse" } as LhMessage;
}

function result(id: string, toolName: string, details: unknown, timestamp = 1010, isError = false): LhMessage {
	return { id: `result_${id}`, role: "toolResult", content: [], toolCallId: id, toolName, isError, details, timestamp } as LhMessage;
}

test("retains a partially correct quiz response, its reasoning, and the full correction", () => {
	const details = { questionText: "Choose two correct statements.", correct: false, answers: [{ index: 1 }], correctIndices: [1, 2],
		options: [{ index: 1, label: "First" }, { index: 2, label: "Second" }], thinking: "I considered only one ray.", explanation: "Both satisfy the lens geometry.",
		images: { answer: [{ type: "image" }] } };
	const entries = extractMistakes(chat([
		call("quiz", "quiz", { nodeId: "lenses" }), result("quiz", "quiz", details),
		result("error", "quiz", details, 1020, true), result("correct", "quiz", { ...details, correct: true }),
	]), new Map([["lenses", "Ray geometry"]]));
	assert.equal(entries.length, 1);
	assert.deepEqual(entries[0], { id: "result_quiz", chatId: "study", messageId: "result_quiz", topic: "Ray geometry", prompt: details.questionText,
		text: "First\n\nI considered only one ray.", correction: "First\nSecond\n\nBoth satisfy the lens geometry.", status: "partial", at: 1010, imageCount: 1 });
	assert.match(mistakeRetestPrompt(entries[0]!), /fresh Practice problem on Ray geometry/);
	assert.doesNotMatch(mistakeRetestPrompt(entries[0]!), /Both satisfy/);
});

test("keeps missed Practice attempts even when the final answer solved the exercise", () => {
	const first = newThinkingMessage("pose", "The current is 2 A.");
	const second = newThinkingMessage("pose", "The current is 3 A.");
	const saved = chat([
		call("pose", "problem", { statement: "Find the current.", modelSolution: "Use Ohm’s law to obtain 3 A.", target: ["current"] }),
		result("pose", "problem", null, 1010), first, second,
		call("close", "conclude", { outcome: "solved", verdict: "Correct.", attemptGrades: [{ index: 1, status: "missed", feedback: "Used the wrong resistance." },
			{ index: 7, status: "missed" }, { index: 1, status: "partial" }] }), result("close", "conclude", { ok: true }, 3000),
	], true);
	const entries = extractMistakes(saved, new Map([["current", "Ohm’s law"]]));
	assert.equal(entries.length, 1);
	assert.equal(entries[0]?.messageId, first.id);
	assert.equal(entries[0]?.text, "The current is 2 A.");
	assert.equal(entries[0]?.correction, "Use Ohm’s law to obtain 3 A.");
	assert.equal(entries[0]?.feedback, "Used the wrong resistance.");
	assert.equal(practiceHistory(saved.messages)[0]?.conclusion?.status, "solved");
});

test("skips refused poses and retains the original work from older partial conclusions", () => {
	const work = newThinkingMessage("old", "I found the period, but not the phase.");
	const saved = chat([
		call("refused", "problem", { statement: "Other question", modelSolution: "Other answer" }), result("refused", "problem", null, 1100, true),
		call("old", "problem", { statement: "Find the period and phase.", modelSolution: "Read both from the signal." }), result("old", "problem", null, 1200),
		work, call("closed", "conclude", { outcome: "solvedWithHints", verdict: "Needed a phase hint." }), result("closed", "conclude", null, 1700),
	], true);
	assert.equal(practiceHistory(saved.messages).length, 1);
	const [entry] = extractMistakes(saved);
	assert.equal(entry?.messageId, work.id);
	assert.equal(entry?.status, "partial");
	assert.equal(entry?.correction, "Read both from the signal.");
});

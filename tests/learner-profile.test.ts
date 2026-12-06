import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, it } from "node:test";
import {
	emptyLearnerProfile, LEARNER_PROFILE_PROMPT_CHARS, learnerProfilePrompt,
	mergeLearnerDistillation, parseLearnerDistillation, parseLearnerProfile,
} from "../src/core/learner-profile.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-learner-profile-test-"));
process.env.LH_DATA_DIR = path.join(scratch, "data");
process.env.LH_AUTH_FILE = path.join(scratch, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
const { GET, PUT, POST } = await import("../app/api/learner-profile/route.ts");
const { stores } = await import("../src/server/index.ts");
const { learnerMemoryContext } = await import("../src/server/learner-profile.ts");
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const date = "2026-12-04T07:00:00.000Z";
const opticsMistake = { topic: "Optics", pattern: "Confuses object and image distance.", hint: "Label both distances." };

it("merges repeated evidence without erasing the learner's edits", () => {
	const first = {
		...emptyLearnerProfile(), goals: ["Understand optics"],
		recurringMistakes: [{ ...opticsMistake, id: "old", count: 2, updatedAt: date }],
	};
	const entry = { ...opticsMistake, topic: " optics ", hint: "Replacement hint." };
	const delta = parseLearnerDistillation({
		goals: ["  UNDERSTAND OPTICS  ", "Learn circuits"], stylePreferences: ["Short examples"],
		strengths: [], recurringMistakes: [entry, entry],
	});
	const next = mergeLearnerDistillation(first, delta, date, () => "fresh");
	assert.deepEqual(next.goals, ["Understand optics", "Learn circuits"]);
	assert.equal(next.recurringMistakes.length, 1);
	assert.equal(next.recurringMistakes[0]!.count, 3);
	assert.equal(next.recurringMistakes[0]!.hint, opticsMistake.hint);
	assert.equal(next.recurringMistakes[0]!.id, "old");
});

it("formats a bounded prompt only from an enabled, populated profile", () => {
	const profile = {
		...emptyLearnerProfile(),
		goals: ["Recognize lens geometry"], strengths: ["Understands circuits"],
		recurringMistakes: Array.from({ length: 20 }, (_, index) => ({
			...opticsMistake, hint: "i".repeat(320), pattern: "p".repeat(320), id: String(index), count: index + 1, updatedAt: date,
		})),
	};
	assert.equal(learnerProfilePrompt({ enabled: false, profile }), "");
	assert.equal(learnerProfilePrompt({ enabled: true, profile: emptyLearnerProfile() }), "");
	const prompt = learnerProfilePrompt({ enabled: true, profile });
	assert.match(prompt, /Recognize lens geometry/);
	assert.match(prompt, /Prior mistake/);
	assert.ok(prompt.length <= LEARNER_PROFILE_PROMPT_CHARS);
	assert.throws(() => parseLearnerProfile({ ...profile, version: 2 }), /unsupported version/);
});

const endpoint = "http://localhost/api/learner-profile";
const request = (method: string, payload?: unknown) => new Request(endpoint, {
	method, ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
});

it("saves and reopens an opted-in profile and prevents a stale overwrite", async () => {
	const empty = await (await GET(request("GET"))).json();
	assert.equal(empty.enabled, false);
	const profile = { ...empty.profile, goals: ["Derive the lens equation"] };
	const response = await PUT(request("PUT", { enabled: true, profile }));
	assert.equal(response.status, 200);
	assert.match(learnerMemoryContext(), /Derive the lens equation/);
	const saved = await (await GET(request("GET"))).json();
	assert.deepEqual(saved.profile.goals, profile.goals);
	assert.equal(saved.enabled, true);
	assert.equal(JSON.parse(fs.readFileSync(path.join(scratch, "data", "learner-profile.json"), "utf8")).version, 1);
	assert.equal((await PUT(request("PUT", { enabled: false, profile }))).status, 409);
	assert.equal((await (await GET(request("GET"))).json()).enabled, true);
	assert.equal((await PUT(request("PUT", { profile: saved.profile, enabled: false }))).status, 200);
	assert.equal(learnerMemoryContext(), "");
});

it("returns an actionable refusal if no distillation model is configured", async () => {
	const chat = stores.chatStore.createChat("Optics fixture");
	stores.chatStore.saveMessages(chat.id, [{ id: "test-message", role: "user", timestamp: 123, content: "Help me with ray diagrams." }]);
	const response = await POST(request("POST", { chatId: chat.id }));
	assert.equal(response.status, 503);
	assert.match((await response.json()).error, /Cheap or Strong model/);
	assert.equal((await (await GET(request("GET"))).json()).profile.recurringMistakes.length, 0);
});

import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { commandSearchRank } from "../src/core/command-search.ts";
import type { LhMessage } from "../src/core/native-messages.ts";
import { latestNarration } from "../src/core/session-narration.ts";
import { nextWeakChapter, parseSyllabusTitles, type SyllabusChapter } from "../src/core/syllabus.ts";
import { localDataBackup } from "../src/server/data-backup.ts";

test("ranks a direct match ahead of a fuzzy match and keeps multiple words", () => {
	assert.ok(commandSearchRank("lens pow", "Lens power") > commandSearchRank("lens pow", "A lesson on lens plate optics wavelength"));
	assert.ok(commandSearchRank("resnance", "RLC resonance") >= 0);
	assert.equal(commandSearchRank("resnance prism", "RLC resonance"), -1);
	assert.ok(commandSearchRank("cafe", "Café optics") > 0);
});

test("keeps syllabus titles unique and prioritizes evidenced weakness below mastery", () => {
	const chapters: SyllabusChapter[] = [
		{ id: "optics", title: "Ray Optics", status: "practiced", sessionIds: [] },
		{ id: "waves", title: "Waves", status: "not-started", sessionIds: [] },
		{ id: "circuits", title: "Circuit theory", status: "mastered", sessionIds: [] },
	];
	assert.deepEqual(parseSyllabusTitles("1. Ray Optics\n- Electromagnetic induction\n- [ ] Rotation\n- rotation", chapters), ["Electromagnetic induction", "Rotation"]);
	assert.equal(nextWeakChapter(chapters, [])?.id, "waves");
	assert.equal(nextWeakChapter(chapters, [{ topic: "Optics", count: 2 }, { topic: "Circuit theory", count: 9 }])?.id, "optics");
});

test("narrates current assistant prose in short chunks and skips source code", () => {
	const message = { id: "latest", role: "assistant", stopReason: "stop", content: [{ type: "text", text: "**Optical power**.\n\n```js\nsecretSource();\n```\n\nThe focal length is measured in metres. " + "Keep going. ".repeat(25) }] } as LhMessage;
	const narrator = latestNarration([message]);
	assert.equal(narrator?.id, "latest");
	assert.ok(narrator?.chunks.every(chunk => chunk.length <= 220));
	assert.match(narrator!.chunks.join(" "), /Optical power/);
	assert.doesNotMatch(narrator!.chunks.join(" "), /secretSource/);
});

test("streams a timestamped local archive and excludes both default and relocated credentials", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "learnharness-backup-test-"));
	const auth = path.join(root, "custom-local-auth");
	await mkdir(path.join(root, "chats"));
	const chat = Buffer.from("fixture bytes " + "π".repeat(65_537));
	await Promise.all([
		writeFile(path.join(root, "chats", "fixture.json"), chat),
		writeFile(path.join(root, "auth.json"), "synthetic credential"),
		writeFile(path.join(root, "chatgpt-credentials.json"), "synthetic session credentials"),
		writeFile(path.join(root, ".env.local"), "synthetic environment"),
		writeFile(auth, "synthetic relocated credential"),
	]);
	const response = localDataBackup(root, auth, new Date("2026-01-01T11:22:33Z"));
	assert.match(response.headers.get("content-disposition") ?? "", /LearnHarness-backup-2026-01-01T11-22-33/);
	const bundle = await response.json();
	assert.equal(bundle.format, "learnharness-backup");
	assert.equal(bundle.encoding, "base64");
	assert.deepEqual(bundle.files.map((entry: { path: string }) => entry.path), ["chats/fixture.json"]);
	assert.deepEqual(Buffer.from(bundle.files[0].data, "base64"), chat);
});

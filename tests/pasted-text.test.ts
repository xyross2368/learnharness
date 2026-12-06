import assert from "node:assert/strict";
import { test } from "node:test";
import { inputAppends, parseChatInput, parseUserSteerInput } from "../src/core/input-events.ts";
import { newUserSteer, toLlmMessages } from "../src/core/native-messages.ts";
import { MAX_PASTED_TEXT_BYTES, shouldAttachPastedText, validatePastedTextAttachments } from "../src/core/pasted-text.ts";
import { projectView } from "../src/core/view.ts";

test("attaches a paste at 4,000 characters or 20 lines", () => {
	assert.equal(shouldAttachPastedText("🙂".repeat(3_999)), false);
	assert.equal(shouldAttachPastedText("🙂".repeat(4_000)), true);
	assert.equal(shouldAttachPastedText(Array(19).fill("part").join("\r\n")), false);
	assert.equal(shouldAttachPastedText(Array(20).fill("part").join("\r\n")), true);
	assert.equal(shouldAttachPastedText("\n".repeat(40)), false);
});

test("validates complete attachments against a shared UTF-8 budget", () => {
	const exactLimit = "é".repeat(MAX_PASTED_TEXT_BYTES / 2);
	assert.deepEqual(validatePastedTextAttachments([exactLimit]), [exactLimit]);
	assert.throws(() => validatePastedTextAttachments([exactLimit, "x"]), /256 KiB/);
	assert.throws(() => parseChatInput({ type: "text", text: "caption", pastedText: [" "] }), /must contain text/);
	assert.throws(() => parseChatInput({ type: "text", text: "caption", pastedText: Array(9).fill("part") }), /up to 8/);
});

test("text-only opening messages and steers preserve the attachment and send it as standard model text", () => {
	const source = "  Keep leading whitespace\r\nΔV = 3\r\n\r\nend  ";
	const input = parseChatInput({ type: "text", text: "", pastedText: [source, "another file"] });
	const native = inputAppends({ messages: [] }, input);
	assert.deepEqual(projectView(native)[0]?.parts, [{ type: "pasted-text", text: source }, { type: "pasted-text", text: "another file" }]);
	const message = toLlmMessages(native)[0];
	assert.equal(message?.role, "user");
	assert.deepEqual(message?.content, [
		{ type: "text", text: `[pasted-text.txt]\n${source}` },
		{ type: "text", text: "[pasted-text-2.txt]\nanother file" },
	]);
	const steer = parseUserSteerInput({ type: "steer", id: "steer_test", text: "", pastedText: [source] });
	assert.deepEqual(toLlmMessages([newUserSteer(steer.text, steer.id, steer.images, steer.pastedText)])[0]?.content,
		[{ type: "text", text: `[pasted-text.txt]\n${source}` }]);
});

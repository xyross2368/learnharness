import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatSessionComposer } from "../components/composer.tsx";
import { usePendingComposerImages } from "../components/pending-composer-images.ts";
import { MAX_COMPOSER_IMAGE_BYTES } from "../src/core/plugin-submissions.ts";

Object.assign(globalThis, { React });

function sample(name: string) {
	return new File(["fixture"], name, { type: "image/png" });
}

test("an image-only chat draft renders a removable thumbnail and a Send button even during a turn", () => {
	const image = { id: "1", file: sample("snip.png"), previewUrl: "blob:fixture" };
	for (const busy of [false, true]) {
		const html = renderToStaticMarkup(<ChatSessionComposer busy={busy} value="" revision={0} onChange={() => {}}
			onSend={() => {}} onStop={() => {}} sendAllowed dictationActive={false} nextProblem
			pendingImages={[image]} onRemoveImage={() => {}} />);
		const { document } = parseHTML(html);
		const strip = document.querySelector('[data-testid="pending-images"]')!;
		assert.equal(strip.querySelector("img")?.getAttribute("src"), image.previewUrl);
		assert.ok(strip.querySelector('[aria-label="Remove snip.png"]'));
		assert.equal(strip.closest('[data-testid="composer-attachments"]')?.nextElementSibling?.getAttribute("data-testid"), "composer");
		const send = document.querySelector('[aria-label="Send"]');
		assert.ok(send);
		assert.equal(send.hasAttribute("disabled"), false);
		assert.equal(document.querySelector('[data-testid="next-problem-button"]'), null);
	}
});

test("pasted text and images share the same attachment row, with no added draft text", () => {
	const image = { id: "1", file: sample("figure.png"), previewUrl: "blob:figure" };
	const text = { id: "1", text: "This body belongs in the preview." };
	for (const pendingImages of [[], [image]]) {
		const { document } = parseHTML(renderToStaticMarkup(<ChatSessionComposer busy={false} value="" revision={0} onChange={() => {}}
			onSend={() => {}} onStop={() => {}} sendAllowed dictationActive={false} pendingImages={pendingImages}
			pendingText={[text]} onRemoveText={() => {}} />));
		const row = document.querySelector('[data-testid="composer-attachments"]')!;
		assert.ok(row.querySelector('[aria-label="Preview pasted-text.txt"]'));
		assert.ok(row.querySelector('[aria-label="Remove pasted-text.txt"]'));
		assert.equal(row.querySelectorAll("img").length, pendingImages.length);
		assert.ok(!document.body.textContent?.includes(text.text));
		assert.equal(document.querySelector('[aria-label="Send"]')?.hasAttribute("disabled"), false);
	}
});

test("draft URL lifetime follows removal, accepted snapshots, and session unmount", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [name, value] of Object.entries({ window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	}
	const root = createRoot(dom.document.getElementById("root")!);
	let drafts!: ReturnType<typeof usePendingComposerImages>;
	function Harness() { drafts = usePendingComposerImages(); return null; }
	let unmounted = false;
	try {
		await act(async () => root.render(<Harness />));
		const oversized = sample("too big.png");
		Object.defineProperty(oversized, "size", { value: MAX_COMPOSER_IMAGE_BYTES + 1 });
		const files = Array.from({ length: 11 }, (_, index) => sample(`page-${index}.png`));
		await act(async () => drafts.add([oversized, ...files]));
		assert.deepEqual(drafts.images.map(image => image.file), files.slice(0, 10));
		assert.match(drafts.notice, /25 MiB.*10 images/);
		const captured = drafts.capture();
		const first = captured[0]!;
		assert.ok(resolveObjectURL(first.previewUrl));
		await act(async () => { drafts.remove([first.id]); });
		assert.equal(resolveObjectURL(first.previewUrl), undefined);
		await act(async () => { drafts.add([files[10]!]); });
		const newer = drafts.images.at(-1)!;
		await act(async () => { drafts.remove(captured.map(image => image.id)); });
		assert.deepEqual(drafts.images, [newer]);
		for (const image of captured) assert.equal(resolveObjectURL(image.previewUrl), undefined);
		assert.ok(resolveObjectURL(newer.previewUrl));
		await act(async () => root.unmount());
		unmounted = true;
		assert.equal(resolveObjectURL(newer.previewUrl), undefined);
	} finally {
		if (!unmounted) await act(async () => root.unmount());
		for (const [name, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, name, descriptor);
			else Reflect.deleteProperty(globalThis, name);
		}
	}
});

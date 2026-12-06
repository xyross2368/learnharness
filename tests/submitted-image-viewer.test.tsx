import React, { act, useRef, useState } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { SubmittedImages } from "../components/submitted-images.tsx";
import { imagePreviewFilename, MermaidOverlay, SessionMermaidContext, type SessionImage } from "../components/session-overlay.tsx";
import { InteractionLayersProvider, useInteractionLayer, useInteractionLayers, type InteractionLayersController } from "../components/interaction-layers.tsx";

Object.assign(globalThis, { React });
const image = { type: "image" as const, mimeType: "image/png", data: "iVBORw0KGgo=" };
const source = `data:${image.mimeType};base64,${image.data}`;

test("image download filenames use the offered bytes' format", () => {
	assert.equal(imagePreviewFilename("image/png", "pasted-image-1"), "pasted-image-1.png");
	assert.equal(imagePreviewFilename("image/jpeg", "page-2.png"), "page-2.jpg");
	assert.equal(imagePreviewFilename("image/webp", "exam.v2.webp"), "exam.v2.webp");
});

test("two through ten submitted images use one scrollable row of fixed-height, uncropped thumbnails", () => {
	for (const count of [2, 10]) {
		const images = Array.from({ length: count }, (_, index) => ({ ...image, data: Buffer.from(String(index)).toString("base64") }));
		const html = renderToStaticMarkup(<SessionMermaidContext.Provider value={{ openMermaid() {}, openFigure() {}, openImage() {} }}>
			<SubmittedImages images={images} />
		</SessionMermaidContext.Provider>);
		const { document } = parseHTML(html);
		const strip = document.querySelector('[data-testid="submitted-images"]')!;
		assert.ok(strip.classList.contains("flex"));
		assert.ok(strip.classList.contains("flex-nowrap"));
		assert.ok(strip.classList.contains("overflow-x-auto"));
		const thumbnails = Array.from(strip.children);
		assert.equal(thumbnails.length, count);
		for (const [index, thumbnail] of thumbnails.entries()) {
			assert.equal(thumbnail.tagName, "FIGURE");
			assert.ok(thumbnail.classList.contains("h-26"));
			assert.ok(thumbnail.classList.contains("shrink-0"));
			assert.ok(thumbnail.classList.contains("rounded-lg"));
			const img = thumbnail.querySelector("img")!;
			assert.ok(img.classList.contains("object-contain"));
			assert.equal(img.getAttribute("src"), `data:image/png;base64,${images[index]!.data}`);
			assert.equal(thumbnail.querySelector("button")?.getAttribute("aria-label"), `Open submitted image ${index + 1} fullscreen`);
		}
	}
});

test("raster images reuse the figure viewport without SVG markup, white backing or inversion", () => {
	const html = renderToStaticMarkup(<InteractionLayersProvider><MermaidOverlay image={{ src: source, width: 2000, height: 1375 }} onClose={() => {}} /></InteractionLayersProvider>);
	const { document } = parseHTML(html);
	const overlay = document.querySelector('[data-testid="mermaid-overlay"]')!;
	assert.equal(overlay.getAttribute("aria-label"), "Image focus");
	assert.equal(overlay.querySelector("img")?.getAttribute("src"), source);
	assert.equal(overlay.querySelector("img")?.getAttribute("draggable"), "false");
	assert.equal(overlay.querySelector("svg image"), null);
	assert.equal(overlay.querySelector("[data-lh-overlay-chart]"), null);
	assert.ok(overlay.querySelector('[aria-label="Zoom in"]'));
	assert.ok(overlay.querySelector('[aria-label="Zoom out"]'));
	assert.ok(overlay.querySelector('[aria-label="Fit image to view"]'));
	assert.equal(overlay.querySelector('[aria-label="Zoom level"]')?.textContent, "100%");
	assert.equal(overlay.querySelector('a[download][aria-label="Download image"]')?.getAttribute("href"), source);
	assert.doesNotMatch(html, /filter:invert|bg-white/);
});

test("clicking a thumbnail opens the same accepted bytes in the shared viewer and X closes it", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const root = createRoot(document.getElementById("root")!);
	function Harness() {
		const [focus, setFocus] = useState<SessionImage | null>(null);
		return <SessionMermaidContext.Provider value={{ openMermaid() {}, openFigure() {}, openImage: setFocus }}>
			<SubmittedImages images={[image]} />
			{focus && <MermaidOverlay image={focus} onClose={() => setFocus(null)} />}
		</SessionMermaidContext.Provider>;
	}
	try {
		await act(async () => root.render(<InteractionLayersProvider><Harness /></InteractionLayersProvider>));
		const thumbnail = document.querySelector('[data-testid="submitted-images"] img')!;
		Object.defineProperties(thumbnail, { naturalWidth: { value: 2000 }, naturalHeight: { value: 1375 } });
		await act(async () => { document.querySelector('[aria-label="Open submitted image fullscreen"]')!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		const expanded = document.querySelector('[data-testid="mermaid-overlay"] img')!;
		assert.equal(expanded.getAttribute("src"), thumbnail.getAttribute("src"));
		const download = document.querySelector('[aria-label="Download image"]')!;
		assert.equal(download.getAttribute("href"), source);
		assert.equal(download.getAttribute("download"), "submitted-image-1.png");
		await act(async () => { document.querySelector('[data-testid="mermaid-overlay-close"]')!.dispatchEvent(new dom.window.Event("click", { bubbles: true })); });
		assert.equal(document.querySelector('[data-testid="mermaid-overlay"]'), null);
		assert.equal(document.querySelector('[data-testid="submitted-images"] img'), thumbnail);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});

test("image zoom controls update the percentage and Escape dismisses one layer per press", async () => {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	class ViewportObserver {
		constructor(private update: () => void) {}
		observe(element: HTMLElement) {
			Object.defineProperties(element, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
			this.update();
		}
		disconnect() {}
	}
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({
		window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
		ResizeObserver: ViewportObserver, requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1; },
		cancelAnimationFrame: () => {}, IS_REACT_ACT_ENVIRONMENT: true,
	})) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const root = createRoot(document.getElementById("root")!);
	let controller!: InteractionLayersController;
	let showModal!: () => void;
	function Harness() {
		controller = useInteractionLayers();
		const [open, setOpen] = useState(true);
		const [modal, setModal] = useState(false);
		showModal = () => setModal(true);
		const modalRef = useRef<HTMLDivElement>(null);
		useInteractionLayer({ kind: "modal", enabled: modal, rootRef: modalRef, onClose: () => { setModal(false); return "closed"; } });
		return <>
			{open && <MermaidOverlay image={{ src: source, width: 2000, height: 1375 }} onClose={() => setOpen(false)} />}
			{modal && <div ref={modalRef} role="dialog" aria-label="Upper layer" />}
		</>;
	}
	const level = () => parseInt(document.querySelector('[aria-label="Zoom level"]')!.textContent!, 10);
	const click = (label: string) => act(async () => {
		document.querySelector(`[aria-label="${label}"]`)!.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
	});
	const escape = () => act(async () => {
		const event = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
		controller.captureKeyDown(event as KeyboardEvent);
		controller.dispatchEscape(event as KeyboardEvent);
		assert.equal(event.defaultPrevented, true);
	});
	try {
		await act(async () => root.render(<InteractionLayersProvider><Harness /></InteractionLayersProvider>));
		const initial = level();
		assert.ok(initial > 0 && initial < 100);
		await click("Zoom in");
		const zoomed = level();
		assert.ok(zoomed > initial);
		await click("Zoom out");
		assert.equal(level(), initial);
		await click("Zoom in");
		await click("Fit image to view");
		assert.equal(level(), initial);
		await act(async () => showModal());
		await escape();
		assert.equal(document.querySelector('[aria-label="Upper layer"]'), null);
		assert.ok(document.querySelector('[aria-label="Image focus"]'));
		await escape();
		assert.equal(document.querySelector('[aria-label="Image focus"]'), null);
	} finally {
		await act(async () => root.unmount());
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
});

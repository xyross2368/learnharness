/** Run with `node scripts/smoke-multimodal-e2e.mjs` against the installed local
 * Chrome and Electron binaries. All app data and inference are synthetic.
 * Pass --standalone <directory> to exercise a built server payload.
 * `--native-clipboard` also exercises trusted keystrokes and restores the
 * supported clipboard snapshot. The default run leaves the clipboard alone.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { crc32 } from "node:zlib";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import puppeteer from "puppeteer-core";
import { boundedSmokeOperation, stopOwnedSmokeServer } from "./lib/owned-smoke-lifetime.mjs";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const exec = promisify(execFile);
const standaloneIndex = process.argv.indexOf("--standalone");
const standaloneDirectory = standaloneIndex === -1 ? undefined : process.argv[standaloneIndex + 1];
if (standaloneIndex !== -1 && (!standaloneDirectory || standaloneDirectory.startsWith("--"))) {
	throw new Error("--standalone requires a server directory");
}
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "learnharness-multimodal-"));
const dataDir = path.join(scratch, "data");
const authFile = path.join(scratch, "auth.json");
const fontsFile = path.join(scratch, "fonts.cjs");
const model = "multimodal-smoke";
const modelSlot = { model: { provider: "custom", id: model }, thinkingLevel: "off" };
const composer = '[data-testid="composer"]';
const composerSurface = '[data-testid="session-composer"]';
const editor = `${composer} [data-file-path-input]`;
const pending = '[data-testid="pending-images"]';
const overlay = '[aria-label="Image focus"]';
const pngName = "synthetic-page.png";
const sendButton = `${composer} button[aria-label="Send"]:not([disabled])`;
const sentImages = '[data-testid="user-message"] [data-testid="submitted-images"]';
const attachmentMenu = '[data-testid="attachment-popup"][role="menu"]';
const attachmentChoices = ["Add photos & files", "Add folder", "Request interactive simulation", "Request diagram / visual"];
const checks = [];
const owned = [];
const browsers = [];
const pausedPosts = new WeakMap();
const nativeClipboard = process.argv.includes("--native-clipboard");
const chatGptImportOnly = process.argv.includes("--chatgpt-import-only");
const answerClipboardOnly = process.argv.includes("--answer-clipboard-only");
const pastedTextOnly = process.argv.includes("--pasted-text-only");
const conversationalTeachingOnly = process.argv.includes("--conversational-teaching-only");
const learnerMemoryOnly = process.argv.includes("--learner-memory-only");
const studySheetOnly = process.argv.includes("--study-sheet-only");
const artifactWorkspaceOnly = process.argv.includes("--artifact-workspace-only");
const artifactWorkspaceDesktop = process.argv.includes("--artifact-workspace-electron");
const practiceStudyOnly = process.argv.includes("--practice-study-only");
const studyNavigationOnly = process.argv.includes("--study-navigation-only");
let origin;
let page;

const env = Object.fromEntries(["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "PROGRAMFILES", "PROGRAMFILES(X86)"]
	.filter(key => process.env[key]).map(key => [key, process.env[key]]));
Object.assign(env, {
	TMPDIR: scratch, TMP: scratch, TEMP: scratch, APPDATA: scratch, LOCALAPPDATA: scratch,
	LH_DATA_DIR: dataDir, LH_AUTH_FILE: authFile, LH_IGNORE_ENV_KEYS: "1",
	NEXT_TELEMETRY_DISABLED: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fontsFile,
});

async function waitUntil(task, message, timeout = 30_000) {
	const deadline = Date.now() + timeout;
	for (;;) {
		const result = await task();
		if (result) return result;
		if (Date.now() >= deadline) throw new Error(message);
		await delay(100);
	}
}

async function listen(server) {
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	return server.address().port;
}

function launch(executable, args, extraEnv = {}, ipc = false) {
	const child = spawn(executable, args, {
		cwd: root, env: { ...env, ...extraEnv }, stdio: ["ignore", "pipe", "pipe", ...(ipc ? ["ipc"] : [])],
		detached: process.platform !== "win32", windowsHide: true,
	});
	let log = "";
	let failure;
	const capture = chunk => { log = (log + chunk).slice(-16_000); };
	child.stdout.on("data", capture);
	child.stderr.on("data", capture);
	child.on("error", error => { failure = error; });
	const record = { child, log: () => log, failure: () => failure };
	owned.push(record);
	return record;
}

async function stop({ child }) {
	if (!child.pid) return;
	if (process.platform !== "win32") { await stopOwnedSmokeServer(child); return; }
	if (child.exitCode !== null || child.signalCode !== null) return;
	try {
		await exec("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 });
	} catch (error) {
		// A descendant can exit while taskkill is walking the tree. Wait for
		// our owned launcher to settle before treating that return as a leak.
		if (child.exitCode === null && child.signalCode === null) {
			await boundedSmokeOperation(() => once(child, "exit"), 2500, undefined);
		}
		if (child.exitCode === null && child.signalCode === null) throw error;
	}
}

function makePng(width, height) {
	const canvas = createCanvas(width, height);
	const context = canvas.getContext("2d");
	context.fillStyle = "#ffcf24";
	context.fillRect(0, 0, width, height);
	context.fillStyle = "#214ccc";
	context.fillRect(width / 5, height / 5, width * 3 / 5, height * 3 / 5);
	return canvas.toBuffer("image/png");
}

const png = makePng(320, 240);

function paddedPng() {
	// A valid PNG ancillary chunk tests the real Next transport limit without
	// requiring a huge decoded bitmap or nondeterministic photo compression.
	const image = makePng(2400, 1200);
	const text = Buffer.alloc(21 * 1024 * 1024, "a");
	Buffer.from("Fixture\0").copy(text);
	const type = Buffer.from("tEXt");
	const length = Buffer.alloc(4);
	length.writeUInt32BE(text.length);
	const checksum = Buffer.alloc(4);
	checksum.writeUInt32BE(crc32(text, crc32(type)));
	const iend = image.length - 12;
	return Buffer.concat([image.subarray(0, iend), length, type, text, checksum, image.subarray(iend)]);
}

function imageBlock(bytes) {
	return { type: "image", mimeType: "image/png", data: bytes.toString("base64") };
}

function userImages(message) {
	return message?.role === "user" && Array.isArray(message.content)
		? message.content.filter(block => block.type === "image") : [];
}

const providerRequests = [];
let pauseNextReply;
const provider = http.createServer(async (request, response) => {
	try {
		assert.equal(request.url, "/v1/chat/completions");
		assert.equal(request.method, "POST");
		let body = "";
		for await (const data of request) body += data;
		const input = JSON.parse(body);
		providerRequests.push(input);
		const pause = pauseNextReply;
		pauseNextReply = undefined;
		const chunk = (delta, finish_reason) => `data: ${JSON.stringify({
			id: "chatcmpl-local-smoke", object: "chat.completion.chunk", created: 1, model,
			choices: [{ index: 0, delta, finish_reason }],
		})}\n\n`;
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		if (JSON.stringify(input.messages[0]).includes("Review evidence from one LearnHarness study session")) {
			const result = {
				goals: [], stylePreferences: [], strengths: [],
				recurringMistakes: [{ topic: "Optics", pattern: "Confuses object and image distance.", hint: "Label both distances on the ray diagram." }],
			};
			response.end(chunk({ role: "assistant", content: JSON.stringify(result) }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
			return;
		}
		response.write(chunk({ role: "assistant", content: "Local multimodal fixture" }, null));
		if (pause) await pause;
		response.end(chunk({ content: " completed." }, null) + chunk({}, "stop") + "data: [DONE]\n\n");
	} catch (error) {
		response.writeHead(500).end(String(error));
	}
});

async function startApp() {
	const baseUrl = `http://127.0.0.1:${await listen(provider)}/v1`;
	const binding = "a".repeat(32);
	await fs.mkdir(dataDir, { recursive: true });
	await fs.writeFile(authFile, JSON.stringify({
		__learnharness_custom_provider_binding: JSON.stringify({ version: 1, id: binding, baseUrl, authMode: "keyless" }),
	}));
	await fs.writeFile(path.join(dataDir, "settings.json"), JSON.stringify({
		version: 1, general: { autoUpdate: false }, graph: { enabled: false },
		models: { strong: modelSlot, cheap: modelSlot, vision: modelSlot },
		customProvider: { baseUrl, authMode: "keyless", credentialBindingId: binding,
			models: [{ id: model, image: true, context: 65536, maxTokens: 1024 }] },
	}));
	const { getFontAxes } = require("next/dist/compiled/@next/font/dist/google/get-font-axes.js");
	const { getGoogleFontsUrl } = require("next/dist/compiled/@next/font/dist/google/get-google-fonts-url.js");
	const fonts = Object.fromEntries(["JetBrains Mono", "Source Sans 3"].map(family => [
		getGoogleFontsUrl(family, getFontAxes(family, ["variable"], ["normal"]), "swap"),
		`@font-face { font-family: '${family}'; src: local('Arial'); font-weight: 100 900; }`,
	]));
	await fs.writeFile(fontsFile, `module.exports = ${JSON.stringify(fonts)};\n`);
	const reservation = http.createServer();
	const port = await listen(reservation);
	await new Promise(resolve => reservation.close(resolve));
	origin = `http://127.0.0.1:${port}`;
	const server = standaloneDirectory
		? launch(process.execPath, [path.resolve(standaloneDirectory, "server.js")], { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port) })
		: launch(process.execPath, [require.resolve("next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", String(port)], { NODE_ENV: "development" });
	await waitUntil(async () => {
		if (server.failure() || server.child.exitCode !== null) throw new Error(`Next stopped: ${server.failure() ?? server.log()}`);
		const response = await fetch(`${origin}/api/models`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
		return response?.ok;
	}, "Next never served its real model route", 120_000);
}

async function localRequests(target) {
	target.setDefaultTimeout(20_000);
	await target.setRequestInterception(true);
	target.on("request", async request => {
		const url = new URL(request.url());
		const allowed = url.origin === origin || ["data:", "blob:", "about:"].includes(url.protocol);
		const pause = pausedPosts.get(target);
		if (pause && request.method() === "POST" && url.origin === origin && url.pathname === pause.route) {
			pausedPosts.delete(target);
			pause.arrived.resolve();
			await pause.release.promise;
		}
		await (allowed ? request.continue() : request.abort()).catch(() => {});
	});
}

async function chromePage() {
	const chrome = await puppeteer.launch({
		...(process.env.LH_TEST_CHROME ? { executablePath: process.env.LH_TEST_CHROME } : { channel: "chrome" }),
		headless: true, userDataDir: path.join(scratch, "chrome"),
		defaultViewport: { width: 1100, height: 820 },
		args: ["--disable-background-networking", "--disable-sync", "--no-first-run", "--disable-default-apps"],
	});
	browsers.push(chrome);
	const target = await chrome.newPage();
	await localRequests(target);
	return target;
}

async function electronPage(folder, sourcePng) {
	const profile = path.join(scratch, "electron");
	await fs.mkdir(profile);
	const launcher = path.join(scratch, "electron-fixture.cjs");
	await fs.writeFile(launcher, `
const {app, dialog, session, clipboard, ClipboardItem, nativeImage, BrowserWindow} = require('electron');
const {readFileSync} = require('node:fs');
app.setPath('home', ${JSON.stringify(scratch)});
app.setPath('userData', ${JSON.stringify(profile)});
app.commandLine.appendSwitch('remote-debugging-port', '0');
app.commandLine.appendSwitch('disable-background-networking');
app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
  const url = new URL(details.url);
  callback({ cancel: url.origin !== ${JSON.stringify(origin)} && url.host !== ${JSON.stringify(new URL(origin).host)} &&
    !['blob:', 'data:', 'about:', 'devtools:'].includes(url.protocol) });
}));
dialog.showOpenDialog = async (_window, options) => {
  if (!options.properties.includes('openDirectory')) throw new Error('Unexpected smoke dialog');
  return { canceled: false, filePaths: [${JSON.stringify(folder)}] };
};
if (${nativeClipboard}) {
  let saved;
  let fixture;
  let fixtureFormats;
  const formatsOf = items => JSON.stringify(items.map(item => [...item.types].sort()));
  const imageOf = async items => {
    const item = items.find(candidate => candidate.types.includes('image/png'));
    if (!item) return null;
    const blob = await item.getType('image/png');
    return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer())).toBitmap();
  };
  async function restoreClipboard() {
    if (!saved) return;
    const current = await clipboard.read();
    if ((!fixtureFormats || formatsOf(current) === fixtureFormats) && (await imageOf(current))?.equals(fixture)) {
      if (saved.length) await clipboard.write(saved);
      else clipboard.clear();
    }
    saved = undefined;
  }
  app.on('before-quit', event => {
    if (!saved) return;
    event.preventDefault();
    void restoreClipboard().catch(() => { saved = undefined; }).finally(() => app.quit());
  });
  process.on('disconnect', () => app.quit());
  process.on('message', async command => {
    try {
      if (command === 'restore') await restoreClipboard();
      else if (command === 'write-png') {
        const original = await clipboard.read();
        const restorable = new Set(['text/plain', 'text/html', 'text/rtf', 'image/png',
          'electron application/osclipboard;format="Chromium internal source URL"',
          'electron application/osclipboard;format="Chromium internal source RFH token"']);
        if (original.some(item => item.types.some(type => !restorable.has(type)))) throw new Error('Clipboard includes formats this opt-in test cannot restore safely');
        const png = readFileSync(${JSON.stringify(sourcePng)});
        fixture = nativeImage.createFromBuffer(png).toBitmap();
        fixtureFormats = undefined;
        saved = await Promise.all(original.map(async item => new ClipboardItem(Object.fromEntries(
          await Promise.all(item.types.map(async type => [type, await item.getType(type)]))
        ))));
        await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
        fixtureFormats = formatsOf(await clipboard.read());
        BrowserWindow.getAllWindows()[0]?.focus();
      }
      process.send({ ok: true });
    } catch (error) { process.send({ error: error.message }); }
  });
}
require(${JSON.stringify(path.join(root, "electron", "main.cjs"))});
`);
	await fs.writeFile(sourcePng, png);
	const desktop = launch(require("electron"), [launcher], { LH_DEV_URL: origin }, nativeClipboard);
	const endpoint = await waitUntil(() => {
		if (desktop.failure() || desktop.child.exitCode !== null) throw new Error(`Electron stopped: ${desktop.failure() ?? desktop.log()}`);
		return desktop.log().match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1];
	}, "Electron did not publish its local debugging endpoint", 45_000);
	const browser = await puppeteer.connect({ browserWSEndpoint: endpoint, defaultViewport: null });
	browsers.push(browser);
	const target = await browser.waitForTarget(candidate => candidate.type() === "page" && candidate.url().startsWith(origin), { timeout: 45_000 });
	const desktopPage = await target.page();
	await localRequests(desktopPage);
	return { desktopPage, child: desktop.child };
}

async function jsonRequest(route, body, method = body === undefined ? "GET" : "POST") {
	const response = await fetch(origin + route, {
		method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
		signal: AbortSignal.timeout(45_000),
	});
	const value = await response.json();
	assert.equal(response.status, 200, `${method} ${route}: ${JSON.stringify(value).slice(0, 250)}`);
	return value;
}

async function openSession(target, kind = "teach") {
	const { id } = await jsonRequest("/api/chats", { title: `Multimodal smoke ${kind}`, kind });
	await target.goto(`${origin}/chat/${id}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
	await readyEditor(target);
	return id;
}

async function readyEditor(target) {
	await target.waitForSelector(editor, { visible: true });
	await target.waitForSelector('[data-testid="attach-files"][aria-disabled="false"]');
	await waitForPasteHandler(target, editor);
}

async function waitForPasteHandler(target, field) {
	// The SSR editor is visible before the native handler is installed.
	await target.waitForFunction(selector => {
		const input = document.querySelector(selector);
		const emptyPaste = new ClipboardEvent("paste", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
		return input ? !input.dispatchEvent(emptyPaste) : false;
	}, {}, field);
}

function recordRoute(id) { return `/api/chats/${id}`; }

async function settled(id, condition) {
	return waitUntil(async () => {
		const record = await jsonRequest(recordRoute(id));
		return !record.turnInFlight && condition(record.messages) ? record : null;
	}, `Session ${id} did not settle with the expected image blocks`, 60_000);
}

function posted(target, route) {
	return target.waitForResponse(response => response.url() === origin + route && response.request().method() === "POST", { timeout: 40_000 });
}

async function pressSend(target, route, expected = 200) {
	const [response] = await Promise.all([posted(target, route), target.locator(sendButton).click()]);
	if (response.status() !== expected) assert.equal(response.status(), expected, `${route}: ${(await response.text()).slice(0, 350)}`);
}

async function observeDraftUrls(target) {
	await target.evaluate(() => {
		const created = URL.createObjectURL.bind(URL);
		const revoked = URL.revokeObjectURL.bind(URL);
		window.draftUrls = { created: [], revoked: [] };
		URL.createObjectURL = blob => {
			const url = created(blob);
			if (blob instanceof File) window.draftUrls.created.push(url);
			return url;
		};
		URL.revokeObjectURL = url => {
			if (window.draftUrls.created.includes(url)) window.draftUrls.revoked.push(url);
			revoked(url);
		};
	});
}

async function allDraftUrlsRevoked(target) {
	await target.waitForFunction(() => window.draftUrls.created.length > 0 &&
		window.draftUrls.created.every(url => window.draftUrls.revoked.includes(url)));
}

async function paste(target, { count = 1, source = "both", scope = editor, bytes = png, name = "", oversized = false, text } = {}) {
	return target.$eval(scope, (element, input) => {
		element.focus();
		const transfer = new DataTransfer();
		const data = Uint8Array.from(atob(input.base64), character => character.charCodeAt(0));
		for (let index = 0; index < input.count; index++) {
			const parts = input.oversized ? [data, new Uint8Array(25 * 1024 * 1024)] : [data];
			const file = new File(parts, input.name, { type: "image/png" });
			transfer.items.add(file);
		}
		if (input.text) transfer.setData("text/plain", input.text);
		if (input.source === "files") Object.defineProperty(transfer, "items", { value: [] });
		if (input.source === "items") Object.defineProperty(transfer, "files", { value: [] });
		const event = new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true });
		element.dispatchEvent(event);
		return event.defaultPrevented;
	}, { count, source, base64: bytes.toString("base64"), name, oversized, text });
}

async function pasteText(target, text, field = editor) {
	await target.$eval(field, (element, value) => {
		element.focus();
		const clipboardData = new DataTransfer();
		clipboardData.setData("text/plain", value);
		element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
	}, text);
}

async function checkPastedText(target) {
	const text = Array.from({ length: 20 }, (_, index) => `  Part ${index + 1} · θ = ${index}° & <note>  `).join("\r\n");
	const pendingText = '[data-testid="pending-text-attachments"]';
	const submittedText = '[data-testid="submitted-text-attachments"]';
	const dialog = '[role="dialog"][aria-label="Preview pasted-text.txt"]';
	const filename = "pasted-text.txt";
	const fileSelector = `[aria-label="Preview ${filename}"]`;
	const id = await openSession(target);
	await pasteText(target, "Use these notes.");
	await pasteText(target, text);
	await target.waitForSelector(`${pendingText} ${fileSelector}`, { visible: true });
	assert.equal(await target.$eval(editor, element => element.textContent), "Use these notes.");
	await target.locator(`${pendingText} [aria-label="Remove ${filename}"]`).click();
	await target.waitForSelector(pendingText, { hidden: true });
	await paste(target, { name: "corrupt.png", bytes: Buffer.from("invalid image"), text });
	await thumbnails(target, 1);
	await target.waitForSelector(`${pendingText} ${fileSelector}`, { visible: true });
	assert.equal(await target.$eval(pendingText, (element, imageSelector) => !!element.parentElement.querySelector(imageSelector), pending), true);
	await target.locator(`${pendingText} ${fileSelector}`).click();
	await target.waitForSelector(dialog, { visible: true });
	assert.equal(await target.$eval(`${dialog} [data-testid="pasted-text-preview"]`, element => element.textContent), text);
	const downloadDir = path.join(scratch, "text-download");
	await fs.mkdir(downloadDir);
	await target.browser().defaultBrowserContext().setDownloadBehavior({ policy: "allow", downloadPath: downloadDir });
	await target.locator(`${dialog} button::-p-text(Download)`).click();
	const downloaded = await waitUntil(() => fs.readFile(path.join(downloadDir, filename), "utf8").catch(() => null), "The text file did not download");
	assert.equal(downloaded, text);
	await target.keyboard.press("Escape");
	await target.waitForSelector(dialog, { hidden: true });
	await pressSend(target, "/api/chat", 400);
	await target.waitForSelector(`${pendingText} ${fileSelector}`, { visible: true });
	await removeThumbnails(target);
	await paste(target, { name: pngName });
	const draftContains = (chatId, contains) => target.waitForFunction((key, expected) => new Promise(resolve => {
		const request = indexedDB.open("lh-attachment-drafts", 1);
		request.onerror = () => resolve(false);
		request.onsuccess = () => {
			const db = request.result;
			try {
				const lookup = db.transaction("drafts").objectStore("drafts").get(key);
				lookup.onerror = () => resolve(false);
				lookup.onsuccess = () => {
					const draft = lookup.result;
					resolve(expected ? !!draft?.files.length && !!draft?.pastedText.length : !draft);
				};
			} catch { resolve(false); }
			finally { db.close(); }
		};
	}), {}, `chat:${chatId}`, contains);
	await draftContains(id, true);
	await target.reload({ waitUntil: "domcontentloaded" });
	await readyEditor(target);
	await target.waitForSelector(`${pendingText} ${fileSelector}`, { visible: true });
	await target.waitForSelector(`${pending} [aria-label="Remove ${pngName}"]`, { visible: true });
	await pasteText(target, "Use these notes.");
	await pressSend(target, "/api/chat");
	const hasText = messages => messages.some(message => message.role === "user" && Array.isArray(message.content)
		&& message.content.some(block => block.lhPastedText && block.text === text));
	const record = await settled(id, hasText);
	assert.ok(record.messages.some(message => userImages(message).length === 1));
	await target.waitForSelector(pendingText, { hidden: true });
	await draftContains(id, false);
	await target.waitForSelector(`${submittedText} ${fileSelector}`, { visible: true });
	assert.ok(providerRequests.some(request => request.messages.some(message => message.role === "user"
		&& (typeof message.content === "string" ? message.content.includes(text)
			: message.content.some(part => part.type === "text" && part.text.includes(text))))));
	await target.reload({ waitUntil: "domcontentloaded" });
	await readyEditor(target);
	await target.locator(`${submittedText} ${fileSelector}`).click();
	await target.waitForSelector(dialog, { visible: true });
	assert.equal(await target.$eval(`${dialog} [data-testid="pasted-text-preview"]`, element => element.textContent), text);
	await target.keyboard.press("Escape");
	checks.push("Long text and images from the same paste share the strip, survive refusal and reload, clear after send, and reach the local provider. Text previews and downloads match exactly.");

	for (const { route, field, button } of [
		{ route: "/", field: '[data-attachment-composer] [data-file-path-input]', button: 'button[aria-label="Start session"]' },
		{ route: "/chat/new?mode=practice", field: editor, button: sendButton },
	]) {
		await target.goto(origin + route, { waitUntil: "networkidle2" });
		await waitForPasteHandler(target, field);
		await pasteText(target, text, field);
		await target.waitForSelector(`${pendingText} ${fileSelector}`, { visible: true });
		const [creation, opening] = await Promise.all([
			posted(target, "/api/chats"), posted(target, "/api/chat"), target.locator(button).click(),
		]);
		assert.equal(creation.status(), 200);
		assert.equal(opening.status(), 200);
		const { id: openingId } = await creation.json();
		const { input } = JSON.parse(await opening.request().fetchPostData());
		assert.equal(input.text, "");
		assert.deepEqual(input.pastedText, [text]);
		await settled(openingId, hasText);
		await target.waitForSelector(`${submittedText} ${fileSelector}`, { visible: true });
	}
	checks.push("Home and New Practice can start with only the pasted .txt attachment");
}

async function thumbnails(target, count) {
	await target.waitForFunction((selector, expected) => document.querySelectorAll(`${selector} li`).length === expected, {}, pending, count);
}

async function removeThumbnails(target) {
	while (await target.$(`${pending} button[aria-label^="Remove "]`)) {
		await target.locator(`${pending} button[aria-label^="Remove "]`).click();
	}
}

async function checkPaste(target) {
	await observeDraftUrls(target);
	for (const source of ["items", "files", "both"]) {
		assert.equal(await paste(target, { source }), true, source);
		await thumbnails(target, 1);
		await target.waitForFunction(selector => document.querySelector(`${selector} img`)?.naturalWidth > 0, {}, pending);
		assert.equal(await target.$eval(`${pending} li`, card => card.getBoundingClientRect().height), 64);
		await removeThumbnails(target);
		await thumbnails(target, 0);
		checks.push(`Nameless PNG recovered from clipboard ${source}`);
	}
	assert.equal(await paste(target, { source: "files", scope: composerSurface }), true, "scoped wrapper fallback");
	await thumbnails(target, 1);
	await removeThumbnails(target);
	await paste(target, { count: 11 });
	await thumbnails(target, 10);
	await target.waitForFunction(() => document.body.innerText.includes("You can attach up to 10 images per message."));
	await removeThumbnails(target);
	await paste(target, { oversized: true });
	await thumbnails(target, 0);
	await target.waitForFunction(() => document.body.innerText.includes("Each image must be 25 MiB or smaller."));
	await allDraftUrlsRevoked(target);
	checks.push("Composer focus fallback, 10-image limit, and 25 MiB notice");
}

async function checkOpeningClipboard(target, runtime) {
	const homeField = '[data-attachment-composer] [data-file-path-input]';
	for (const { route, field, start, kind } of [
		{ route: "/", field: homeField, start: 'button[aria-label="Start session"]', kind: "teach" },
		{ route: "/chat/new?mode=practice", field: editor, start: sendButton, kind: "practice" },
	]) {
		await target.goto(origin + route, { waitUntil: "networkidle2" });
		await waitForPasteHandler(target, field);
		await observeDraftUrls(target);
		assert.equal(await paste(target, { scope: field, source: "items" }), true);
		await thumbnails(target, 1);
		await target.waitForFunction(selector => document.querySelector(`${selector} img`)?.naturalWidth > 0, {}, pending);
		await target.locator(`${pending} [aria-label="Preview pasted image 1"]`).click();
		await target.waitForSelector(overlay);
		await target.keyboard.press("Escape");
		await target.waitForSelector(overlay, { hidden: true });
		if (kind === "practice") {
			await paste(target, { scope: composerSurface, source: "files", name: "corrupt.png", bytes: Buffer.from("not PNG bytes") });
			await thumbnails(target, 2);
		}
		const [creation, opening] = await Promise.all([
			posted(target, "/api/chats"), posted(target, "/api/chat"), target.locator(start).click(),
		]);
		assert.equal(creation.status(), 200);
		const { id, title } = await creation.json();
		assert.equal(title, "Untitled session");
		const body = await opening.request().fetchPostData();
		assert.ok(body);
		const submitted = JSON.parse(body);
		assert.equal(submitted.chatId, id);
		assert.equal(submitted.input.text, "");
		assert.equal(submitted.input.images.length, kind === "practice" ? 2 : 1);
		assert.equal(opening.status(), kind === "practice" ? 400 : 200);
		if (kind === "practice") {
			await thumbnails(target, 2);
			await target.locator(`${pending} [aria-label="Remove corrupt.png"]`).click();
			await thumbnails(target, 1);
			await pressSend(target, "/api/chat");
		}
		const record = await settled(id, messages => messages.some(message => userImages(message).length === 1));
		assert.equal(record.kind ?? "teach", kind);
		await thumbnails(target, 0);
		await allDraftUrlsRevoked(target);
	}
	checks.push(`${runtime}: image-only openings from Home and New Session, previews, and retry with preserved images`);
}

async function checkPasteShortcutOwnership(target) {
	const result = await target.$eval(composerSurface, element => {
		const key = "lh:keymap";
		const previous = localStorage.getItem(key);
		let finds = 0;
		const countFind = () => finds++;
		window.addEventListener("lh:kbd-find", countFind);
		try {
			localStorage.setItem(key, JSON.stringify({ find: "mod+v" }));
			element.focus();
			const event = new KeyboardEvent("keydown", { key: "v", code: "KeyV", ctrlKey: true, bubbles: true, cancelable: true });
			element.dispatchEvent(event);
			return { finds, prevented: event.defaultPrevented };
		} finally {
			window.removeEventListener("lh:kbd-find", countFind);
			if (previous === null) localStorage.removeItem(key);
			else localStorage.setItem(key, previous);
		}
	});
	assert.deepEqual(result, { finds: 0, prevented: false });
	checks.push("Composer leaves the native paste chord available when an app shortcut is bound to Ctrl+V");
}

function largeBatch() {
	const padded = paddedPng();
	assert.ok(padded.length < 25 * 1024 * 1024);
	const images = [imageBlock(padded), ...Array.from({ length: 9 }, () => imageBlock(png))];
	assert.ok(images.reduce((size, image) => size + image.data.length, 0) > 26 * 1024 * 1024);
	return images;
}

async function checkNormalized(images) {
	assert.equal(images.length, 10);
	assert.ok(images.every(image => image.data.length <= 2 * 1024 * 1024));
	const first = await loadImage(Buffer.from(images[0].data, "base64"));
	assert.deepEqual([first.width, first.height], [2000, 1000]);
}

async function checkSubmission(target, id, batch) {
	await paste(target, { name: pngName });
	await paste(target, { name: "corrupt.png", bytes: Buffer.from("not PNG bytes") });
	await thumbnails(target, 2);
	await pressSend(target, "/api/chat", 400);
	await thumbnails(target, 2);
	await target.locator(`${pending} [aria-label="Remove corrupt.png"]`).click();
	await thumbnails(target, 1);

	const finish = Promise.withResolvers();
	pauseNextReply = finish.promise;
	const pause = { route: "/api/chat", arrived: Promise.withResolvers(), release: Promise.withResolvers() };
	pausedPosts.set(target, pause);
	try {
		const sent = pressSend(target, "/api/chat");
		await Promise.race([pause.arrived.promise, sent]);
		await paste(target, { name: "pasted-while-sending.png" });
		await thumbnails(target, 2);
		pause.release.resolve();
		await sent;
		await thumbnails(target, 1);
		assert.ok(await target.$(`${pending} [aria-label="Remove pasted-while-sending.png"]`));
		await target.waitForFunction(selector => document.querySelector(`${selector} img`)?.naturalWidth > 0, {}, pending);
		await target.locator(`${pending} [aria-label^="Preview "]`).click();
		await target.waitForSelector(overlay);
		await target.keyboard.press("Escape");
		await target.waitForSelector(overlay, { hidden: true });
		assert.equal((await jsonRequest(recordRoute(id))).turnInFlight, true, "lightbox Escape kept the live turn");

		await pressSend(target, `${recordRoute(id)}/steer`);
		await thumbnails(target, 0);
		await jsonRequest(`${recordRoute(id)}/steer`, { input: { type: "steer", id: `steer_${randomUUID()}`, text: "", images: batch } });
	} finally {
		pause.release.resolve();
		finish.resolve();
	}
	const record = await settled(id, messages => messages.filter(message => userImages(message).length === 1).length === 2 &&
		messages.some(message => userImages(message).length === 10));
	await checkNormalized(userImages(record.messages.find(message => userImages(message).length === 10)));
	for (const message of record.messages.filter(message => userImages(message).length)) {
		assert.ok(message.content.every(block => block.type !== "text" || !block.text.trim()), "image-only native user record");
	}
	await target.waitForFunction(selector => [...document.querySelectorAll(selector)].some(strip => strip.querySelectorAll("img").length === 10), {}, sentImages);
	await allDraftUrlsRevoked(target);
	assert.equal(providerRequests[0].messages.at(-1).content.filter(part => part.type === "image_url").length, 1);
	checks.push("HTTP 400 preserves drafts, HTTP 200 clears only captured images, and one/ten-image steering is persisted and normalized");
}

async function downloadImage(target, downloadDir, label, expected) {
	await fs.mkdir(downloadDir, { recursive: true });
	await target.browser().defaultBrowserContext().setDownloadBehavior({ policy: "allow", downloadPath: downloadDir });
	await target.locator(`${overlay} [aria-label="Download image"]`).click();
	const filename = await waitUntil(async () => (await fs.readdir(downloadDir)).find(name => /\.(png|jpe?g|webp|gif)$/i.test(name)),
		`${label} downloaded no file with an image extension`, 12_000);
	assert.equal(createHash("sha256").update(await fs.readFile(path.join(downloadDir, filename))).digest("hex"),
		createHash("sha256").update(expected).digest("hex"), `${label} downloaded the selected bytes`);
	return filename;
}

async function checkLayoutAndLightbox(target, batch) {
	const id = await openSession(target);
	await observeDraftUrls(target);
	await paste(target, { count: 3 });
	await thumbnails(target, 3);
	await target.waitForFunction(selector => [...document.querySelectorAll(`${selector} img`)].every(image => image.naturalWidth > 0), {}, pending);
	await target.locator(`${pending} [aria-label="Preview pasted image 1"]`).click();
	await target.waitForSelector(overlay);
	assert.equal(await downloadImage(target, path.join(scratch, "chrome-draft-download"), "Chrome draft", png), "pasted-image-1.png");
	await target.keyboard.press("Escape");
	await target.waitForSelector(overlay, { hidden: true });
	await pressSend(target, "/api/chat");
	await settled(id, messages => messages.some(message => userImages(message).length === 3));
	const measuredLayout = await target.waitForFunction(selector => {
		const strip = document.querySelector(selector);
		if (!strip?.isConnected || strip.children.length !== 3 || !strip.querySelector("img")?.naturalWidth) return false;
		const css = getComputedStyle(strip);
		if (!css.display) return false;
		return {
			display: css.display, overflow: css.overflowX,
			cards: [...strip.children].map(card => ({ height: card.getBoundingClientRect().height, y: card.getBoundingClientRect().y,
				fit: getComputedStyle(card.querySelector("img")).objectFit })),
		};
	}, {}, sentImages);
	const layout = await measuredLayout.jsonValue();
	await measuredLayout.dispose();
	assert.equal(layout.display, "flex");
	assert.equal(layout.overflow, "auto");
	assert.equal(layout.cards.length, 3);
	assert.ok(layout.cards.every(card => card.height === 104 && card.y === layout.cards[0].y && card.fit === "contain"));
	await target.locator(`${sentImages} [aria-label="Open submitted image 2 fullscreen"]`).click();
	await target.waitForFunction(selector => document.querySelector(`${selector} img`)?.parentElement.style.opacity === "1", {}, overlay);
	const level = () => target.$eval(`${overlay} [aria-label="Zoom level"]`, value => parseInt(value.textContent, 10));
	const fit = await level();
	await target.locator(`${overlay} [aria-label="Zoom in"]`).click();
	assert.ok(await level() > fit);
	await target.locator(`${overlay} [aria-label="Zoom out"]`).click();
	assert.equal(await level(), fit);
	await target.locator(`${overlay} [aria-label="Zoom in"]`).click();
	await target.locator(`${overlay} [aria-label="Fit image to view"]`).click();
	assert.equal(await level(), fit);
	assert.equal(await downloadImage(target, path.join(scratch, "chrome-sent-download"), "Chrome sent", png), "submitted-image-2.png");
	await target.keyboard.press("Escape");
	await target.waitForSelector(overlay, { hidden: true });

	await jsonRequest("/api/chat", { chatId: id, input: { type: "text", text: "", images: batch } });
	const record = await settled(id, messages => messages.some(message => userImages(message).length === 10));
	await checkNormalized(userImages(record.messages.find(message => userImages(message).length === 10)));
	await target.reload({ waitUntil: "domcontentloaded" });
	await readyEditor(target);
	await target.waitForFunction(selector => [...document.querySelectorAll(selector)].some(strip => {
		if (strip.children.length !== 10 || strip.scrollWidth <= strip.clientWidth) return false;
		strip.scrollLeft = 100;
		return strip.scrollLeft > 0;
	}), {}, sentImages);
	await observeDraftUrls(target);
	await paste(target, { name: "discard-when-navigating.png" });
	await thumbnails(target, 1);
	if (!await target.$('aside[aria-hidden="false"] [data-testid="new-session"]')) {
		await target.locator('button[aria-label="Open sidebar"][aria-hidden="false"]').click();
	}
	const teaching = 'aside[aria-hidden="false"] [data-testid="new-session"]';
	await target.waitForFunction(selector => {
		const button = document.querySelector(selector);
		if (!button) return false;
		const bounds = button.getBoundingClientRect();
		return button.contains(document.elementFromPoint((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2));
	}, {}, teaching);
	await target.locator(teaching).click();
	await target.waitForFunction(() => location.pathname === "/chat/new");
	await allDraftUrlsRevoked(target);
	checks.push("Real 3- and 10-image sends, 104px scroll row, zoom, actual Chrome draft/sent downloads, and SPA unmount revocation");
}

async function menu(target) {
	await target.locator('[data-testid="attach-files"]').click();
	await target.waitForSelector(attachmentMenu, { visible: true });
	assert.deepEqual(await target.$$eval(`${attachmentMenu} [role="menuitem"]`, choices => choices.map(choice => choice.textContent)), attachmentChoices);
}

function choose(target, text) {
	return target.locator(`${attachmentMenu} ::-p-text(${JSON.stringify(text)})`).click();
}

async function shortcut(target, key) {
	const modifier = process.platform === "darwin" ? "Meta" : "Control";
	await target.keyboard.down(modifier);
	try { await target.keyboard.press(key); }
	finally { await target.keyboard.up(modifier); }
}

async function clearDraft(target) {
	await target.focus(editor);
	await shortcut(target, "KeyA");
	await target.keyboard.press("Backspace");
	await target.waitForFunction(selector => document.querySelector(selector)?.dataset.empty === "true", {}, editor);
}

async function checkPrefixes(target) {
	await clearDraft(target);
	await target.keyboard.type("Compare the graphs.");
	await target.keyboard.press("Home");
	for (const [choice, prefix] of [
		[attachmentChoices[2], "Please use the demo tool to build an interactive simulation."],
		[attachmentChoices[3], "Please use the visual tool to create a diagram or visual."],
	]) {
		await menu(target);
		await choose(target, choice);
		assert.deepEqual(await target.$eval(editor, element => {
			const selection = window.getSelection();
			const before = document.createRange();
			before.setStart(element, 0);
			before.setEnd(selection.focusNode, selection.focusOffset);
			return { text: element.textContent, focused: document.activeElement === element,
				atEnd: selection.isCollapsed && before.toString().length === element.textContent.length };
		}), { text: `${prefix}\n\nCompare the graphs.`, focused: true, atEnd: true });
		await shortcut(target, "KeyZ");
		assert.equal(await target.$eval(editor, element => element.textContent), "Compare the graphs.");
	}
	await clearDraft(target);
}

async function browserPickerNotices(target) {
	for (const choice of attachmentChoices.slice(0, 2)) {
		await menu(target);
		await choose(target, choice);
		await target.waitForFunction(() => document.querySelector('[data-testid="attachment-popup"][role="status"]')?.textContent.includes("only be attached in the desktop app"));
	}
}

async function desktopPickers(target, files, folder) {
	const chipPaths = () => target.$$eval(`${editor} [role="img"]`, chips => chips.map(chip => chip.title));
	await clearDraft(target);
	await menu(target);
	const [chooser] = await Promise.all([target.waitForFileChooser(), choose(target, attachmentChoices[0])]);
	await chooser.accept(files);
	await target.waitForFunction(selector => document.querySelectorAll(`${selector} [role="img"]`).length === 2, {}, editor);
	assert.deepEqual(await chipPaths(), files);
	assert.equal(await target.$(pending), null);
	await menu(target);
	await choose(target, attachmentChoices[1]);
	await target.waitForFunction(selector => document.querySelectorAll(`${selector} [role="img"]`).length === 3, {}, editor);
	assert.deepEqual(await chipPaths(), [...files, path.normalize(folder + path.sep)]);

	await clearDraft(target);
	await target.evaluate(() => {
		const input = document.createElement("input");
		input.id = "multimodal-drop-fixture";
		input.type = "file";
		input.multiple = true;
		input.hidden = true;
		document.body.append(input);
	});
	await (await target.$("#multimodal-drop-fixture")).uploadFile(...files);
	const drop = await target.$eval(editor, element => {
		const input = document.querySelector("#multimodal-drop-fixture");
		const dataTransfer = new DataTransfer();
		for (const file of input.files) dataTransfer.items.add(file);
		const resolved = [...dataTransfer.files].map(file => window.lh.getPathForFile(file));
		const event = new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true });
		element.dispatchEvent(event);
		input.remove();
		return { resolved, prevented: event.defaultPrevented };
	});
	assert.deepEqual(drop, { resolved: files, prevented: true });
	assert.deepEqual(await chipPaths(), files);
	assert.equal(await target.$(pending), null);
	await clearDraft(target);
}

function toolNames(body) { return body.tools.map(tool => tool.function.name).sort(); }

async function toolsFor(id) {
	const previous = providerRequests.length;
	await jsonRequest("/api/chat", { chatId: id, input: { type: "text", text: "Compare the graphs." } });
	const request = await waitUntil(() => providerRequests[previous], "No local provider request received");
	await settled(id, messages => messages.some(message => message.role === "assistant"));
	return toolNames(request);
}

async function checkPracticeAndProbe(target) {
	const practice = await openSession(target, "practice");
	await checkPrefixes(target);
	await browserPickerNotices(target);
	const enabled = await toolsFor(practice);
	assert.ok(enabled.includes("demo") && enabled.includes("visual"));
	await target.locator('[data-testid="settings-entry"]').click();
	await target.locator('[data-testid="settings-nav-agent"]').click();
	assert.equal(await paste(target, { source: "files", scope: composerSurface }), false, "settings owns the foreground");
	await thumbnails(target, 0);
	for (const id of ["demo", "visual"]) {
		await target.locator(`[data-testid="toggle-tool-${id}"][aria-checked="true"]`).click();
		await waitUntil(async () => (await jsonRequest("/api/settings")).settings?.agent?.tools?.[id] === false, `Could not disable ${id} through Settings`);
	}
	await target.keyboard.press("Escape");
	await target.waitForSelector('[data-testid="settings-dialog"]', { hidden: true });
	const disabled = await toolsFor(practice);
	assert.deepEqual(disabled, enabled.filter(tool => tool !== "demo" && tool !== "visual"));
	const probe = toolNames(providerRequests[0]);
	assert.ok(probe.includes("probe_done") && !probe.includes("demo") && !probe.includes("visual"));
	assert.deepEqual(await toolsFor(await openSession(target)), probe);
	checks.push("Chrome and real Practice registry, independent Settings switches, scoped paste under Settings, and stable Teaching probe tools");
}

async function checkElectron() {
	const folder = path.join(scratch, "folder-reference");
	const photo = path.join(scratch, pngName);
	const pdf = path.join(scratch, "synthetic notes.pdf");
	await fs.mkdir(folder);
	await fs.writeFile(pdf, "%PDF-1.7\nOffline synthetic file reference\n");
	const { desktopPage: desktop, child } = await electronPage(folder, photo);
	page = desktop;
	const id = await openSession(desktop);
	assert.equal(await desktop.evaluate(() => typeof window.lh?.getPathForFile), "function");
	if (nativeClipboard) await checkNativeClipboard(desktop, child);
	await checkPrefixes(desktop);
	await desktopPickers(desktop, [photo, pdf], folder);
	await paste(desktop, { source: "files", scope: composerSurface });
	await thumbnails(desktop, 1);
	await desktop.waitForFunction(selector => document.querySelector(`${selector} img`)?.naturalWidth > 0, {}, pending);
	await desktop.locator(`${pending} [aria-label="Preview pasted image 1"]`).click();
	await desktop.waitForSelector(overlay);
	assert.equal(await downloadImage(desktop, path.join(scratch, "electron-draft"), "Electron draft", png), "pasted-image-1.png");
	await desktop.keyboard.press("Escape");
	await desktop.waitForSelector(overlay, { hidden: true });
	await pressSend(desktop, "/api/chat");
	await settled(id, messages => messages.some(message => userImages(message).length === 1));
	await desktop.waitForFunction(selector => document.querySelector(`${selector} img`)?.naturalWidth > 0, {}, sentImages);
	assert.equal(await desktop.$eval(sentImages, strip => strip.children.length), 1);
	assert.equal(await desktop.$eval(`${sentImages} figure`, card => card.classList.contains("mx-auto")), true);
	await desktop.locator(`${sentImages} [aria-label="Open submitted image fullscreen"]`).click();
	await desktop.waitForSelector(overlay);
	assert.equal(await downloadImage(desktop, path.join(scratch, "electron-sent"), "Electron sent", png), "submitted-image-1.png");
	await desktop.keyboard.press("Escape");
	await desktop.waitForSelector(overlay, { hidden: true });
	await openSession(desktop, "practice");
	await checkPrefixes(desktop);
	await desktopPickers(desktop, [photo, pdf], folder);
	await checkOpeningClipboard(desktop, "Electron");
	checks.push("Electron main/preload: Teaching and Practice quick actions, OS-backed PNG/PDF picker and drops, directory IPC, and actual draft/sent downloads");
}

async function checkNativeClipboard(target, child) {
	async function command(name) {
		const result = await boundedSmokeOperation(async () => {
			const response = once(child, "message");
			child.send(name);
			return (await response)[0];
		}, 5000, null);
		assert.ok(result?.ok, result?.error ?? `No Electron response to ${name}`);
	}
	await target.evaluate(() => {
		window.trustedPastes = 0;
		document.addEventListener("paste", event => { if (event.isTrusted) window.trustedPastes++; }, true);
	});
	for (const [index, scope] of [editor, composerSurface].entries()) {
		await target.focus(scope);
		try {
			await command("write-png");
			await shortcut(target, "KeyV");
			await thumbnails(target, 1);
			assert.equal(await target.evaluate(() => window.trustedPastes), index + 1);
		} finally { await command("restore"); }
		await removeThumbnails(target);
	}
	checks.push("Electron dispatched trusted OS clipboard PNG pastes from the native shortcut in the editor and on the composer wrapper");
}

async function checkChatGptImport(target) {
	const endpoint = "/api/chats/import/chatgpt";
	const fixture = [
		{ id: "smoke-optics", title: "Optics revision", current_node: "answer", mapping: {
			root: { parent: null, message: null },
			question: { parent: "root", message: { author: { role: "user" }, content: { content_type: "text", parts: ["How are wavelength and frequency related?"] } } },
			answer: { parent: "question", message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["Use \\(v=f\\lambda\\)."] } } },
		} },
		{ id: "smoke-circuits", title: "Circuits revision", mapping: {
			first: { parent: null, message: { author: { role: "user" }, content: { content_type: "text", parts: ["Explain series circuits."] } } },
		} },
	];
	await target.goto(origin, { waitUntil: "domcontentloaded", timeout: 120_000 });
	const openSidebar = await target.$('button[aria-label="Open sidebar"]');
	if (openSidebar) await openSidebar.click();
	const opener = '[data-testid="chatgpt-import-open"]';
	const dialog = '[role="dialog"][aria-labelledby="chatgpt-import-title"]';
	await target.locator(opener).click();
	const input = await target.waitForSelector(`${dialog} input[type="file"]`);
	const exportPath = path.join(scratch, "conversations.json");
	const largeExport = [{ ...fixture[0], ignoredFixturePadding: "x".repeat(27 * 1024 * 1024) }, fixture[1]];
	await fs.writeFile(exportPath, JSON.stringify(largeExport));
	const [preview] = await Promise.all([posted(target, endpoint), input.uploadFile(exportPath)]);
	assert.equal(preview.status(), 200, "uploads above the default Next.js body clone limit reach the import route");
	await target.waitForFunction(dialog => document.querySelector(dialog)?.textContent.includes("Optics revision"), {}, dialog);
	await target.type(`${dialog} input[aria-label="Search ChatGPT chats"]`, "Optics");
	const selection = `${dialog} div[aria-label="Chats in the export"] input[type="checkbox"]`;
	assert.equal(await target.$$eval(selection, rows => rows.length), 1);
	await target.locator(selection).click();
	assert.equal(await target.$eval(`${dialog} fieldset > label:last-child input`, input => input.checked), false, "Graph extraction starts off");
	const imported = posted(target, endpoint);
	const submit = `${dialog} [data-testid="chatgpt-import-submit"]`;
	assert.equal(await target.$eval(submit, button => button.textContent), "Import 1 chat");
	await target.locator(submit).click();
	const importResponse = await imported;
	assert.equal(importResponse.status(), 200);
	const { imported: [record], skipped, warnings } = await importResponse.json();
	assert.ok(record);
	assert.equal(skipped, 0);
	assert.deepEqual(warnings, []);
	await target.locator(`${dialog} a[href="/chat/${record.id}"]`).click();
	await target.waitForFunction(id => location.pathname === `/chat/${id}`, {}, record.id);
	await target.waitForSelector(dialog, { hidden: true });
	await readyEditor(target);
	assert.match(await target.$eval('[data-testid="user-message"]', message => message.textContent), /wavelength and frequency/);
	const saved = await jsonRequest(recordRoute(record.id));
	assert.equal(saved.messages.length, 2);
	assert.match(saved.messages[1].content[0].text, /\$v=f\\lambda\$/);
	const { organization } = await jsonRequest("/api/graph/sources");
	assert.equal(organization.folders.find(folder => folder.id === organization.placements[record.id].folderId).name, "ChatGPT Import");
	const reopenedSidebar = 'button[aria-label="Open sidebar"][aria-hidden="false"]';
	if (!await target.$(`aside[aria-hidden="false"] ${opener}`) && await target.$(reopenedSidebar)) {
		await target.locator(reopenedSidebar).click();
	}
	await target.locator(opener).click();
	const again = await target.waitForSelector(`${dialog} input[type="file"]`);
	await fs.writeFile(exportPath, JSON.stringify(fixture));
	await again.uploadFile(exportPath);
	await target.waitForFunction(dialog => document.querySelector(dialog)?.textContent.includes("Already imported"), {}, dialog);
	await target.keyboard.press("Escape");
	await target.waitForSelector(dialog, { hidden: true });
	await target.type(editor, "Can you expand on the frequency relationship?");
	await pressSend(target, "/api/chat");
	const resumed = await settled(record.id, messages => messages.some(message => message.role === "user" &&
		message.content === "Can you expand on the frequency relationship?"));
	assert.equal(resumed.messages[1].content[0].text, saved.messages[1].content[0].text);
	checks.push("ChatGPT import previewed a 27 MiB synthetic export, copied and resumed a selected chat, kept math and folder placement, and detected a duplicate");
}

async function openFixtureTool(target, tool, args, kind = "teach") {
	const { id } = await jsonRequest("/api/chats", { title: "Clipboard answer fixture", kind });
	const file = path.join(dataDir, "chats", `${id}.json`);
	const record = JSON.parse(await fs.readFile(file, "utf8"));
	const toolCallId = `call_${tool}`;
	record.messages = [{
		id: "fixture-opening", role: "user", content: "Please test my understanding.", timestamp: Date.now() - 1000,
	}, {
		id: "fixture-question", role: "assistant", api: "openai-completions", provider: "custom", model,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "toolUse", timestamp: Date.now(),
		content: [{ type: "toolCall", id: toolCallId, name: tool, arguments: args }],
	}];
	if (tool === "problem") record.messages.push({
		id: "fixture-posed", role: "toolResult", toolCallId, toolName: tool, isError: false,
		content: [{ type: "text", text: "Problem posed." }], details: null, timestamp: Date.now(),
	});
	await fs.writeFile(file, JSON.stringify(record));
	await target.goto(`${origin}/chat/${id}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
	return { id, toolCallId };
}

async function checkAnswerClipboard(target) {
	const questionRoot = '[data-testid="question-dock"]';
	const quiz = await openFixtureTool(target, "probe", {
		question: "Which quantities use newtons?",
		options: [{ label: "Weight", value: "weight" }, { label: "Tension", value: "tension" }, { label: "Mass", value: "mass" }],
		multiSelect: true, explanation: "Weight and tension are forces.", correctAnswer: ["weight", "tension"],
	});
	const options = `${questionRoot} button[role="checkbox"]`;
	await target.locator(`${options}[data-kbdrow="0"]`).click();
	await target.locator(`${options}[data-kbdrow="1"]`).click();
	const textField = `${questionRoot} [data-testid="thinking-field"] [data-file-path-input]`;
	await waitForPasteHandler(target, textField);
	await pasteText(target, "Notebook working", textField);
	await target.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes("Notebook working"), {}, textField);
	assert.equal(await paste(target, { scope: `${options}[data-kbdrow="1"]`, name: "notebook.png", bytes: makePng(2400, 1200) }), true);
	assert.equal(await paste(target, { scope: textField, name: "corrupt.png", bytes: Buffer.from("Not PNG bytes") }), true);
	await thumbnails(target, 2);
	const quizSubmit = `${questionRoot} form button[type="submit"]`;
	const refused = posted(target, "/api/chat");
	await target.locator(quizSubmit).click();
	assert.equal((await refused).status(), 400);
	await thumbnails(target, 2);
	assert.equal(await target.$$eval(`${options}[aria-checked="true"]`, checked => checked.length), 2);
	await target.locator(`${pending} button[aria-label="Remove corrupt.png"]`).click();
	const accepted = posted(target, "/api/chat");
	await target.locator(quizSubmit).click();
	assert.equal((await accepted).status(), 200);
	const graded = await settled(quiz.id, messages => messages.some(message => message.role === "toolResult" && message.toolCallId === quiz.toolCallId));
	const record = graded.messages.find(message => message.role === "toolResult" && message.toolCallId === quiz.toolCallId);
	const image = record.content.find(block => block.type === "image");
	assert.ok(image && image.data.length <= 2 * 1024 * 1024);
	const resized = await loadImage(Buffer.from(image.data, "base64"));
	assert.deepEqual([resized.width, resized.height], [2000, 1000]);
	assert.match(JSON.stringify(record.details), /Notebook working/);
	await thumbnails(target, 0);

	const recall = await openFixtureTool(target, "recall", {
		question: "Show your derivation.", correctAnswer: "Use the force law.",
	});
	const answerField = `${questionRoot} [data-testid="answer-field"] [data-file-path-input]`;
	await target.waitForSelector(answerField, { visible: true });
	assert.equal(await paste(target, { scope: answerField }), true);
	const postedRecall = posted(target, "/api/chat");
	await target.locator(quizSubmit).click();
	assert.equal((await postedRecall).status(), 200);
	await settled(recall.id, messages => messages.some(message => message.role === "toolResult" &&
		message.toolCallId === recall.toolCallId && message.content.some(block => block.type === "image")));

	const practice = await openFixtureTool(target, "problem", {
		statement: "Prove the sum is even.", mode: "recall", target: ["parity"], modelSolution: "Pair the terms.",
	}, "practice");
	const practiceField = '[data-testid="practice-thinking-field"] [data-file-path-input]';
	await target.waitForSelector(practiceField, { visible: true });
	assert.equal(await paste(target, { scope: practiceField }), true);
	const postedPractice = posted(target, "/api/chat");
	await target.locator('[data-testid="practice-send"]').click();
	assert.equal((await postedPractice).status(), 200);
	await settled(practice.id, messages => messages.some(message => message.customType === "practice-thinking" && message.details.images?.length === 1));
	await thumbnails(target, 0);
	checks.push("Pasted images on multi-select options, kept selections and photos after refusal, normalized accepted notebook work, and sent image-only Recall and Practice responses");
}

async function checkConversationalTeaching(target) {
	const toggle = '[data-testid="teaching-mode-toggle"]';
	await target.goto(`${origin}/chat/new`, { waitUntil: "domcontentloaded", timeout: 120_000 });
	await waitForPasteHandler(target, editor);
	assert.equal(await target.$eval(toggle, button => button.getAttribute("aria-pressed")), "false");
	await target.locator(toggle).click();
	await target.waitForSelector(`${toggle}[aria-pressed="true"]`);
	await target.type(editor, "Explain how a lens forms a real image.");
	const start = providerRequests.length;
	await target.locator(sendButton).click();
	await target.waitForFunction(() => /^\/chat\/chat_/.test(location.pathname));
	const id = new URL(target.url()).pathname.split("/").at(-1);
	await settled(id, messages => messages.some(message => message.role === "assistant"));
	const first = providerRequests[start];
	assert.match(JSON.stringify(first.messages[0]), /Conversational Teaching mode/);
	for (const omitted of ["probe_done", "quiz", "explain", "ask_user_question", "plan_init"]) assert.ok(!toolNames(first).includes(omitted), omitted);
	await readyEditor(target);
	await target.type(editor, "Why does the image flip?");
	await pressSend(target, "/api/chat");
	const resumed = await settled(id, messages => messages.filter(message => message.role === "assistant").length >= 2);
	assert.equal(resumed.teachingMode, "conversational");
	assert.match(JSON.stringify(providerRequests[start + 1].messages), /Why does the image flip/);
	await target.reload({ waitUntil: "domcontentloaded" });
	await readyEditor(target);
	await target.waitForSelector(`${toggle}[aria-pressed="true"]:not([disabled])`);
	await target.locator(toggle).click();
	await target.waitForSelector(`${toggle}[aria-pressed="false"]:not([disabled])`);
	const backToGuided = await jsonRequest(recordRoute(id));
	assert.equal(backToGuided.teachingMode, undefined);
	assert.equal(backToGuided.messages.length, resumed.messages.length);
	const next = providerRequests.length;
	await target.type(editor, "Can we start a guided lesson?");
	await pressSend(target, "/api/chat");
	await settled(id, messages => messages.filter(message => message.role === "assistant").length >= 3);
	assert.ok(toolNames(providerRequests[next]).includes("probe_done"));
	checks.push("Conversational Teaching opted in before the first send, accepted a regular follow-up, survived reload, and returned to Guided mode without losing the transcript");
}

async function checkLearnerMemory(target) {
	const goal = "Recognize which optics formula fits the given quantities.";
	const teachingId = await openSession(target);
	const settingsEntry = '[data-testid="settings-entry"]';
	const sidebar = target.locator('button[aria-label="Open sidebar"][aria-hidden="false"]');
	if (!await target.$(`aside[aria-hidden="false"] ${settingsEntry}`)) await sidebar.click();
	await target.locator(settingsEntry).click();
	await target.locator('[data-testid="settings-nav-learner-memory"]').click();
	const goalField = 'textarea[aria-label="Study goals"]';
	await target.waitForSelector(goalField, { visible: true });
	const endpoint = "/api/learner-profile";
	assert.equal((await jsonRequest(endpoint)).enabled, false);
	await target.type(goalField, goal);
	await target.locator('[data-testid="settings-dialog"] input[type="checkbox"]').click();
	await target.locator('[data-testid="save-learner-memory"]').click();
	await target.waitForFunction(() => [...document.querySelectorAll('[role="status"]')].some(status => status.textContent === "Learner Memory saved"));
	await target.keyboard.press("Escape");
	await target.waitForSelector('[data-testid="settings-dialog"]', { hidden: true });
	await target.reload({ waitUntil: "domcontentloaded" });
	await readyEditor(target);
	assert.deepEqual((await jsonRequest(endpoint)).profile.goals, [goal]);
	const start = providerRequests.length;
	await target.type(editor, "Explain the lens equation.");
	await pressSend(target, "/api/chat");
	await settled(teachingId, messages => messages.some(message => message.role === "assistant"));
	assert.match(JSON.stringify(providerRequests[start].messages[0]), /Recognize which optics formula fits the given quantities/);
	const practice = await openSession(target, "practice");
	const practiceStart = providerRequests.length;
	await target.type(editor, "Give me a short lens problem.");
	await pressSend(target, "/api/chat");
	await settled(practice, messages => messages.some(message => message.role === "assistant"));
	assert.match(JSON.stringify(providerRequests[practiceStart].messages[0]), /Recognize which optics formula fits the given quantities/);

	const learn = 'button[aria-label="Learn patterns from this chat"]';
	const learned = posted(target, endpoint);
	await target.locator(learn).click();
	assert.equal((await learned).status(), 200);
	const first = await jsonRequest(endpoint);
	assert.equal(first.profile.recurringMistakes[0].count, 1);
	const beforeRepeat = providerRequests.length;
	const repeated = posted(target, endpoint);
	await target.locator(learn).click();
	assert.equal((await repeated).status(), 200);
	assert.equal(providerRequests.length, beforeRepeat, "unchanged transcript did not invoke the model twice");
	assert.equal((await jsonRequest(endpoint)).profile.recurringMistakes[0].count, 1);
	checks.push("Learner Memory saves and reloads, enters Teaching and Practice prompts when enabled, and learns a pattern only once from the same transcript");
}

async function checkStudySheet(target) {
	const title = "Revision fixture";
	const latex = String.raw`\frac{1}{f}=\frac{1}{u}+\frac{1}{v}`;
	await jsonRequest("/api/plugins/flashcards", { enabled: true }, "PUT");
	const { id } = await jsonRequest("/api/chats", { title, kind: "teach" });
	const file = path.join(dataDir, "chats", `${id}.json`);
	const record = JSON.parse(await fs.readFile(file, "utf8"));
	const timestamp = Date.now();
	record.tree = { version: 1, nodes: [{ id: "rays", title: "Ray geometry" }, { id: "lens", title: "Lens equations" }], edges: [] };
	record.messages = [
		{ id: "revision-opening", role: "user", content: "Explain a lens.", timestamp: timestamp - 1000 },
		{ id: "revision-explanation", role: "assistant", model, api: "openai-completions", provider: "custom", stopReason: "stop", timestamp,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "text", text: `**Optical power** — Reciprocal focal length.\n\n$$\n${latex}\n$$` }] },
	];
	await fs.writeFile(file, JSON.stringify(record));
	await target.goto(`${origin}/chat/${id}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
	await readyEditor(target);
	const equation = '[data-testid="md-math"]';
	await target.waitForSelector(equation, { visible: true });
	await target.hover(equation);
	await target.locator(`${equation} [aria-label="Pin equation"]`).click();
	await waitUntil(async () => (await jsonRequest(recordRoute(id))).pinnedFormulas?.includes(latex), "Equation pin did not persist");
	await target.reload({ waitUntil: "domcontentloaded" });
	await readyEditor(target);
	assert.equal(await target.$eval('[aria-label="Study plan progress"]', meter => meter.max), 2);
	const summary = '[role="dialog"][aria-label="Key takeaways and formula sheet"]';
	await target.locator('button[aria-label="Key takeaways and formula sheet"]').click();
	await target.waitForSelector(`${summary} section[aria-label="Formulas"] button[aria-pressed="true"]`, { visible: true });
	assert.match(await target.$eval(summary, drawer => drawer.textContent), /Optical power/);
	const saveCards = `${summary} button::-p-text(Send to Flashcards)`;
	await target.locator(saveCards).click();
	await target.waitForSelector(`${summary} [role="status"]`, { visible: true, timeout: 45_000 });
	assert.match(await target.$eval(`${summary} [role="status"]`, status => status.textContent), /Saved 2 cards/);
	const flashcards = await jsonRequest("/api/plugins/flashcards/call", { operation: "get-state", input: {} });
	assert.ok(flashcards.result.decks.some(deck => deck.name === "LearnHarness Revision" && deck.propositionIds.length === 2));
	await target.keyboard.press("Escape");
	await target.waitForSelector(summary, { hidden: true });
	const visual = { id: "revision-figure", role: "custom", customType: "subagent-steer", content: "", display: true, timestamp,
		details: { kind: "visual", result: { notes: "Principal ray", svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path stroke="black" d="M1 1L9 9"/></svg>' } } };
	const saved = JSON.parse(await fs.readFile(file, "utf8"));
	await fs.writeFile(file, JSON.stringify({ ...saved, messages: [...saved.messages, visual] }));
	const exported = await fetch(`${origin}/api/chats/${id}/study-export?scope=revision`);
	assert.equal(exported.status, 200, (await exported.clone().text()).slice(0, 250));
	assert.match(exported.headers.get("content-disposition"), /Revision-fixture-revision\.html/);
	const html = await exported.text();
	assert.match(html, /data:font\/woff2;base64/);
	assert.match(html, /data:image\/svg\+xml;base64/);
	const printPage = await target.browser().newPage();
	try {
		await localRequests(printPage);
		await printPage.setContent(html);
		await printPage.waitForFunction(() => document.querySelector("img")?.naturalWidth > 0 && document.fonts.status === "loaded");
		assert.ok(await printPage.$(".katex-display .katex"), "export rendered its equation");
		const pdf = await printPage.pdf({ preferCSSPageSize: true });
		assert.equal(Buffer.from(pdf.slice(0, 4)).toString(), "%PDF");
	} finally {
		await printPage.close();
	}
	const compact = posted(target, `/api/chats/${id}/compact`);
	await target.locator('button[aria-label="Compact now"]').click();
	assert.deepEqual(await (await compact).json(), { compacted: false });
	const fork = posted(target, `/api/chats/${id}/fork-summary`);
	await target.locator('button[aria-label="Fork clean session"]').click();
	const next = await (await fork).json();
	assert.ok(next.id && next.id !== id);
	await target.waitForFunction(id => location.pathname.endsWith(id), {}, next.id);
	const nextRecord = await jsonRequest(recordRoute(next.id));
	assert.equal(nextRecord.messages.length, 1);
	assert.ok(nextRecord.messages[0].content.includes(latex));
	assert.equal(nextRecord.turns?.length ?? 0, 0);
	assert.equal((await jsonRequest(recordRoute(id))).messages.length, saved.messages.length + 1);

	const previous = "An earlier study explanation stays available in the transcript. ".repeat(330);
	const past = Array.from({ length: 6 }, (_, index) => [
		{ ...record.messages[0], id: `opening-${index}`, timestamp: timestamp - 10000 + index, content: `Review example number ${index}.` },
		{ ...record.messages[1], id: `explanation-${index}`, timestamp: timestamp - 9000 + index, content: [{ type: "text", text: previous }] },
	]).flat();
	await fs.writeFile(file, JSON.stringify({ ...saved, messages: [...past, ...saved.messages] }));
	assert.deepEqual(await jsonRequest(`/api/chats/${id}/compact`, {}), { compacted: true });
	const compacted = await jsonRequest(recordRoute(id));
	assert.ok(compacted.messages.some(message => message.role === "custom" && message.customType === "compaction"));
	assert.equal(compacted.messages[1].content[0].text, previous);
	checks.push("Revision sheet follows the plan, persists a transcript pin, creates FSRS cards, prints KaTeX and SVG offline, compacts eligible context, and forks with bounded context");
}

async function checkArtifactWorkspace(target) {
	const errors = [];
	const recordError = error => errors.push(String(error));
	const recordConsole = entry => {
		if (entry.type() !== "error") return;
		const { url } = entry.location();
		const message = entry.text();
		// These two legacy requests belong to the fixture's shell: there is
		// no favicon or configured speech-to-text provider. Inspect every
		// other error, including failed resources from the iframe.
		if (url === `${origin}/favicon.ico` && message.includes("404")) return;
		if (url === `${origin}/api/stt/token` && message.includes("503")) return;
		errors.push(`${url || "page"} ${message}`);
	};
	target.on("pageerror", recordError);
	target.on("console", recordConsole);
	try {
		const clickArtifact = async selector => {
			const button = await target.waitForSelector(selector, { visible: true });
			await button.evaluate(node => node.scrollIntoView({ block: "center", inline: "nearest" }));
			await target.waitForFunction(value => {
				const node = document.querySelector(value);
				const bounds = node?.getBoundingClientRect();
				return bounds && node.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
			}, {}, selector);
			await target.locator(selector).click();
		};
		const { id } = await jsonRequest("/api/chats", { title: "Orbital projection fixture" });
		const file = path.join(dataDir, "chats", `${id}.json`);
		const record = JSON.parse(await fs.readFile(file, "utf8"));
		const timestamp = Date.now();
		const demo = await fs.readFile(path.join(root, "scripts", "fixtures", "artifact-orbit.html"), "utf8");
		const steer = (kind, result) => ({ id: `steer_${kind}-fixture`, role: "custom", customType: "subagent-steer", content: "", display: true, timestamp,
			details: { kind, result, jobId: `${kind}-fixture`, toolCallId: `${kind}-call` } });
		record.messages = [
			{ id: "orbit-opening", role: "user", content: "Show me an orbital projection.", timestamp: timestamp - 1000 },
			{ id: "orbit-explanation", role: "assistant", model, api: "openai-completions", provider: "custom", stopReason: "stop", timestamp,
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				content: [{ type: "text", text: "**Depth** — camera-space distance.\n\n$$\ns=f/z\n$$\n\n```mermaid\ngraph LR\n  x[World] --> y[Camera]\n```" }] },
			steer("demo", { title: "Orbiting cube", html: demo, tested: true }),
			steer("visual", { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path stroke="black" d="M1 1L9 9"/></svg>' }),
		];
		await fs.writeFile(file, JSON.stringify(record));
		await target.goto(`${origin}/chat/${id}`, { waitUntil: "domcontentloaded" });
		await readyEditor(target);
		const pane = '[data-testid="artifact-split-pane"]';
		const pinDemo = '[aria-label="Pin demo in artifact workspace"]';
		await clickArtifact(pinDemo);
		await target.waitForSelector(pane, { visible: true });
		assert.equal(await target.$eval(pinDemo, button => button.getAttribute("aria-pressed")), "true");
		const separator = `${pane} [role="separator"]`;
		const handle = await target.waitForSelector(separator, { visible: true });
		const box = await handle.boundingBox();
		await target.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await target.mouse.down();
		await target.mouse.move(box.x - 65, box.y + box.height / 2, { steps: 4 });
		await target.mouse.up();
		await target.waitForFunction(selector => Number(document.querySelector(selector)?.getAttribute("aria-valuenow")) > 40, {}, separator);
		await target.type(editor, "Follow-up with the demo open");
		assert.match(await target.$eval(editor, input => input.textContent), /Follow-up/);
		const iframeElement = await target.waitForSelector(`${pane} iframe`);
		assert.equal(await iframeElement.evaluate(frame => frame.getAttribute("sandbox")), "allow-scripts");
		const frame = await iframeElement.contentFrame();
		await frame.waitForSelector("canvas");
		assert.ok(await frame.evaluate(() => document.body.scrollHeight > 0 && document.documentElement.scrollWidth <= document.documentElement.clientWidth));
		await frame.select("#preset", "Side view");
		await frame.waitForFunction(() => document.querySelector("#state")?.textContent.includes("yaw 1.57"));
		const canvas = await frame.$("canvas");
		const drawn = await canvas.evaluate(element => element.getContext("2d").getImageData(0, 0, element.width, element.height).data.some((value, index) => index % 4 === 3 && value > 0));
		assert.ok(drawn);
		await frame.focus("canvas");
		await target.keyboard.press("ArrowRight");
		await frame.waitForFunction(() => document.querySelector("#state")?.textContent.includes("yaw 1.67"));
		if (target.viewport()) {
			const canvasBox = await canvas.boundingBox();
			const center = { x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + canvasBox.height / 2 };
			await target.mouse.move(center.x, center.y);
			await target.mouse.down();
			await target.mouse.move(center.x + 18, center.y + 8, { steps: 3 });
			await target.mouse.up();
			await frame.waitForFunction(() => document.querySelector("#state")?.textContent.includes("yaw 1.85"));
			await target.mouse.wheel({ deltaY: 100 });
			await frame.waitForFunction(() => document.querySelector("#state")?.textContent.includes("zoom 5.0"));
		}
		await frame.click("#play");
		await frame.waitForFunction(() => parseFloat(document.querySelector("#state")?.textContent ?? "0") > 0.05);
		await frame.click("#play");
		await frame.click("#reset");
		await frame.click("#step");
		assert.match(await frame.$eval("#state", node => node.textContent), /^0\.03 s/);
		await frame.click("#reset");
		await clickArtifact(`${pane} [aria-label="Open artifact workspace fullscreen"]`);
		await target.waitForFunction(selector => document.fullscreenElement === document.querySelector(selector) || !!document.querySelector(`${selector} header + [role="status"]`), {}, pane);
		assert.ok(await target.evaluate(selector => document.fullscreenElement === document.querySelector(selector), pane),
			await target.$eval(pane, workspace => workspace.querySelector('header + [role="status"]')?.textContent ?? "The workspace did not enter fullscreen"));
		await target.keyboard.press("Escape");
		await target.waitForFunction(() => !document.fullscreenElement);
		assert.equal(await frame.$eval("#state", node => node.textContent), "0.00 s · yaw 0.70 · zoom 4.0", "fullscreen preserves the original iframe");
		await target.locator(`${pane} [aria-label="Unpin artifact"]`).click();
		await target.waitForSelector(pane, { hidden: true });
		const inline = '[data-testid="demo-card"] [aria-label="Open demo fullscreen"]';
		await clickArtifact(inline);
		await target.waitForFunction(() => document.fullscreenElement?.getAttribute("data-testid") === "demo-card");
		await target.keyboard.press("Escape");
		await target.waitForFunction(() => !document.fullscreenElement);

		await clickArtifact('[aria-label="Pin figure in artifact workspace"]');
		await target.waitForFunction(selector => document.querySelector(`${selector} img`)?.naturalWidth > 0, {}, pane);
		const mermaid = '[data-testid="md-mermaid"]';
		await target.hover(mermaid);
		await clickArtifact(`${mermaid} [aria-label="Pin diagram in artifact workspace"]`);
		await target.waitForSelector(`${pane} ${mermaid} svg`, { visible: true });
		await target.locator('button[aria-label="Key takeaways and formula sheet"]').click();
		await target.locator('button[aria-label="Pin formula sheet in artifact workspace"]').click();
		await target.waitForSelector(`${pane} section[aria-label="Formulas"] .katex-display`, { visible: true });
		const desktopSize = target.viewport();
		if (desktopSize) {
			await target.setViewport({ width: 640, height: 820 });
			await target.waitForFunction(selector => {
				const workspace = document.querySelector(selector);
				return workspace && getComputedStyle(workspace.parentElement).flexDirection === "column";
			}, {}, pane);
			await target.setViewport(desktopSize);
		}
		assert.deepEqual(errors, []);
		checks.push("Artifact workspace pins demos, SVG, Mermaid and the live formula sheet; resizing keeps the chat usable, and both fullscreen controls preserve the sandbox and exit with Escape");
	} finally {
		target.off("pageerror", recordError);
		target.off("console", recordConsole);
	}
}

async function checkPracticeStudy(target) {
	await jsonRequest("/api/plugins/flashcards", { enabled: true }, "PUT");
	const { id: practice } = await jsonRequest("/api/chats", { kind: "practice", title: "Pacing fixture optics" });
	await target.goto(`${origin}/chat/${practice}`, { waitUntil: "networkidle2" });
	const file = path.join(dataDir, "chats", `${practice}.json`);
	const examRoute = `${recordRoute(practice)}/practice-exam`;
	await target.locator('button[aria-label="Practice exam pacing"]').click();
	const dialog = '[role="dialog"][aria-label="Practice exam pacing"]';
	await target.locator(`${dialog} button::-p-text(60 min)`).click();
	const started = posted(target, examRoute);
	await target.locator(`${dialog} button::-p-text(Start exam)`).click();
	const { exam } = await (await started).json();
	assert.equal(exam.minutes, 60);
	await target.keyboard.press("Escape");
	await target.waitForSelector(dialog, { hidden: true });
	const saved = JSON.parse(await fs.readFile(file, "utf8"));
	const stamp = Date.now();
	const pose = "lens-pacing-pose";
	const question = "Find the pacing fixture lens power.";
	const answer = "Use the reciprocal of the focal length in metres.";
	const call = (id, name, args, timestamp) => ({ id: `assistant_${id}`, role: "assistant", model, api: "openai-completions", provider: "custom", stopReason: "toolUse", timestamp,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [{ type: "toolCall", id, name, arguments: args }] });
	const result = (id, toolName, details, timestamp) => ({ id: `result_${id}`, role: "toolResult", toolCallId: id, toolName, isError: false,
		content: [{ type: "text", text: "Recorded." }], details, timestamp });
	saved.practiceExam.startedAt = stamp - 240_000;
	saved.messages = [
		{ id: "pacing-request", role: "user", content: "Timed lens practice", timestamp: stamp - 250_000 },
		call(pose, "problem", { statement: question, mode: "recall", modelSolution: answer }, stamp - 220_000),
		result(pose, "problem", null, stamp - 220_000),
	];
	await fs.writeFile(file, JSON.stringify(saved));
	await target.reload({ waitUntil: "domcontentloaded" });
	await target.waitForSelector('[role="timer"]');
	const flagged = posted(target, examRoute);
	await target.locator('button[aria-label="Flag current question"]').click();
	assert.deepEqual((await (await flagged).json()).exam.flagged, [pose]);
	const persisted = JSON.parse(await fs.readFile(file, "utf8"));
	persisted.messages.push(
		{ id: "lens-wrong-attempt", role: "custom", customType: "practice-thinking", content: "Your thinking:\nI multiplied by the focal length.", display: true,
			details: { problemCallId: pose, text: "I multiplied by the focal length." }, timestamp: stamp - 3000 },
		call("lens-close", "conclude", { outcome: "movedOn", verdict: "You used the length rather than its reciprocal.", missClass: "structural", rung: "R1", retest: true }, stamp - 1500),
		result("lens-close", "conclude", { ok: true }, stamp - 1000),
	);
	await fs.writeFile(file, JSON.stringify(persisted));
	await target.reload({ waitUntil: "domcontentloaded" });
	await target.waitForSelector('[role="timer"]');
	await target.locator('button[aria-label="Practice exam time remaining"]').click();
	await target.waitForSelector(`${dialog} button[aria-label="Flag for review"][aria-pressed="true"]`);
	assert.match(await target.$eval(dialog, node => node.textContent), /over target/);
	const finish = posted(target, examRoute);
	await target.locator(`${dialog} button::-p-text(End exam)`).click();
	assert.equal((await (await finish).json()).exam.memoryLogged, true);
	const memory = await jsonRequest("/api/learner-profile");
	assert.ok(memory.profile.recurringMistakes.some(entry => /Ran over the timed target/.test(entry.pattern)));
	assert.ok(memory.profile.recurringMistakes.some(entry => /Missed or left incomplete/.test(entry.pattern)));
	await jsonRequest(examRoute, { action: "finish", examId: exam.id });
	assert.deepEqual((await jsonRequest("/api/learner-profile")).profile.recurringMistakes, memory.profile.recurringMistakes);
	await target.keyboard.press("Escape");
	await target.waitForSelector(dialog, { hidden: true });
	const opener = 'button[aria-label="Mistake Vault"]';
	if (!await target.$(`aside[aria-hidden="false"] ${opener}`)) await target.locator('button[aria-label="Open sidebar"][aria-hidden="false"]').click();
	await target.locator(opener).click();
	const vault = '[role="dialog"][aria-label="Mistake Vault"]';
	await target.type(`${vault} input[aria-label="Search mistakes"]`, "pacing fixture lens");
	const match = `${vault} li button[aria-expanded]`;
	await target.waitForSelector(match, { visible: true });
	await target.locator(match).click();
	assert.match(await target.$eval(vault, node => node.textContent), /I multiplied by the focal length/);
	assert.match(await target.$eval(vault, node => node.textContent), /reciprocal of the focal length in metres/);
	await target.locator(`${vault} button::-p-text(Send to Flashcards)`).click();
	await target.waitForFunction(selector => document.querySelector(`${selector} [role="status"]`)?.textContent?.includes("Saved to LearnHarness Revision"), {}, vault);
	const requested = posted(target, "/api/chats");
	await target.locator(`${vault} button::-p-text(Retest me now)`).click();
	const { id } = await (await requested).json();
	await target.waitForFunction(id => location.pathname === `/chat/${id}`, {}, id);
	const retest = await settled(id, messages => messages.some(message => message.role === "user" && message.content.includes("fresh Practice problem")));
	assert.equal(retest.kind, "practice");
	assert.notEqual(retest.id, practice);
	checks.push("Practice pacing survives reload, flags and times questions, learns slow and missed topics once, and the Mistake Vault finds the original answer, sends an FSRS card, and opens a focused retest");
}

async function checkStudyNavigation(target) {
	const title = "Palette optics demonstration";
	const { id } = await jsonRequest("/api/chats", { title });
	const recordFile = path.join(dataDir, "chats", `${id}.json`);
	const sample = JSON.parse(await fs.readFile(recordFile, "utf8"));
	const timestamp = Date.now();
	sample.messages = [
		{ id: "palette-request", role: "user", content: "Explain the optical power.", timestamp: timestamp - 1000 },
		{ id: "palette-explanation", role: "assistant", model, api: "openai-completions", provider: "custom", stopReason: "stop", timestamp,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			content: [{ type: "text", text: "The optical power is reciprocal focal length.\n\n$$\nP_{optical}=\\frac{1}{f}\n$$" }] },
	];
	await fs.writeFile(recordFile, JSON.stringify(sample));
	const graph = path.join(dataDir, "graph");
	await fs.mkdir(graph, { recursive: true });
	await fs.appendFile(path.join(graph, "nodes.jsonl"), JSON.stringify({ id: "n_palette_fixture", name: "Palette refraction concept",
		statement: "A ray bends at an interface when its speed changes.", aliases: [], createdAt: new Date().toISOString(), provenance: [{ chatId: id, messageId: "palette-explanation" }] }) + "\n");
	const palette = '[role="dialog"][aria-label="Command palette"]';
	const field = `${palette} input[aria-label="Search LearnHarness"]`;
	const list = `${palette} [cmdk-list]`;
	async function search(text) {
		await shortcut(target, "KeyK");
		await target.waitForSelector(field, { visible: true });
		await target.type(field, text);
	}
	await target.goto(`${origin}/chat/${id}`, { waitUntil: "networkidle2" });
	await search("palte optcs");
	await target.waitForFunction((list, title) => document.querySelector(list)?.textContent?.includes(title), {}, list, title);
	await target.keyboard.press("Escape");
	await target.waitForSelector(palette, { hidden: true });
	await search("P_{optical}");
	await target.locator(`${palette} [cmdk-item]::-p-text(P_{optical})`).click();
	const sheet = '[role="dialog"][aria-label="Key takeaways and formula sheet"]';
	await target.waitForSelector(`${sheet} .katex-display`, { visible: true });
	await target.keyboard.press("Escape");
	await target.waitForSelector(sheet, { hidden: true });
	await search("compact now");
	const compact = posted(target, `/api/chats/${id}/compact`);
	await target.locator(`${palette} [cmdk-item]::-p-text(Compact now)`).click();
	assert.deepEqual(await (await compact).json(), { compacted: false });
	await search("import chatgpt");
	await target.locator(`${palette} [cmdk-item]::-p-text(Import ChatGPT)`).click();
	const importer = '[role="dialog"][aria-labelledby="chatgpt-import-title"]';
	await target.waitForSelector(importer, { visible: true });
	await target.keyboard.press("Escape");
	await target.waitForSelector(importer, { hidden: true });
	await search("refraction concept");
	await target.locator(`${palette} [cmdk-item]::-p-text(Palette refraction concept)`).click();
	const concept = '[role="dialog"][aria-label="Knowledge Graph concept"]';
	await target.waitForSelector(concept, { visible: true });
	assert.match(await target.$eval(concept, node => node.textContent), /bends at an interface/);
	await target.keyboard.press("Escape");
	await target.waitForSelector(concept, { hidden: true });

	const copied = (await jsonRequest("/api/chats")).chats.find(chat => chat.id.startsWith("chat_chatgpt_"));
	if (copied) assert.ok((await jsonRequest(`/api/study-search?q=${encodeURIComponent(copied.title)}`)).results.some(entry => entry.id === copied.id));
	await fs.writeFile(path.join(dataDir, "auth.json"), "synthetic backup credential");
	await fs.writeFile(path.join(dataDir, "chatgpt-credentials.json"), "synthetic ChatGPT token");
	const backup = await fetch(`${origin}/api/backup`);
	assert.match(backup.headers.get("content-disposition"), /LearnHarness-backup-/);
	const bundle = await backup.json();
	assert.ok(bundle.files.some(entry => entry.path === `chats/${id}.json`));
	assert.ok(bundle.files.every(entry => !/(?:^|\/)(?:auth|chatgpt-credentials)\.json$/.test(entry.path)));
	const settings = '[data-testid="settings-entry"]';
	if (!await target.$(`aside[aria-hidden="false"] ${settings}`)) await target.locator('button[aria-label="Open sidebar"][aria-hidden="false"]').click();
	await target.locator(settings).click();
	await target.locator('[data-testid="settings-nav-general"]').click();
	await target.waitForSelector('[data-testid="section-general"] a[href="/api/backup"]', { visible: true });
	await target.keyboard.press("Escape");
	await target.waitForSelector('[data-testid="settings-dialog"]', { hidden: true });

	await search("syllabus tracker");
	await target.locator(`${palette} [cmdk-item]::-p-text(Open syllabus tracker)`).click();
	const chapters = '#syllabus-paste';
	await target.waitForSelector(chapters, { visible: true });
	await target.type(chapters, "1. Ray Optics\n- Circuits\n- ray optics");
	await target.locator('button::-p-text(Add chapters)').click();
	const progress = 'select[aria-label="Progress for Ray Optics"]';
	await target.waitForSelector(progress);
	await target.select(progress, "practiced");
	await waitUntil(async () => (await jsonRequest("/api/syllabus")).chapters.find(chapter => chapter.title === "Ray Optics")?.status === "practiced", "Syllabus progress did not save");
	const linked = posted(target, "/api/syllabus");
	await target.select('select[aria-label="Link a session to Ray Optics"]', id);
	assert.equal((await linked).status(), 200);
	const tracker = await jsonRequest("/api/syllabus");
	assert.equal(tracker.chapters.length, 2);
	assert.deepEqual(tracker.chapters.find(chapter => chapter.title === "Ray Optics").sessionIds, [id]);
	const launched = posted(target, "/api/syllabus");
	await target.locator('button::-p-text(Start next weak topic)').click();
	const { chatId } = await (await launched).json();
	await target.waitForFunction(chatId => location.pathname === `/chat/${chatId}`, {}, chatId);
	assert.equal((await settled(chatId, messages => messages.some(message => message.role === "user"))).kind, "practice");

	await target.evaluateOnNewDocument(() => {
		window.fixtureSpoken = [];
		window.fixtureSpeechStops = 0;
		Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
			getVoices: () => [], speak: utterance => window.fixtureSpoken.push(utterance.text), cancel: () => window.fixtureSpeechStops++,
		} });
	});
	await target.goto(`${origin}/chat/${id}`, { waitUntil: "networkidle2" });
	await target.locator('button[aria-label="Read aloud"][aria-pressed="false"]').click();
	await target.waitForFunction(() => window.fixtureSpoken.some(text => text.includes("reciprocal focal length")));
	await target.locator('button[aria-label="Stop read-aloud"]').click();
	await target.waitForSelector('button[aria-label="Read aloud"][aria-pressed="false"]');
	assert.equal(await target.evaluate(() => window.fixtureSpeechStops), 1);
	checks.push("Ctrl+K searches chats, formulas and graph concepts, Escape closes it, Settings offers a credential-free backup, the syllabus persists and launches Practice, and read-aloud stops cleanly");
}

async function checkMultimodal() {
	const id = await openSession(page);
	await checkPaste(page);
	await checkPasteShortcutOwnership(page);
	const batch = largeBatch();
	await checkSubmission(page, id, batch);
	await checkLayoutAndLightbox(page, batch);
	await openSession(page);
	await checkPrefixes(page);
	await browserPickerNotices(page);
	await checkPracticeAndProbe(page);
	await checkOpeningClipboard(page, "Chrome");
	await checkElectron();
}

try {
	await startApp();
	if (artifactWorkspaceDesktop) {
		const source = path.join(scratch, pngName);
		await fs.writeFile(source, png);
		page = (await electronPage(scratch, source)).desktopPage;
	} else page = await chromePage();
	page.on("pageerror", error => console.error("Renderer error", error));
	if (studyNavigationOnly) await checkStudyNavigation(page);
	else if (practiceStudyOnly) await checkPracticeStudy(page);
	else if (artifactWorkspaceOnly || artifactWorkspaceDesktop) await checkArtifactWorkspace(page);
	else if (studySheetOnly) await checkStudySheet(page);
	else if (learnerMemoryOnly) await checkLearnerMemory(page);
	else if (conversationalTeachingOnly) await checkConversationalTeaching(page);
	else if (answerClipboardOnly) await checkAnswerClipboard(page);
	else if (pastedTextOnly) await checkPastedText(page);
	else if (chatGptImportOnly) await checkChatGptImport(page);
	else {
		const chrome = page;
		await checkMultimodal();
		page = chrome;
		await checkAnswerClipboard(page);
		await checkPastedText(page);
		await checkChatGptImport(page);
		await checkConversationalTeaching(page);
		await checkLearnerMemory(page);
		await checkStudySheet(page);
		await checkArtifactWorkspace(page);
		await checkPracticeStudy(page);
		await checkStudyNavigation(page);
	}
	console.log(JSON.stringify({ checks }, null, 2));
} catch (error) {
	console.error(error);
	console.error(JSON.stringify({ checks, url: page?.url(), logs: owned.map(process => process.log()) }, null, 2));
	process.exitCode = 1;
} finally {
	provider.closeAllConnections();
	if (provider.listening) provider.close();
	for (const browser of browsers.reverse()) await boundedSmokeOperation(() => browser.close(), 5000, undefined);
	for (const process of owned.reverse()) await stop(process);
	await fs.rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}

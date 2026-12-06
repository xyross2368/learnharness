import * as fs from "node:fs/promises";
import { Type } from "typebox";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { resolveSourcePath } from "./fs-shared.ts";
import { detectSupportedImageMimeType, processImage } from "../image-processing/index.ts";
import { looksLikeLegacyOffice, looksLikeZip, MAX_ARCHIVE_BYTES, readDocument, readZipEntry, type ReadableDocument } from "./documents/index.ts";

/**
 * The read tool — sources v0 (2026-09): a Node port of pi's read semantics
 * for the learner's local files. The flow is learner-owned: he pastes file
 * paths into the chat, the agent reads on its own terms (nothing is
 * auto-injected). Broad local reads remain the scope, except the shared
 * sensitive-location/credential denials and optional folder boundary in fs-shared.ts; this is not a sandbox.
 *
 * Ported behaviors (mirroring pi's dist/core/tools/read.js):
 * - text files: utf-8, offset (1-indexed) / limit slicing, and the
 *   2000-line / 50KB truncation ceiling with actionable "use offset=N"
 *   continuation notices — a huge file never silently floods the context.
 *   If even the first requested line exceeds the byte cap, return its
 *   prefix, note the omitted remainder, and continue at the next line.
 * - image files (jpg/png/gif/webp/bmp): returned as native image content
 *   parts so the vision-capable model actually SEES them (teacher's
 *   glm-5.3-flash accepts image input per pi's zai catalog; tool-execute's
 *   toToolResult maps ImageFileResult to pi's ImageContent).
 * - unreadable/missing files throw — pi turns that into an error tool
 *   result the model sees and recovers from.
 *
 * Usage guidance ships in the description (the self-contained-tools
 * principle, user-decided 2026-09: system prompts reference only
 * always-on tools — read IS always-on, but its doctrine still lives here).
 */

const MAX_LINES = 2000;
const MAX_BYTES = 50 * 1024;
export const MAX_DOCUMENT_IMAGES = 8;
const ENTRY_SEPARATOR = "!/";

const readInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Path to the file to read (relative or absolute)" }),
	offset: Type.Optional(Type.Integer({ minimum: 1, description: "Line number to start reading from (1-indexed)" })),
	limit: Type.Optional(Type.Integer({ minimum: 1, description: "Maximum number of lines to read" })),
});

function formatSize(bytes: number): string {
	return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${bytes}B`;
}

/** Truncate one line to at most `maxBytes` UTF-8 bytes without splitting code points. */
function truncateUtf8Bytes(text: string, maxBytes: number): string {
	if (Buffer.byteLength(text, "utf-8") <= maxBytes) return text;
	let lo = 0;
	let hi = Math.min(text.length, maxBytes);
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (Buffer.byteLength(text.slice(0, mid), "utf-8") <= maxBytes) lo = mid;
		else hi = mid - 1;
	}
	if (lo > 0) {
		const code = text.charCodeAt(lo - 1);
		if (code >= 0xd800 && code <= 0xdbff) lo--;
	}
	return text.slice(0, lo);
}

/** Slice + truncate the text body, pi's continuation-notice style. */
function readTextSlice(text: string, offset: number | undefined, limit: number | undefined): string {
	const allLines = text.split("\n");
	const totalLines = allLines.length;
	const startLine = offset ? Math.max(0, offset - 1) : 0;
	if (startLine >= totalLines) {
		throw new Error(`Offset ${offset} is beyond end of file (${totalLines} lines total)`);
	}
	// honor an explicit limit first (never beyond EOF)
	let selected = allLines.slice(startLine, limit !== undefined ? startLine + limit : totalLines);
	// then the 2000-line ceiling
	let truncatedBy: "lines" | "bytes" | null = null;
	if (selected.length > MAX_LINES) {
		selected = selected.slice(0, MAX_LINES);
		truncatedBy = "lines";
	}
	// then the 50KB ceiling
	if (Buffer.byteLength(selected.join("\n"), "utf-8") > MAX_BYTES) {
		while (selected.length > 0 && Buffer.byteLength(selected.join("\n"), "utf-8") > MAX_BYTES) {
			selected.pop();
		}
		if (selected.length === 0) {
			const head = truncateUtf8Bytes(allLines[startLine]!, MAX_BYTES);
			const nextOffset = startLine + 2;
			const continuation = nextOffset <= totalLines ? ` Use offset=${nextOffset} to continue.` : "";
			return `${head}\n\n[Showing line ${startLine + 1} of ${totalLines} (truncated at ${formatSize(MAX_BYTES)} limit; remainder of line omitted).${continuation}]`;
		}
		truncatedBy = "bytes";
	}
	if (truncatedBy === null) {
		const remaining = totalLines - (startLine + selected.length);
		if (remaining > 0) {
			return `${selected.join("\n")}\n\n[${remaining} more lines in file. Use offset=${startLine + selected.length + 1} to continue.]`;
		}
		return selected.join("\n");
	}
	const endLineDisplay = startLine + selected.length;
	const reason =
		truncatedBy === "lines" ? `${MAX_LINES} line limit` : `${formatSize(MAX_BYTES)} limit`;
	return `${selected.join("\n")}\n\n[Showing lines ${startLine + 1}-${endLineDisplay} of ${totalLines} (${reason}). Use offset=${endLineDisplay + 1} to continue.]`;
}

/**
 * The read tool, shared verbatim by the prober and the teacher. Sources v1
 * (2026-09-19): the description is pi-verbatim (user: copy tool usage
 * guidance exactly) — the teaching doctrine moved to the shared prompt
 * fragment (prompts/shared/). Relative paths resolve against the
 * learner's home (fs-shared.ts), the harness's anchor.
 */
export type ReadModel = Pick<Model<Api>, "input" | "inputLimits">;

/** One implementation for every learner-file reader. Bind the active model
 * per agent, rather than sharing mutable model state between conversations.
 * Home-relative paths, text slicing and the app's abort guard stay unchanged;
 * image detection/processing and its notes follow native Pi read behavior. */
export function createReadTool(model?: ReadModel): AgentTool<typeof readInput> {
	return {
		name: "read",
		label: "read",
		description: `Read text, images, modern Office (.docx, .pptx, .xlsx) and OpenDocument (.odt, .odp, .ods) files. Documents return structured text and up to ${MAX_DOCUMENT_IMAGES} embedded pictures per read. A ZIP lists its contents. Read an archive member with "archive.zip!/path/to/file". Text is paginated at 2000 lines or 50 KB per call. Continue with offset when advised. File access settings and protected-location denials apply. Use ls without a path to discover allowed folders when restricted.`,
		parameters: readInput,
		execute: serverExecute("read", readInput, async ({ path: rawPath, offset, limit }, { signal }): Promise<string | ImageFileResult> => {
			const { buffer, name } = await loadReadTarget(rawPath, signal);
			const mime = detectSupportedImageMimeType(buffer);
			if (mime) {
				const processed = await processImage(buffer, mime, { resizeOptions: model?.inputLimits?.images?.resize });
				signal?.throwIfAborted();
				const note = processed.ok
					? [`Read image file [${processed.mimeType}]`, ...processed.hints]
					: [`Read image file [${mime}]`, processed.message];
				if (model && !model.input.includes("image")) {
					note.push("[Current model does not support images. The image will be omitted from this request.]");
				}
				return {
					text: note.join("\n"),
					...(processed.ok ? { images: [{ data: processed.data, mimeType: processed.mimeType }] } : {}),
				};
			}
			const document = readDocument(buffer, name);
			if (document) return readDocumentPage(document, rawPath, offset, limit, model, signal);
			return readTextSlice(buffer.toString("utf-8"), offset, limit);
		}),
	};
}

export const readTool = createReadTool();

async function readLocalFile(absolute: string, signal?: AbortSignal): Promise<Buffer> {
	signal?.throwIfAborted();
	const file = await fs.open(absolute, "r");
	try {
		const header = Buffer.alloc(8);
		await file.read(header, 0, header.length, 0);
		if ((looksLikeZip(header) || looksLikeLegacyOffice(header)) && (await file.stat()).size > MAX_ARCHIVE_BYTES) {
			throw new Error("The document exceeds the 64 MiB file size limit.");
		}
		return await file.readFile({ signal });
	} finally { await file.close(); }
}

async function loadReadTarget(rawPath: string, signal?: AbortSignal) {
	const literal = resolveSourcePath(rawPath);
	if (!rawPath.includes(ENTRY_SEPARATOR) || (await fs.stat(literal).catch(() => null))?.isFile()) {
		return { buffer: await readLocalFile(literal, signal), name: literal };
	}
	const [outer, ...entries] = rawPath.split(ENTRY_SEPARATOR);
	if (entries.length > 3 || entries.some(entry => !entry)) throw new Error("Choose a member within at most three nested ZIPs.");
	const name = resolveSourcePath(outer!);
	let buffer = await readLocalFile(name, signal);
	let source = name;
	for (const entry of entries) {
		signal?.throwIfAborted();
		if (!looksLikeZip(buffer)) throw new Error(`"${source}" is not an archive or Office document.`);
		const content = readZipEntry(buffer, entry);
		if (!content) throw new Error(`No file "${entry}" inside "${source}".`);
		buffer = Buffer.from(content.buffer, content.byteOffset, content.byteLength);
		source = entry;
	}
	return { buffer, name: source };
}

async function readDocumentPage(document: ReadableDocument, path: string, offset: number | undefined, limit: number | undefined,
	model?: ReadModel, signal?: AbortSignal): Promise<string | ImageFileResult> {
	const text = readTextSlice(document.text, offset, limit);
	if (!document.container || !document.images.size) return text;
	const ids = [...new Set(Array.from(text.matchAll(/\[image (\d+)\]/g), match => Number(match[1])))].filter(id => document.images.has(id));
	const images: NonNullable<ImageFileResult["images"]> = [];
	const attached: number[] = [];
	const notes: string[] = [];
	for (const id of ids.slice(0, MAX_DOCUMENT_IMAGES)) {
		signal?.throwIfAborted();
		const member = document.images.get(id)!;
		try {
			const bytes = readZipEntry(document.container, member, document.entries);
			const mime = bytes && detectSupportedImageMimeType(bytes);
			if (!bytes || !mime) { notes.push(`[image ${id}] (${member}) is in a format that cannot be shown.`); continue; }
			const image = await processImage(bytes, mime, { resizeOptions: model?.inputLimits?.images?.resize });
			if (!image.ok) { notes.push(`[image ${id}] ${image.message}`); continue; }
			images.push({ data: image.data, mimeType: image.mimeType });
			attached.push(id);
		} catch (error) {
			signal?.throwIfAborted();
			notes.push(`[image ${id}] ${(error as Error).message}`);
		}
	}
	signal?.throwIfAborted();
	if (attached.length) notes.unshift(`Attached pictures, in order: ${attached.map(id => `[image ${id}]`).join(", ")}.`);
	const remaining = ids.length - MAX_DOCUMENT_IMAGES;
	if (remaining > 0) notes.push(`${remaining} more ${remaining === 1 ? "picture wasn’t" : "pictures weren’t"} attached. Read the next picture with "${path}${ENTRY_SEPARATOR}${document.images.get(ids[MAX_DOCUMENT_IMAGES]!)}".`);
	if (images.length && model && !model.input.includes("image")) notes.push("The current model does not support images.");
	return { text: [text, ...notes].join("\n\n"), ...(images.length ? { images } : {}) };
}

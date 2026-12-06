/**
 * DOCUMENTS (owner plan, 2026-11-16) — what `read` does with files that are
 * neither images nor plain text: Office (.docx/.pptx/.xlsx), OpenDocument
 * (.odt/.ods/.odp) and plain .zip archives. The model
 * only takes text and images, so each format becomes Markdown-like text with
 * `[image N]` placeholders for its embedded pictures.
 *
 * Detection is by content, never by extension alone: a zip is classified
 * by its parts or OpenDocument's `mimetype` entry.
 */
import { posix } from "node:path";
import { extractDocx } from "./docx.ts";
import { extractOdf, type OdfKind } from "./odf.ts";
import { extractPptx } from "./pptx.ts";
import { extractXlsx } from "./xlsx.ts";
import type { DocumentOutput } from "./xml.ts";
import { listZip, looksLikeZip, MAX_ENTRY_BYTES, readZipText, ZipError, type ZipEntry } from "./zip.ts";

export { MAX_ARCHIVE_BYTES, ZipError, listZip, looksLikeZip, readZipEntry } from "./zip.ts";

export type DocumentKind = "docx" | "pptx" | "xlsx" | "odt" | "ods" | "odp" | "zip";

export interface ReadableDocument {
	kind: DocumentKind;
	/** The full text (header line first); `read` pages it like a text file. */
	text: string;
	/** `[image N]` → the picture's path inside `container`. */
	images: Map<number, string>;
	/** The ZIP containing the picture paths. */
	container?: Uint8Array;
	entries?: ZipEntry[];
}

const LABELS: Record<DocumentKind, string> = {
	docx: "Word document", pptx: "PowerPoint presentation", xlsx: "Excel workbook",
	odt: "OpenDocument text", ods: "OpenDocument spreadsheet", odp: "OpenDocument presentation",
	zip: "ZIP archive",
};

const ODF_TYPES: Record<string, { kind: DocumentKind; odf: OdfKind }> = {
	"application/vnd.oasis.opendocument.text": { kind: "odt", odf: "text" },
	"application/vnd.oasis.opendocument.spreadsheet": { kind: "ods", odf: "spreadsheet" },
	"application/vnd.oasis.opendocument.presentation": { kind: "odp", odf: "presentation" },
};

/** The document `read` should present, or null for "not a document" (read as text). */
export const looksLikeLegacyOffice = (bytes: Uint8Array) => [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, index) => bytes[index] === byte);

export function readDocument(bytes: Uint8Array, name: string): ReadableDocument | null {
	if (looksLikeZip(bytes)) return readZipDocument(bytes);
	if (looksLikeLegacyOffice(bytes)) throw new Error(legacyMessage(name));
	return null;
}

function legacyMessage(name: string): string {
	return `"${posix.basename(name.replace(/\\/g, "/"))}" is a legacy Microsoft Office file (Excel 97-2003, PowerPoint 97-2003 or similar) that can't be read. Ask the learner to save it as .xlsx, .pptx or .docx.`;
}

function readZipDocument(bytes: Uint8Array): ReadableDocument {
	const entries = listZip(bytes);
	const names = new Set(entries.map(entry => entry.name));
	const mimeEntry = entries.find(entry => entry.name === "mimetype" && entry.size <= 256);
	const mimetype = mimeEntry ? readZipText(bytes, "mimetype", entries)?.trim() ?? "" : "";
	const odf = Object.hasOwn(ODF_TYPES, mimetype) ? ODF_TYPES[mimetype] : undefined;
	const office = names.has("word/document.xml") || names.has("ppt/presentation.xml") || names.has("xl/workbook.xml");
	if ((odf || office) && entries.reduce((bytes, entry) => /\.(?:xml|rels)$/i.test(entry.name) ? bytes + entry.size : bytes, 0) > MAX_ENTRY_BYTES) {
		throw new ZipError("The document’s XML parts exceed the 16 MiB combined limit.");
	}
	if (odf) return finish(odf.kind, extractOdf(bytes, entries, odf.odf), bytes, entries);
	if (names.has("word/document.xml")) return finish("docx", extractDocx(bytes, entries), bytes, entries);
	if (names.has("ppt/presentation.xml")) return finish("pptx", extractPptx(bytes, entries), bytes, entries);
	if (names.has("xl/workbook.xml")) return finish("xlsx", extractXlsx(bytes, entries), bytes, entries);
	return { kind: "zip", text: zipListing(entries), images: new Map() };
}

function finish(kind: DocumentKind, out: DocumentOutput, container: Uint8Array, entries: ZipEntry[]): ReadableDocument {
	const body = out.text();
	const pictures = out.images.size ? `, ${out.images.size} picture${out.images.size === 1 ? "" : "s"}` : "";
	return { kind, text: `[${LABELS[kind]}${pictures}]\n\n${body || "(no text)"}`, images: out.images, container, entries };
}

function size(bytes: number): string {
	return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
}

/** The archive's table of contents; entries are read as `<archive>!/<entry>`. */
export function zipListing(entries: ZipEntry[]): string {
	const files = entries.filter(entry => !entry.directory);
	const width = Math.max(0, ...files.map(entry => entry.name.length));
	const lines = files.map(entry => `${entry.name.padEnd(width)}  ${size(entry.size).padStart(9)}${entry.encrypted ? "  (encrypted)" : ""}`);
	return [
		`[ZIP archive, ${files.length} file${files.length === 1 ? "" : "s"}. Read one with read("<this path>!/<entry>"), e.g. "course.zip!/${files[0]?.name ?? "notes.txt"}".]`,
		"",
		...(lines.length ? lines : ["(empty archive)"]),
	].join("\n");
}

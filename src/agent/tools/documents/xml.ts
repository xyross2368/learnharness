/**
 * DOCUMENTS — shared XML and output helpers. Office XML keeps its prefixed
 * names (`w:p`, `a:t`, `text:h`) under linkedom's XML parser, so lookups use
 * the qualified tag name exactly as written in the files.
 */
import { DOMParser } from "linkedom";
import { posix } from "node:path";
import { readZipText, type ZipEntry } from "./zip.ts";

export type XmlElement = {
	tagName: string;
	children: ArrayLike<XmlElement>;
	childNodes: ArrayLike<XmlNode>;
	getAttribute(name: string): string | null;
	getElementsByTagName(name: string): ArrayLike<XmlElement>;
	textContent: string | null;
};
type XmlNode = { nodeType: number; textContent: string | null; tagName?: string };

export function parseXml(xml: string): XmlElement {
	if (/<!DOCTYPE/i.test(xml)) throw new Error("Document declarations are unsupported.");
	const doc = new DOMParser().parseFromString(xml, "text/xml") as unknown as { documentElement: XmlElement | null };
	if (!doc.documentElement) throw new Error("Malformed XML part.");
	function checkDepth(element: XmlElement, depth: number) {
		if (depth > 128) throw new Error("The document has too many nested elements.");
		for (const child of Array.from(element.children)) checkDepth(child, depth + 1);
	}
	checkDepth(doc.documentElement, 1);
	return doc.documentElement;
}

export const childElements = (element: XmlElement): XmlElement[] => Array.from(element.children);
export const child = (element: XmlElement, tag: string): XmlElement | undefined => childElements(element).find(e => e.tagName === tag);
export const descendants = (element: XmlElement, tag: string): XmlElement[] => Array.from(element.getElementsByTagName(tag));
export const first = (element: XmlElement, tag: string): XmlElement | undefined => element.getElementsByTagName(tag)[0];

const parsedParts = new WeakMap<ZipEntry[], Map<string, XmlElement | null>>();

/** A zip part parsed as XML, or null when the part is absent. */
export function zipXml(bytes: Uint8Array, entries: ZipEntry[], name: string): XmlElement | null {
	let cache = parsedParts.get(entries);
	if (!cache) { cache = new Map(); parsedParts.set(entries, cache); }
	if (cache.has(name)) return cache.get(name) ?? null;
	const text = readZipText(bytes, name, entries);
	const element = text === null ? null : parseXml(text);
	cache.set(name, element);
	return element;
}

export interface Relationship { target: string; type: string; external: boolean }

/** `<dir>/_rels/<file>.rels` for a part: rId → absolute in-zip target. */
export function relationships(bytes: Uint8Array, entries: ZipEntry[], part: string): Map<string, Relationship> {
	const dir = posix.dirname(part);
	const rels = zipXml(bytes, entries, posix.join(dir, "_rels", `${posix.basename(part)}.rels`));
	const map = new Map<string, Relationship>();
	if (!rels) return map;
	for (const rel of descendants(rels, "Relationship")) {
		const id = rel.getAttribute("Id"), target = rel.getAttribute("Target");
		if (!id || !target) continue;
		const external = rel.getAttribute("TargetMode") === "External";
		const resolved = external ? target : target.startsWith("/") ? target.slice(1) : posix.normalize(posix.join(dir, target));
		map.set(id, { target: resolved, type: rel.getAttribute("Type") ?? "", external });
	}
	return map;
}

/** Collects the text lines and the `[image N]` → in-zip path map. */
export class DocumentOutput {
	private readonly lines: string[] = [];
	readonly images = new Map<number, string>();
	private byPath = new Map<string, number>();
	private characters = 0;
	get length() { return this.lines.length; }

	push(...lines: string[]) {
		for (const line of lines) {
			this.characters += line.length + 1;
			if (this.characters > 2 * 1024 * 1024) throw new Error("The extracted document is too long. Split it into smaller files and try again.");
			this.lines.push(line);
		}
	}
	/** Blank line between blocks, never doubled. */
	gap() { if (this.lines.length && this.lines[this.lines.length - 1] !== "") this.push(""); }
	/** The placeholder for an embedded picture (one number per distinct part). */
	image(path: string): string {
		let index = this.byPath.get(path);
		if (index === undefined) {
			index = this.images.size + 1;
			this.byPath.set(path, index);
			this.images.set(index, path);
		}
		return `[image ${index}]`;
	}
	text(): string {
		while (this.lines.length && this.lines[this.lines.length - 1] === "") this.lines.pop();
		return this.lines.join("\n");
	}
}

/** A Markdown table; the first row is the header. Pipes and newlines escaped. */
export const MAX_TABLE_CELLS = 50_000;
export function markdownTable(rows: string[][]): string[] {
	const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
	if (!width) return [];
	if (rows.length * width > MAX_TABLE_CELLS) throw new Error("A document table is too large. Split it into smaller tables and try again.");
	const cell = (value: string | undefined) => (value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>").trim();
	const line = (row: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(row[i])).join(" | ")} |`;
	return [line(rows[0]!), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)];
}

export function boundedInteger(value: string | null | undefined, fallback: number, min: number, max: number): number {
	const number = value ? Number(value) : fallback;
	return Number.isInteger(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

/** Spreadsheet column index (0-based) ↔ letters. */
export function columnLetters(index: number): string {
	let letters = "";
	for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
	return letters;
}
export function columnIndex(letters: string): number {
	let n = 0;
	for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
	return n - 1;
}

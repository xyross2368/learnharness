import { crc32, inflateRawSync } from "node:zlib";

export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 4096;

export interface ZipEntry {
	name: string;
	size: number;
	compressedSize: number;
	directory: boolean;
	encrypted: boolean;
	flags: number;
	method: number;
	checksum: number;
	offset: number;
	directoryStart: number;
	nameBytes: Uint8Array;
}

const LOCAL_SIGNATURE = 0x04034b50;
const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const utf8 = new TextDecoder();
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export class ZipError extends Error {}

export function looksLikeZip(bytes: Uint8Array) {
	if (bytes.length < 4) return false;
	const signature = viewOf(bytes).getUint32(0, true);
	return signature === LOCAL_SIGNATURE || signature === END_SIGNATURE;
}

/** Read single-volume ZIP metadata. File contents are inflated only on request. */
export function listZip(bytes: Uint8Array): ZipEntry[] {
	if (bytes.length > MAX_ARCHIVE_BYTES) throw new ZipError("The ZIP exceeds the 64 MiB archive limit.");
	const view = viewOf(bytes);
	const u16 = (offset: number) => view.getUint16(offset, true);
	const u32 = (offset: number) => view.getUint32(offset, true);
	const lower = Math.max(0, bytes.length - 65_557);
	let end = bytes.length - 22;
	while (end >= lower && (u32(end) !== END_SIGNATURE || end + 22 + u16(end + 20) !== bytes.length)) end--;
	if (end < lower) throw new ZipError("ZIP central directory is missing.");
	const count = u16(end + 10), start = u32(end + 16);
	if (count > MAX_ENTRIES || u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== count || start + u32(end + 12) !== end) {
		throw new ZipError("Unsupported ZIP directory. Use a single-volume ZIP with at most 4,096 entries.");
	}
	const entries: ZipEntry[] = [];
	const names = new Set<string>();
	let offset = start;
	for (let index = 0; index < count; index++) {
		if (offset + 46 > end || u32(offset) !== CENTRAL_SIGNATURE) throw new ZipError("ZIP directory record is invalid.");
		const nameLength = u16(offset + 28), next = offset + 46 + nameLength + u16(offset + 30) + u16(offset + 32);
		const size = u32(offset + 24), compressedSize = u32(offset + 20), localOffset = u32(offset + 42);
		if (!nameLength || nameLength > 512 || next > end || u16(offset + 34) || [size, compressedSize, localOffset].includes(0xffffffff)) {
			throw new ZipError("ZIP member metadata is unsupported.");
		}
		const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
		const name = utf8.decode(nameBytes), flags = u16(offset + 8);
		if (names.has(name) || /[\u0000-\u001f\u007f]/u.test(name)) throw new ZipError("ZIP member names are invalid or duplicated.");
		names.add(name);
		entries.push({ name, nameBytes, flags, method: u16(offset + 10), checksum: u32(offset + 16), compressedSize, size,
			offset: localOffset, directoryStart: start, directory: name.endsWith("/"), encrypted: (flags & 1) !== 0 });
		offset = next;
	}
	if (offset !== end) throw new ZipError("ZIP directory size is inconsistent.");
	return entries;
}

export function readZipEntry(bytes: Uint8Array, name: string, entries = listZip(bytes)): Uint8Array | null {
	const wanted = name.replace(/\\/g, "/").replace(/^(\.\/|\/)+/, "");
	const entry = entries.find(candidate => candidate.name === wanted && !candidate.directory);
	if (!entry) return null;
	if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) throw new ZipError(`"${wanted}" is encrypted or uses unsupported compression.`);
	if (entry.size > MAX_ENTRY_BYTES) throw new ZipError(`"${wanted}" exceeds the 16 MiB uncompressed entry limit.`);
	const view = viewOf(bytes), { offset, directoryStart, nameBytes, method } = entry;
	if (offset + 30 + nameBytes.length > directoryStart || view.getUint32(offset, true) !== LOCAL_SIGNATURE
		|| view.getUint16(offset + 6, true) !== entry.flags || view.getUint16(offset + 8, true) !== method
		|| view.getUint16(offset + 26, true) !== nameBytes.length
		|| !nameBytes.every((value, index) => bytes[offset + 30 + index] === value)) throw new ZipError("ZIP member header is inconsistent.");
	const start = offset + 30 + nameBytes.length + view.getUint16(offset + 28, true), stop = start + entry.compressedSize;
	if (stop > directoryStart || (method === 0 && entry.size !== entry.compressedSize)) throw new ZipError("ZIP member size is inconsistent.");
	const compressed = bytes.subarray(start, stop);
	let result: Uint8Array;
	try { result = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.size) }); }
	catch { throw new ZipError(`Could not decompress "${wanted}".`); }
	if (result.length !== entry.size || crc32(result) !== entry.checksum) throw new ZipError(`"${wanted}" is corrupt.`);
	return result;
}

export function readZipText(bytes: Uint8Array, name: string, entries?: ZipEntry[]): string | null {
	const data = readZipEntry(bytes, name, entries);
	return data ? utf8.decode(data) : null;
}

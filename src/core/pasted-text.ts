export const MAX_PASTED_TEXT_ATTACHMENTS = 8;
export const MAX_PASTED_TEXT_BYTES = 256 * 1024;

export function shouldAttachPastedText(text: string): boolean {
	if (!text.trim()) return false;
	if ((text.match(/\r\n|[\r\n]/g)?.length ?? 0) >= 19) return true;
	if (text.length < 4_000) return false;
	let characters = 0;
	for (const _character of text) {
		if (++characters === 4_000) return true;
	}
	return false;
}

export function pastedTextFilename(index: number): string {
	return index === 0 ? "pasted-text.txt" : `pasted-text-${index + 1}.txt`;
}

export function validatePastedTextAttachments(value: unknown): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > MAX_PASTED_TEXT_ATTACHMENTS) {
		throw new Error(`Attach up to ${MAX_PASTED_TEXT_ATTACHMENTS} pasted text files per message.`);
	}
	const texts: string[] = [];
	let bytes = 0;
	const encoder = new TextEncoder();
	for (const text of value) {
		if (typeof text !== "string" || !text.trim()) throw new Error("Each pasted text attachment must contain text.");
		if (text.length > MAX_PASTED_TEXT_BYTES || (bytes += encoder.encode(text).byteLength) > MAX_PASTED_TEXT_BYTES) {
			throw new Error("Pasted text attachments can total up to 256 KiB per message.");
		}
		texts.push(text);
	}
	return texts;
}

export type PastedTextBlock = { type: "text"; text: string; lhPastedText: true };

export function isPastedTextBlock(block: unknown): block is PastedTextBlock {
	return !!block && typeof block === "object" && "type" in block && block.type === "text"
		&& "lhPastedText" in block && block.lhPastedText === true && "text" in block && typeof block.text === "string";
}

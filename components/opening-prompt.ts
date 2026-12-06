/**
 * Same-tab handover of a new session's full opening text. Never put the
 * message in the navigation URL: long query payloads can be rejected before
 * the chat page loads. Storage is required for automatic delivery, not an
 * optional best-effort side effect of navigating away from the source draft.
 */
import { validatePastedTextAttachments } from "@/src/core";
import { loadAttachmentDraft, saveAttachmentDraft } from "./attachment-draft-store";

export const OPENING_PROMPT_FAILURE = "Couldn’t open the session. Your message is still here. Try sending again.";

export interface OpeningPrompt {
	text: string;
	/** Written BEFORE sending. A later mount restores a draft, never reposts. */
	attempted: boolean;
	hasImages?: true;
	pastedText?: string[];
}

const keyFor = (id: string) => `lh.openingPrompt.${id}`;

// Only one opening navigation can own the tab. Hand off File references
// without serializing them into sessionStorage or keeping any preview URLs.
let openingImages: { id: string; files: readonly File[] } | undefined;

export async function stashOpeningImages(id: string, files: readonly File[]): Promise<void> {
	if (files.length) openingImages = { id, files };
	else if (openingImages?.id === id) openingImages = undefined;
	await saveAttachmentDraft(`opening:${id}`, [...files], []);
}

export function takeOpeningImages(id: string): readonly File[] {
	if (openingImages?.id !== id) return [];
	const { files } = openingImages;
	openingImages = undefined;
	return files;
}

export async function loadOpeningImages(id: string): Promise<readonly File[]> {
	const live = takeOpeningImages(id);
	return live.length ? live : (await loadAttachmentDraft(`opening:${id}`))?.files ?? [];
}

export function stashOpeningPrompt(id: string, text: string, attempted = false, hasImages = false, pastedText?: string[]): boolean {
	try {
		const attachments = validatePastedTextAttachments(pastedText);
		const value = JSON.stringify({ text, attempted, ...(hasImages ? { hasImages: true } : {}),
			...(attachments.length ? { pastedText: attachments } : {}) } satisfies OpeningPrompt);
		// Catch both the storage getter and its methods (quota/security errors).
		const storage = globalThis.sessionStorage;
		storage.setItem(keyFor(id), value);
		return storage.getItem(keyFor(id)) === value;
	} catch {
		return false;
	}
}

export function readOpeningPromptEntry(id: string): OpeningPrompt | undefined {
	try {
		const value = globalThis.sessionStorage.getItem(keyFor(id));
		if (!value) return undefined;
		try {
			const entry: unknown = JSON.parse(value);
			if (entry && typeof entry === "object" && "text" in entry && typeof entry.text === "string" &&
				"attempted" in entry && typeof entry.attempted === "boolean") {
				const hasImages = "hasImages" in entry && entry.hasImages === true;
				const pastedText = validatePastedTextAttachments("pastedText" in entry ? entry.pastedText : undefined);
				if (entry.text.length || hasImages || pastedText.length) return { text: entry.text, attempted: entry.attempted,
					...(hasImages ? { hasImages: true } : {}), ...(pastedText.length ? { pastedText } : {}) };
			}
		} catch { /* Old raw-text stashes have no proof that sending never began. */ }
		return { text: value, attempted: true };
	} catch {
		return undefined;
	}
}

export function readOpeningPrompt(id: string): string | undefined {
	return readOpeningPromptEntry(id)?.text;
}

export function clearOpeningPrompt(id: string): boolean {
	if (openingImages?.id === id) openingImages = undefined;
	void saveAttachmentDraft(`opening:${id}`, [], []);
	try {
		globalThis.sessionStorage.removeItem(keyFor(id));
		return true;
	} catch {
		// Canonical conversation/acknowledgment remains the truth. A later
		// mount with real conversation can try cleanup again; never crash it.
		return false;
	}
}

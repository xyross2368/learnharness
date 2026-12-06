/** Browser-local attachments, following the draft recovery workflow discussed in LearnHarness #762. */
import { MAX_COMPOSER_IMAGES, validatePastedTextAttachments } from "@/src/core";

interface AttachmentDraft {
	files: File[];
	pastedText: string[];
}

interface StoredDraft extends AttachmentDraft {
	size: number;
}

const STORE = "drafts";
const MAX_STORED_BYTES = 64 * 1024 * 1024;
let opening: Promise<IDBDatabase | null> | undefined;

function database() {
	if (typeof indexedDB === "undefined") return Promise.resolve(null);
	opening ??= new Promise<IDBDatabase | null>(resolve => {
		try {
			const request = indexedDB.open("lh-attachment-drafts", 1);
			request.onupgradeneeded = () => request.result.createObjectStore(STORE);
			request.onerror = request.onblocked = () => resolve(null);
			request.onsuccess = () => {
				const db = request.result;
				db.onversionchange = () => { db.close(); opening = undefined; };
				resolve(db);
			};
		} catch { resolve(null); }
	}).then(db => {
		if (!db) opening = undefined;
		return db;
	});
	return opening;
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, setResult: (value: T) => void) => void): Promise<T | undefined> {
	const db = await database();
	if (!db) return undefined;
	return new Promise(resolve => {
		try {
			let result: T | undefined;
			const tx = db.transaction(STORE, mode);
			tx.onabort = tx.onerror = () => resolve(undefined);
			tx.oncomplete = () => resolve(result);
			run(tx.objectStore(STORE), value => { result = value; });
		} catch { resolve(undefined); }
	});
}

export async function loadAttachmentDraft(key: string): Promise<AttachmentDraft | undefined> {
	const value = await transaction<StoredDraft>("readonly", (store, done) => {
		const request = store.get(key);
		request.onsuccess = () => done(request.result);
	});
	if (!value) return undefined;
	try {
		return { files: Array.isArray(value.files) ? value.files.filter(file => file instanceof File).slice(0, MAX_COMPOSER_IMAGES) : [],
			pastedText: validatePastedTextAttachments(value.pastedText) };
	} catch { return undefined; }
}

export async function saveAttachmentDraft(key: string, files: File[], pastedText: string[]): Promise<boolean> {
	if (!files.length && !pastedText.length) {
		await transaction("readwrite", store => { store.delete(key); });
		return true;
	}
	const size = files.reduce((bytes, file) => bytes + file.size, 0)
		+ new TextEncoder().encode(pastedText.join("\n")).byteLength;
	const result = await transaction<boolean>("readwrite", (store, done) => {
		let otherBytes = 0;
		const request = store.openCursor();
		request.onsuccess = () => {
			const cursor = request.result;
			if (cursor) {
				if (cursor.key !== key) otherBytes += (cursor.value as StoredDraft).size ?? 0;
				cursor.continue();
			} else if (size + otherBytes <= MAX_STORED_BYTES) {
				store.put({ files, pastedText, size } satisfies StoredDraft, key);
				done(true);
			} else {
				store.delete(key);
				done(false);
			}
		};
	});
	return result === true;
}

export function forgetChatAttachmentDraft(chatId: string) {
	void saveAttachmentDraft(`chat:${chatId}`, [], []);
	void saveAttachmentDraft(`opening:${chatId}`, [], []);
}

import { directoryReferencePath, quoteFilePath } from "@/src/core";

/** Only the desktop bridge can resolve a File's backing path. */
export function desktopFilePaths(transfer: DataTransfer, resolve: (file: File) => string, skipImages = false) {
	const items = Array.from(transfer.items ?? []).filter(item => item.kind === "file");
	const files = Array.from(transfer.files ?? []);
	const entries = files.length ? files.map((file, index) => ({ file, item: items[index] }))
		: items.map(item => ({ file: item.getAsFile(), item }));
	const paths = new Set<string>();
	let skipped = 0;
	for (const { file, item } of entries) {
		if (!file || (skipImages && (file.type || item?.type)?.startsWith("image/"))) continue;
		try {
			let directory = false;
			try { directory = item?.webkitGetAsEntry?.()?.isDirectory === true; }
			catch { /* The clipboard may provide a File without an entry. */ }
			const original = resolve(file);
			const path = directory ? directoryReferencePath(original) : original;
			quoteFilePath(path);
			paths.add(path);
		} catch { skipped++; }
	}
	return { paths: [...paths], skipped };
}

/** File managers can put local file URIs on the clipboard without a File object. */
export function localFileUriPaths(text: string): string[] {
	const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
	if (lines[0] === "x-special/nautilus-clipboard") lines.shift();
	if (lines[0] === "copy" || lines[0] === "cut") lines.shift();
	const result: string[] = [];
	for (const line of lines) {
		if (!line.startsWith("file://")) return [];
		try {
			const url = new URL(line);
			if ((url.hostname && url.hostname !== "localhost") || url.search || url.hash) return [];
			const pathname = decodeURIComponent(url.pathname);
			const path = /^\/[A-Za-z]:\//.test(pathname) ? pathname.slice(1).replaceAll("/", "\\") : pathname;
			quoteFilePath(path);
			result.push(path);
		} catch { return []; }
	}
	return [...new Set(result)];
}

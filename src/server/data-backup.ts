import { createReadStream } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { AUTH_FILE, PATHS } from "../../config.ts";

function isSecret(name: string): boolean {
	return /^(?:auth(?:\.json(?:\..*)?)?|\.env(?:\..*)?|credentials(?:\.json(?:\..*)?)?|chatgpt-credentials\.json(?:\..*)?)$/i.test(name)
		|| /\.(?:key|pem|pfx)$/i.test(name);
}

export function localDataBackup(root = PATHS.data, authFile = AUTH_FILE, date = new Date()): Response {
	const stamp = date.toISOString().replace(/[:.]/g, "-");
	const encoder = new TextEncoder();
	const iterator = entries();
	const body = new ReadableStream<Uint8Array>({
		async pull(controller) {
			try {
				const part = await iterator.next();
				if (part.done) controller.close();
				else controller.enqueue(encoder.encode(part.value));
			} catch (error) { controller.error(error); }
		},
		async cancel() { await iterator.return(undefined); },
	});
	return new Response(body, { headers: {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Disposition": `attachment; filename="LearnHarness-backup-${stamp}.json"`,
		"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
	} });

	async function* entries(): AsyncGenerator<string> {
		yield `{"format":"learnharness-backup","version":1,"createdAt":${JSON.stringify(date.toISOString())},"encoding":"base64","files":[`;
		const base = await realpath(/* turbopackIgnore: true */ root).catch(error => {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		});
		if (base) {
			const auth = await realpath(/* turbopackIgnore: true */ authFile).catch(() => path.resolve(/* turbopackIgnore: true */ authFile));
			let comma = "";
			for await (const entry of files(base, base, auth)) {
				const stream = createReadStream(/* turbopackIgnore: true */ entry, { encoding: "base64" });
				const relative = path.relative(base, entry).split(path.sep).join("/");
				yield `${comma}{"path":${JSON.stringify(relative)},"data":"`;
				try { for await (const chunk of stream) yield chunk; }
				finally { stream.destroy(); }
				yield '"}';
				comma = ",";
			}
		}
		yield "]}";
	}
}

async function* files(root: string, directory: string, auth: string): AsyncGenerator<string> {
	const children = await readdir(/* turbopackIgnore: true */ directory, { withFileTypes: true });
	for (const child of children) {
		if (child.isSymbolicLink() || isSecret(child.name)) continue;
		const name = path.join(/* turbopackIgnore: true */ directory, child.name);
		const actual = await realpath(/* turbopackIgnore: true */ name).catch(() => undefined);
		if (actual !== name || actual === auth || !actual.startsWith(`${root}${path.sep}`)) continue;
		if (child.isDirectory()) yield* files(root, actual, auth);
		else if (child.isFile()) yield actual;
	}
}

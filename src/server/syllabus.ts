import { randomUUID } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { nextWeakChapter, parseSyllabusTitles, SYLLABUS_STATUSES, type SyllabusChapter, type SyllabusStatus } from "../core/syllabus.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { learnerProfileStore } from "../store/learner-profile.ts";
import { readBoundedJson } from "./custom-provider-body.ts";
import { stores } from "./stores.ts";

const file = path.join(/* turbopackIgnore: true */ PATHS.data, "syllabus.json");

function readChapters(): SyllabusChapter[] {
	try { return (JSON.parse(readFileSync(/* turbopackIgnore: true */ file, "utf8")) as { chapters: SyllabusChapter[] }).chapters; }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}

function saveChapters(chapters: readonly SyllabusChapter[]) {
	mkdirSync(PATHS.data, { recursive: true });
	writeFileAtomicSync(file, JSON.stringify({ version: 1, chapters }, null, "\t") + "\n");
}

function view(chapters: readonly SyllabusChapter[]) {
	const misses = (() => { try { return learnerProfileStore.read().profile.recurringMistakes; } catch { return []; } })();
	return { chapters, nextId: nextWeakChapter(chapters, misses)?.id ?? null };
}

export async function syllabusRequest(request: Request): Promise<Response> {
	try {
		if (request.method === "GET") return Response.json(view(readChapters()), { headers: { "Cache-Control": "no-store" } });
		const body = await readBoundedJson(request, 96 * 1024) as Record<string, unknown> | null;
		const chapters = readChapters();
		if (body?.action === "add" && typeof body.text === "string") {
			const titles = parseSyllabusTitles(body.text, chapters);
			chapters.push(...titles.map(title => ({ id: randomUUID(), title, status: "not-started" as const, sessionIds: [] })));
			if (titles.length) saveChapters(chapters);
			return Response.json({ ...view(chapters), added: titles.length });
		}
		const chapter = chapters.find(entry => entry.id === body?.id);
		if (!chapter) return Response.json({ error: "Choose a chapter from the tracker." }, { status: 404 });
		if (body?.action === "status" && SYLLABUS_STATUSES.includes(body.status as SyllabusStatus)) {
			chapter.status = body.status as SyllabusStatus;
		} else if (body?.action === "link" && typeof body.chatId === "string" && /^[A-Za-z0-9_-]+$/.test(body.chatId) && stores.chatStore.getChat(body.chatId)) {
			if (!chapter.sessionIds.includes(body.chatId)) chapter.sessionIds.push(body.chatId);
		} else if (body?.action === "launch") {
			const chat = stores.chatStore.createChat(`Practice · ${chapter.title}`, "practice");
			chapter.sessionIds.push(chat.id);
			try { saveChapters(chapters); }
			catch { return Response.json({ error: "The Practice session was created, but its syllabus link could not be saved.", chatId: chat.id }, { status: 500 }); }
			return Response.json({ ...view(chapters), chatId: chat.id, prompt: `Give me a short Practice problem on ${chapter.title}. Let me work it out before revealing the solution.` });
		} else return Response.json({ error: "Choose a valid syllabus action." }, { status: 400 });
		saveChapters(chapters);
		return Response.json(view(chapters));
	} catch (error) {
		console.error("Syllabus update failed:", error);
		return Response.json({ error: "Could not read or update the syllabus." }, { status: 400 });
	}
}

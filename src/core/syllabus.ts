export const SYLLABUS_STATUSES = ["not-started", "learning", "practiced", "mastered"] as const;
export type SyllabusStatus = typeof SYLLABUS_STATUSES[number];

export interface SyllabusChapter {
	id: string;
	title: string;
	status: SyllabusStatus;
	sessionIds: string[];
}

export const MAX_SYLLABUS_CHAPTERS = 300;
const key = (title: string) => title.trim().replace(/\s+/g, " ").toLowerCase();

export function parseSyllabusTitles(text: string, chapters: readonly SyllabusChapter[]): string[] {
	const known = new Set(chapters.map(chapter => key(chapter.title)));
	const added: string[] = [];
	for (const line of text.split(/\r?\n/)) {
		const title = line.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)?(?:\[[ xX]\]\s+)?/, "").trim().slice(0, 150);
		if (!title || known.has(key(title))) continue;
		known.add(key(title));
		added.push(title);
	}
	return added.slice(0, Math.max(0, MAX_SYLLABUS_CHAPTERS - chapters.length));
}

export function nextWeakChapter(chapters: readonly SyllabusChapter[], misses: readonly { topic: string; count: number }[]): SyllabusChapter | undefined {
	let best: SyllabusChapter | undefined;
	let highest = -Infinity;
	for (const chapter of chapters) {
		if (chapter.status === "mastered") continue;
		const name = key(chapter.title);
		const evidence = misses.reduce((sum, miss) => {
			const topic = key(miss.topic);
			return topic && (name.includes(topic) || topic.includes(name)) ? sum + miss.count : sum;
		}, 0);
		const score = evidence * 4 + 2 - SYLLABUS_STATUSES.indexOf(chapter.status);
		if (score > highest) { highest = score; best = chapter; }
	}
	return best;
}

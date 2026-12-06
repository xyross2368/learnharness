export interface LearnerMistake {
	id: string;
	topic: string;
	pattern: string;
	hint: string;
	count: number;
	updatedAt: string;
}

export interface LearnerProfile {
	version: 1;
	goals: string[];
	stylePreferences: string[];
	recurringMistakes: LearnerMistake[];
	strengths: string[];
	updatedAt: string;
}

export interface LearnerMemoryView {
	profile: LearnerProfile;
	enabled: boolean;
}

export interface LearnerDistillation {
	goals: string[];
	stylePreferences: string[];
	recurringMistakes: Pick<LearnerMistake, "topic" | "pattern" | "hint">[];
	strengths: string[];
}

export const MAX_PROFILE_ITEMS = 24;
export const MAX_PROFILE_MISTAKES = 48;
export const LEARNER_PROFILE_PROMPT_CHARS = 4200;

const epoch = "1970-01-01T00:00:00.000Z";
const identity = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
const mistakeKey = (value: Pick<LearnerMistake, "topic" | "pattern">) => JSON.stringify([identity(value.topic), identity(value.pattern)]);

export function emptyLearnerProfile(): LearnerProfile {
	return { version: 1, goals: [], stylePreferences: [], recurringMistakes: [], strengths: [], updatedAt: epoch };
}

function object(raw: unknown): Record<string, unknown> {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Learner Memory is invalid.");
	return raw as Record<string, unknown>;
}

function text(raw: unknown, limit: number, optional = false): string {
	if (typeof raw !== "string" || raw.trim().length > limit || (!optional && !raw.trim())) {
		throw new Error(`Learner Memory entries must be at most ${limit} characters and required entries need text.`);
	}
	return raw.trim();
}

function textList(raw: unknown): string[] {
	if (!Array.isArray(raw) || raw.length > MAX_PROFILE_ITEMS) throw new Error(`Use up to ${MAX_PROFILE_ITEMS} entries per Learner Memory list.`);
	return uniqueText(raw.map(item => text(item, 240)));
}

function uniqueText(values: readonly string[]): string[] {
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const value of values) {
		const key = identity(value);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		unique.push(value);
	}
	return unique;
}

function date(raw: unknown): string {
	if (typeof raw !== "string" || Number.isNaN(Date.parse(raw))) throw new Error("Learner Memory has an invalid date.");
	return new Date(raw).toISOString();
}

function mistake(raw: unknown): Pick<LearnerMistake, "topic" | "pattern" | "hint"> {
	const item = object(raw);
	return { topic: text(item.topic, 100), pattern: text(item.pattern, 320), hint: text(item.hint, 320, true) };
}

export function parseLearnerProfile(raw: unknown): LearnerProfile {
	const profile = object(raw);
	if (profile.version !== 1) throw new Error("Learner Memory has an unsupported version.");
	if (!Array.isArray(profile.recurringMistakes) || profile.recurringMistakes.length > MAX_PROFILE_MISTAKES) {
		throw new Error(`Use up to ${MAX_PROFILE_MISTAKES} recurring mistakes.`);
	}
	const seen = new Set<string>();
	const recurringMistakes = profile.recurringMistakes.map((raw): LearnerMistake => {
		const item = object(raw);
		const id = text(item.id, 80);
		if (seen.has(id)) throw new Error("Learner Memory has duplicate mistake IDs.");
		seen.add(id);
		if (typeof item.count !== "number" || !Number.isSafeInteger(item.count) || item.count < 1 || item.count > 9999) {
			throw new Error("Mistake counts must be whole numbers from 1 to 9,999.");
		}
		return { id, ...mistake(item), count: item.count, updatedAt: date(item.updatedAt) };
	});
	return {
		version: 1, goals: textList(profile.goals), stylePreferences: textList(profile.stylePreferences),
		recurringMistakes, strengths: textList(profile.strengths), updatedAt: date(profile.updatedAt),
	};
}

export function parseLearnerDistillation(raw: unknown): LearnerDistillation {
	const item = object(raw);
	if (!Array.isArray(item.recurringMistakes) || item.recurringMistakes.length > MAX_PROFILE_ITEMS) {
		throw new Error("The model did not return a valid list of pattern observations.");
	}
	return {
		goals: textList(item.goals), stylePreferences: textList(item.stylePreferences),
		strengths: textList(item.strengths), recurringMistakes: item.recurringMistakes.map(mistake),
	};
}

export function mergeLearnerDistillation(
	profile: LearnerProfile, delta: LearnerDistillation, updatedAt: string, newId: () => string,
): LearnerProfile {
	const mistakes = new Map(profile.recurringMistakes.map(item => [mistakeKey(item), item]));
	const observed = new Set<string>();
	for (const entry of delta.recurringMistakes) {
		const key = mistakeKey(entry);
		if (observed.has(key)) continue;
		observed.add(key);
		const previous = mistakes.get(key);
		if (previous) {
			mistakes.set(key, { ...previous, hint: previous.hint || entry.hint, count: Math.min(9999, previous.count + 1), updatedAt });
		} else if (mistakes.size < MAX_PROFILE_MISTAKES) {
			mistakes.set(key, { ...entry, id: newId(), count: 1, updatedAt });
		}
	}
	const merge = (prior: string[], proposed: string[]) => uniqueText([...prior, ...proposed]).slice(0, MAX_PROFILE_ITEMS);
	return {
		version: 1, updatedAt, recurringMistakes: [...mistakes.values()],
		goals: merge(profile.goals, delta.goals),
		stylePreferences: merge(profile.stylePreferences, delta.stylePreferences),
		strengths: merge(profile.strengths, delta.strengths),
	};
}

export function learnerProfilePrompt(view: LearnerMemoryView): string {
	if (!view.enabled) return "";
	const profile = view.profile;
	const lead = "Learner Memory. Use this as learner-supplied preferences and past evidence. Recheck understanding in the current session.";
	const lines: string[] = [];
	let size = lead.length;
	const add = (label: string, value: unknown) => {
		const line = `${label}: ${JSON.stringify(value)}`;
		if (size + line.length + 1 > LEARNER_PROFILE_PROMPT_CHARS) return;
		lines.push(line);
		size += line.length + 1;
	};
	for (const goal of profile.goals.slice(0, 5)) add("Goal", goal);
	for (const style of profile.stylePreferences.slice(0, 5)) add("Teaching preference", style);
	for (const strength of profile.strengths.slice(0, 4)) add("Strength", strength);
	const mistakes = [...profile.recurringMistakes].sort((a, b) => b.count - a.count || b.updatedAt.localeCompare(a.updatedAt));
	for (const { topic, pattern, hint, count } of mistakes.slice(0, 8)) add("Prior mistake", { topic, pattern, hint, count });
	return lines.length ? [lead, ...lines].join("\n") : "";
}

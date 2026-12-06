import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { emptyLearnerProfile, parseLearnerProfile, type LearnerMemoryView } from "../core/learner-profile.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export interface StoredLearnerMemory extends LearnerMemoryView {
	/** Last observed transcript per chat. Repeated clicks do not add evidence. */
	distilled: Record<string, string>;
	/** Source ids from timed exams. A retry cannot count the same exam twice. */
	pacedExams?: string[];
}

const file = path.join(PATHS.data, "learner-profile.json");

export const learnerProfileStore = {
	read(): StoredLearnerMemory {
		let text: string;
		try {
			text = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return { profile: emptyLearnerProfile(), enabled: false, distilled: {} };
			throw error;
		}
		const raw = JSON.parse(text);
		const profile = parseLearnerProfile(raw);
		const distilled = Object.fromEntries(Object.entries(raw?.distilled ?? {}).filter(
			([chatId, fingerprint]) => /^[A-Za-z0-9_-]+$/.test(chatId) && typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint),
		)) as Record<string, string>;
		const pacedExams = Array.isArray(raw.pacedExams) ? raw.pacedExams.filter((id: unknown): id is string => typeof id === "string" && /^[a-f0-9-]{36}$/.test(id)).slice(-512) : undefined;
		return { profile, enabled: raw.enabled === true, distilled, pacedExams };
	},
	write(memory: StoredLearnerMemory): void {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const profile = parseLearnerProfile(memory.profile);
		writeFileAtomicSync(file, JSON.stringify({ ...profile, enabled: memory.enabled, distilled: memory.distilled, pacedExams: memory.pacedExams }, null, "\t") + "\n");
	},
};

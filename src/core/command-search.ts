export interface CommandSearchItem {
	id: string;
	kind: "chat" | "concept" | "formula";
	label: string;
	detail?: string;
	href: string;
}

const normalize = (text: string) => text.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function commandSearchRank(query: string, ...fields: string[]): number {
	const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
	if (!terms.length) return 0;
	const text = normalize(fields.join(" "));
	let score = 0;
	for (const term of terms) {
		const direct = text.indexOf(term);
		if (direct >= 0) { score += direct === 0 ? 12 : 8; continue; }
		let cursor = 0;
		for (const character of term) {
			const at = text.indexOf(character, cursor);
			if (at < 0) return -1;
			cursor = at + 1;
		}
		score += 1;
	}
	return score;
}

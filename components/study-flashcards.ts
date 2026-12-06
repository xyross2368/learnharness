export interface StudyFlashcard {
	key: string;
	name: string;
	question: string;
	answer: string;
}

interface Deck { id: string; name: string }
interface DeckState { decks: Deck[] }
const revisionDeck = "LearnHarness Revision";

async function flashcardCall<T>(operation: string, input: object = {}): Promise<T> {
	const response = await fetch("/api/plugins/flashcards/call", {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }),
	});
	const body = await response.json();
	if (!response.ok) throw new Error(body.error ?? "Could not save to Flashcards.");
	return body.result as T;
}

export async function sendStudyFlashcards(cards: readonly StudyFlashcard[]): Promise<number> {
	if (!cards.length) return 0;
	let state = await flashcardCall<DeckState>("get-state");
	let deck = state.decks.find(item => item.name === revisionDeck);
	if (!deck) {
		state = await flashcardCall<DeckState>("create-deck", { name: revisionDeck });
		deck = state.decks.find(item => item.name === revisionDeck);
	}
	if (!deck) throw new Error("Could not open the LearnHarness Revision deck.");
	for (const card of cards) {
		const { key, name, answer, question } = card;
		const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([key, deck.id, name, answer, question])));
		const requestId = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
		await flashcardCall("create-card", { deckId: deck.id, name, answer, question, requestId });
	}
	return cards.length;
}

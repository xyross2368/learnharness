import { composeConversationalTeaching, composeInstructions } from "../agent/teacher-agent.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { activeCompactionOf } from "../core/compaction.ts";
import { hasProbeDone, hasUnresolvedQuestion, newUserMessage } from "../core/native-messages.ts";
import { cleanForkContext, cleanFormula, MAX_PINNED_FORMULAS, sessionSummary } from "../core/session-summary.ts";
import { resolveConversationSpec } from "../core/settings-resolution.ts";
import { compactionInFlight, ensureCompacted } from "./compaction.ts";
import { learnerMemoryContext } from "./learner-profile.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

export async function updateFormulaPin(chatId: string, request: Request): Promise<Response> {
	const value = await request.json().catch(() => null) as { latex?: unknown; pinned?: unknown } | null;
	const latex = cleanFormula(value?.latex);
	if (!latex || typeof value?.pinned !== "boolean") return Response.json({ error: "Choose a formula to pin or unpin." }, { status: 400 });
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) return Response.json({ error: "Session not found." }, { status: 404 });
	const pins = new Set(chat.pinnedFormulas);
	if (value.pinned) {
		if (pins.size >= MAX_PINNED_FORMULAS && !pins.has(latex)) return Response.json({ error: "The formula sheet has reached its pin limit." }, { status: 409 });
		pins.add(latex);
	} else {
		pins.delete(latex);
	}
	const pinnedFormulas = [...pins];
	stores.chatStore.saveFormulaPins(chat, pinnedFormulas);
	return Response.json({ pinnedFormulas });
}

export function forkStudySession(chatId: string): Response {
	const original = stores.chatStore.getChat(chatId);
	if (!original) return Response.json({ error: "Session not found." }, { status: 404 });
	if (!original.messages.length) return Response.json({ error: "Add a study message before forking the session." }, { status: 400 });
	const summary = sessionSummary(original.messages, original.tree, original.pinnedFormulas);
	const next = stores.chatStore.createChat(`${original.title} · Fork`, original.kind === "practice" ? "practice" : undefined, original.teachingMode);
	if (original.settings) stores.chatStore.saveSettings(next.id, original.settings);
	stores.chatStore.saveMessages(next.id, [newUserMessage(cleanForkContext(original.messages, summary, original.title))]);
	return Response.json({ id: next.id, title: next.title });
}

export async function compactStudySession(chatId: string): Promise<Response> {
	const chat = stores.chatStore.getChat(chatId);
	if (!chat) return Response.json({ error: "Session not found." }, { status: 404 });
	if (isTurnRunning(chatId) || compactionInFlight(chatId) || hasUnresolvedQuestion(chat.messages)) {
		return Response.json({ error: "Finish the current response or question before compacting." }, { status: 409 });
	}
	const settings = effectiveSettings();
	const spec = resolveConversationSpec(chat.settings, settings.models.strong);
	if (!spec) return Response.json({ error: "Configure a model to compact this session." }, { status: 503 });
	let engine;
	try { engine = piEngineForSpec(spec, false, undefined, () => settings.models.strong?.cacheRetention); }
	catch { return Response.json({ error: "The session model is unavailable." }, { status: 503 }); }
	const conversational = chat.kind !== "practice" && chat.teachingMode === "conversational";
	const instructions = conversational ? composeConversationalTeaching() : composeInstructions(chat.kind === "practice" ? "practice" : "teacher");
	const previous = activeCompactionOf(chat.messages)?.id;
	await ensureCompacted({
		force: true, chatStore: stores.chatStore, engine, modelId: `${spec.provider}:${spec.id}`,
		kind: chat.kind === "practice" ? "practice" : conversational || hasProbeDone(chat.messages) ? "teach" : "probe",
		thresholdTokens: settings.compaction.thresholdTokens,
		includeReasoning: settings.compaction.includeReasoning,
		systemPromptTokens: Math.ceil((instructions.length + learnerMemoryContext().length) / 4),
		canStart: () => !isTurnRunning(chatId),
	}, chatId);
	const current = stores.chatStore.getChat(chatId);
	const changed = current && activeCompactionOf(current.messages)?.id !== previous;
	return Response.json({ compacted: Boolean(changed) });
}

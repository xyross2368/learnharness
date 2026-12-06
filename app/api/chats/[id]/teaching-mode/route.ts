import { hasUnresolvedQuestion } from "@/src/core";
import { compactionInFlight, getChat, isTurnRunning, stores } from "@/src/server";

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = await request.json().catch((): null => null) as { mode?: unknown } | null;
	const mode = body?.mode;
	if (mode !== "guided" && mode !== "conversational") {
		return Response.json({ error: "Choose Guided or Conversational Teaching." }, { status: 400 });
	}
	const chat = getChat(id);
	if (!chat) return Response.json({ error: "Session not found." }, { status: 404 });
	if (chat.kind === "practice") return Response.json({ error: "Teaching mode applies to Teaching sessions." }, { status: 400 });
	if ((chat.teachingMode ?? "guided") === mode) return Response.json({ mode });
	if (isTurnRunning(id) || compactionInFlight(id) || hasUnresolvedQuestion(chat.messages)) {
		return Response.json({ error: "Finish the current response or question before switching teaching mode." }, { status: 409 });
	}
	stores.chatStore.saveTeachingMode(chat, mode);
	return Response.json({ mode });
}

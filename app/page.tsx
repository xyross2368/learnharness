import { Home } from "@/components/home";
import { GraphConceptDialog } from "@/components/graph-concept-dialog";
import { readSettingsRecord, stores } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";

// Dynamic: the configured state is server-rendered into the page (the
// setup CTA's truth on the first frame), and every navigation re-reads
// the record (dynamic routes aren't cached client-side).
export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ concept?: string }> }) {
	// First-run gate (model-slots wave): chats cannot start until the user
	// has picked all three slots — the dock shows the CTA while the raw
	// record's models section lacks any slot pin.
	const record = readSettingsRecord();
	// GRAPH RENDERING (owner, 2026-10-06): off = the home's main view is
	// the chains view. Resolved through the one core resolver (missing
	// section / absent key → factory default on); re-read per navigation.
	const rendering = resolveSettings(record ?? null).graph.rendering;
	const { concept: id } = await searchParams;
	const concept = id ? stores.graphStore.readNodes().find(node => node.id === id) : undefined;
	const sources = concept ? new Set(concept.provenance.map(entry => entry.chatId)) : undefined;
	const sessions = sources ? stores.chatStore.listChats().filter(chat => sources.has(chat.id)).slice(0, 8).map(({ id, title }) => ({ id, title })) : [];
	return <>
		<Home initialConfigured={slotsConfigured(record?.models)} rendering={rendering} />
		{concept && <GraphConceptDialog key={concept.id} concept={concept} sessions={sessions} />}
	</>;
}

"use client";

import { useRouter } from "next/navigation";
import { XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { HostMarkdown } from "@/components/host-markdown";
import { Button } from "@/components/ui/button";
import { propositionSessionHref, type GraphNode } from "@/src/core";

export function GraphConceptDialog({ concept, sessions }: {
	concept: Pick<GraphNode, "name" | "statement" | "provenance">;
	sessions: { id: string; title: string }[];
}) {
	const router = useRouter();
	const close = () => router.replace("/");
	return <HostDialog open onClose={() => { close(); return "closed"; }} aria-label="Knowledge Graph concept"
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-black/45 p-4" }}
		frame={<section className="max-h-[82dvh] w-full max-w-xl overflow-y-auto rounded-xl border bg-card p-5 text-card-foreground shadow-xl" />}>
		<header className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">{concept.name}</h2>
			<Button type="button" variant="ghost" size="icon" aria-label="Close concept" onClick={close}><XIcon className="size-4" /></Button>
		</header>
		<HostMarkdown text={concept.statement} />
		{sessions.length > 0 && <ul className="mt-4 space-y-1 border-t pt-3 text-sm">
			{sessions.map(session => <li key={session.id}><Button type="button" variant="link" className="h-auto px-0 text-left"
				onClick={() => router.push(propositionSessionHref(concept, session.id))}>{session.title}</Button></li>)}
		</ul>}
	</HostDialog>;
}

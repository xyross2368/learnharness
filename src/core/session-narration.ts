import { readContentSpans } from "./content-reader.ts";
import { failedOutputCallIds, userFacingTextOf, type LhMessage } from "./native-messages.ts";

export function latestNarration(messages: readonly LhMessage[]): { id: string; chunks: string[] } | undefined {
	const failed = failedOutputCallIds(messages);
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index]!;
		if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
		const text = userFacingTextOf(message.content, failed).join("\n");
		const spoken = readContentSpans(text).map(span => {
			if (span.kind === "code") return " ";
			if (span.kind === "math") return ` ${span.body.replace(/\\([A-Za-z]+)|[{}_^]/g, (_, command) => ` ${command ?? ""} `)} `;
			return span.raw.replace(/!?\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[*#`_]/g, "");
		}).join("").replace(/\s+/g, " ").trim().slice(0, 12_000);
		if (!spoken) continue;
		const chunks = spoken.match(/.{1,220}(?:\s|$)|.{1,220}/g) ?? [];
		return { id: message.id, chunks: chunks.map(chunk => chunk.trim()).filter(Boolean) };
	}
}

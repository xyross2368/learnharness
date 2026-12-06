"use client";

import { useState } from "react";
import { BrainIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import { useSettingsDialog } from "@/components/settings/settings-dialog";

export function LearnerMemoryAction({ chatId, disabled }: { chatId: string; disabled: boolean }) {
	const { open } = useSettingsDialog();
	const [pending, setPending] = useState(false);
	const [learned, setLearned] = useState(false);
	const [error, setError] = useState("");

	const learn = async () => {
		if (disabled || pending) return;
		setPending(true);
		setLearned(false);
		setError("");
		try {
			const response = await fetch("/api/learner-profile", {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId }),
			});
			if (!response.ok) {
				const result = await response.json().catch(() => null) as { error?: string } | null;
				throw new Error(result?.error ?? "Could not learn patterns from this chat.");
			}
			setLearned(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not learn patterns from this chat.");
		} finally {
			setPending(false);
		}
	};

	return <>
		<Hint label="Learn patterns from this chat" side="bottom">
			<Button type="button" variant="ghost" size="icon" className="lh-no-drag size-7 shrink-0"
				aria-label="Learn patterns from this chat" disabled={disabled || pending} aria-busy={pending}
				onClick={() => void learn()}>
				<BrainIcon className="size-4" aria-hidden="true" />
			</Button>
		</Hint>
		{learned && <Button type="button" size="sm" variant="ghost" className="lh-no-drag h-7" onClick={() => open("learner-memory")}>Review learned patterns</Button>}
		{error && <span role="alert" title={error} className="max-w-36 truncate text-xs text-error">{error}</span>}
	</>;
}

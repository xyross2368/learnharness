"use client";

import { Button } from "@/components/ui/button";
import type { TeachingMode } from "@/src/core";

export function TeachingModeSwitch({ mode, onChange, disabled, busyReason }: {
	mode: TeachingMode;
	onChange: (mode: TeachingMode) => void;
	disabled?: boolean;
	busyReason?: string;
}) {
	const active = mode === "conversational";
	return <Button
		type="button"
		size="sm"
		variant={active ? "secondary" : "outline"}
		data-testid="teaching-mode-toggle"
		aria-pressed={active}
		disabled={disabled}
		title={busyReason ?? "Toggle Conversational Teaching"}
		className="lh-no-drag h-7 shrink-0 px-2"
		onClick={() => onChange(active ? "guided" : "conversational")}
	>
		Conversational Teaching
	</Button>;
}

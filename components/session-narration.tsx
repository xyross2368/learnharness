"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SquareIcon, Volume2Icon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { latestNarration, type LhMessage } from "@/src/core";

export function SessionNarration({ messages, busy }: { messages: readonly LhMessage[]; busy: boolean }) {
	const [supported, setSupported] = useState(false);
	const [on, setOn] = useState(false);
	const [speaking, setSpeaking] = useState(false);
	const [error, setError] = useState("");
	const played = useRef<string | undefined>(undefined);
	const run = useRef(0);
	const ownsSpeech = useRef(false);
	const latest = useMemo(() => !busy ? latestNarration(messages) : undefined, [busy, messages]);
	useEffect(() => {
		setSupported(typeof SpeechSynthesisUtterance !== "undefined" && !!window.speechSynthesis);
		return () => {
			run.current++;
			if (ownsSpeech.current) window.speechSynthesis.cancel();
			ownsSpeech.current = false;
		};
	}, []);

	const play = useCallback((message: NonNullable<ReturnType<typeof latestNarration>>) => {
		const voice = window.speechSynthesis.getVoices().find(item => item.localService && item.lang.slice(0, 2) === navigator.language.slice(0, 2));
		const id = ++run.current;
		if (ownsSpeech.current) window.speechSynthesis.cancel();
		played.current = message.id;
		ownsSpeech.current = true;
		setSpeaking(true);
		setError("");
		function speak(index: number) {
			if (run.current !== id) return;
			const text = message.chunks[index];
			if (!text) { ownsSpeech.current = false; setSpeaking(false); return; }
			const utterance = new SpeechSynthesisUtterance(text);
			if (voice) utterance.voice = voice;
			utterance.onend = () => speak(index + 1);
			utterance.onerror = () => {
				if (run.current !== id) return;
				ownsSpeech.current = false;
				setSpeaking(false);
				setOn(false);
				setError("Read-aloud is unavailable with the current system voice.");
			};
			window.speechSynthesis.speak(utterance);
		}
		speak(0);
	}, []);

	useEffect(() => {
		if (on && latest && latest.id !== played.current) play(latest);
	}, [latest, on, play]);

	function stop() {
		run.current++;
		if (ownsSpeech.current) window.speechSynthesis.cancel();
		ownsSpeech.current = false;
		played.current = undefined;
		setOn(false);
		setSpeaking(false);
	}
	if (!supported) return null;
	return <div className="flex shrink-0 items-center gap-0.5">
		<Hint label={on ? "Turn off read-aloud" : "Turn on read-aloud"} side="bottom">
			<button type="button" aria-label="Read aloud" aria-pressed={on} onClick={() => {
				if (on) stop();
				else { setOn(true); if (latest) play(latest); }
			}} className="rounded-md p-1.5 text-muted-foreground hover:bg-accent aria-pressed:text-primary">
				<Volume2Icon className="size-4" aria-hidden />
			</button>
		</Hint>
		{speaking && <button type="button" aria-label="Stop read-aloud" title="Stop read-aloud" onClick={stop}
			className="rounded-md p-1.5 text-muted-foreground hover:bg-accent"><SquareIcon className="size-3" aria-hidden /></button>}
		{error && <span role="status" className="sr-only">{error}</span>}
	</div>;
}

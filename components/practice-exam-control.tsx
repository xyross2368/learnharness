"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FlagIcon, TimerIcon, XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import { Hint } from "@/components/ui/hint";
import {
	examRemaining, examRows, formatPracticeDuration, messageAnchorId, practiceHistory, PRACTICE_EXAM_LENGTHS, PRACTICE_PACING_TARGETS,
	type LhMessage, type PracticeExam, type PracticeExamLength, type PracticePacingTarget,
} from "@/src/core";

export function PracticeExamControl({ chatId, title, initialExam, messages, busy }: {
	chatId: string;
	title: string;
	initialExam?: PracticeExam;
	messages: readonly LhMessage[];
	busy: boolean;
}) {
	const router = useRouter();
	const [exam, setExam] = useState(initialExam);
	const [open, setOpen] = useState(false);
	const [now, setNow] = useState<number>();
	const [minutes, setMinutes] = useState<PracticeExamLength>(30);
	const [target, setTarget] = useState<PracticePacingTarget>(3);
	const [showSetup, setShowSetup] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const inFlight = useRef(false);
	const finishRequested = useRef<string | undefined>(undefined);
	const history = useMemo(() => exam ? practiceHistory(messages) : [], [exam, messages]);
	const remaining = exam && now !== undefined ? examRemaining(exam, now) : undefined;
	const ended = remaining === 0;
	const rows = exam && now !== undefined ? examRows(exam, history, now, title) : [];
	const active = rows.findLast(row => row.status === "active");
	const request = useCallback(async (action: Record<string, unknown>, quiet = false) => {
		if (inFlight.current) return;
		inFlight.current = true;
		setPending(true);
		setError("");
		try {
			const response = await fetch(`/api/chats/${chatId}/practice-exam`, {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
			});
			const data = await response.json();
			if (!response.ok) throw new Error(data.error ?? "Could not update Practice pacing.");
			setExam(data.exam as PracticeExam);
			setNow(Date.now());
			setShowSetup(false);
		} catch (error) { if (!quiet) setError(error instanceof Error ? error.message : "Could not update Practice pacing."); }
		finally { inFlight.current = false; setPending(false); }
	}, [chatId]);

	useEffect(() => {
		if (!exam) return;
		setNow(Date.now());
		if (exam.stoppedAt !== undefined) return;
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [exam]);
	useEffect(() => {
		if (!exam || !ended || exam.memoryLogged || busy || finishRequested.current === exam.id) return;
		finishRequested.current = exam.id;
		void request({ action: "finish", examId: exam.id }, true);
	}, [busy, ended, exam, request]);

	const close = () => setOpen(false);
	const flag = (id: string, flagged: boolean) => { if (exam) void request({ action: "flag", examId: exam.id, problemId: id, flagged }); };
	const label = !exam ? "Practice exam pacing" : ended ? "Practice pacing review" : "Practice exam time remaining";
	return <>
		<Hint label={label} side="bottom">
			<button type="button" aria-label={label} onClick={() => setOpen(true)}
				className="flex shrink-0 items-center gap-1 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground">
				<TimerIcon className="size-4" aria-hidden />
				{remaining !== undefined && remaining > 0 && <span className="font-mono text-xs tabular-nums" role="timer">{formatPracticeDuration(remaining)}</span>}
			</button>
		</Hint>
		{active && <Hint label={active.flagged ? "Remove current question flag" : "Flag current question"} side="bottom">
			<button type="button" aria-label="Flag current question" aria-pressed={active.flagged} disabled={pending}
				onClick={() => flag(active.id, !active.flagged)} className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-accent aria-pressed:text-primary">
				<FlagIcon className="size-4" aria-hidden />
			</button>
		</Hint>}
		<HostDialog open={open} onClose={() => { close(); return "closed"; }} aria-label="Practice exam pacing"
			backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-black/45 p-4" }}
			frame={<section className="flex max-h-[85dvh] w-full max-w-lg flex-col rounded-xl border bg-card p-4 text-card-foreground shadow-xl" />}>
			<header className="mb-3 flex items-center justify-between">
				<h2 className="text-lg font-semibold">Practice exam pacing</h2>
				<Button type="button" size="icon" variant="ghost" aria-label="Close pacing" onClick={close}><XIcon className="size-4" /></Button>
			</header>
			{error && <p role="alert" className="mb-2 text-sm text-error">{error}</p>}
			{!exam || showSetup ? <div className="space-y-3 text-sm">
				<fieldset><legend className="mb-2 font-medium">Exam length</legend><div className="flex flex-wrap gap-2">
					{PRACTICE_EXAM_LENGTHS.map(length => <Button key={length} type="button" size="sm" variant={minutes === length ? "default" : "outline"}
						aria-pressed={minutes === length} onClick={() => setMinutes(length)}>{length} min</Button>)}
				</div></fieldset>
				<label className="flex items-center gap-2">Target per question <select className="rounded-md border bg-background p-1.5" value={target}
					onChange={event => setTarget(Number(event.target.value) as PracticePacingTarget)}>
					{PRACTICE_PACING_TARGETS.map(value => <option key={value} value={value}>{value} min</option>)}
				</select></label>
				<p className="text-muted-foreground">Slow and missed topics are saved to Learner Memory when the exam ends.</p>
				<Button type="button" size="sm" disabled={pending} onClick={() => void request({ action: "start", minutes, targetMinutes: target })}>Start exam</Button>
			</div> : <>
				<div className="mb-3 flex items-center justify-between gap-2 border-b pb-3 text-sm">
					<span>{ended ? "Exam finished" : `${formatPracticeDuration(remaining ?? 0)} remaining`} · {exam.targetMinutes} min per question</span>
					{ended ? <Button type="button" size="sm" variant="outline" onClick={() => setShowSetup(true)}>New exam</Button>
						: <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => void request({ action: "finish", examId: exam.id })}>End exam</Button>}
				</div>
				<div className="min-h-0 overflow-y-auto text-sm">
					{!rows.length && <p className="text-muted-foreground">Questions appear as they are posed.</p>}
					<ul className="space-y-2">
						{rows.map(row => <li key={row.id} className="flex items-start gap-2 rounded-md border p-2">
							<div className="min-w-0 flex-1"><button type="button" className="line-clamp-2 text-left hover:underline"
								onClick={() => { close(); router.push(`/chat/${chatId}#${messageAnchorId(row.messageId)}`); }}>{row.prompt}</button>
								<p className="text-xs text-muted-foreground">{formatPracticeDuration(row.elapsedMs)} · {row.status === "partial" ? "partly correct" : row.status}{row.slow ? " · over target" : ""}</p>
							</div>
							<Button type="button" size="icon" variant="ghost" aria-label="Flag for review" aria-pressed={row.flagged} disabled={pending}
								onClick={() => flag(row.id, !row.flagged)}><FlagIcon className={row.flagged ? "size-4 text-primary" : "size-4"} aria-hidden /></Button>
						</li>)}
					</ul>
				</div>
			</>}
		</HostDialog>
	</>;
}

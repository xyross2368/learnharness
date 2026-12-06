"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_PROFILE_MISTAKES, type LearnerMemoryView, type LearnerMistake, type LearnerProfile } from "@/src/core";
import { SettingsSection } from "./controls";

const listFields = [
	["goals", "Study goals"],
	["stylePreferences", "Teaching preferences"],
	["strengths", "Strengths"],
] as const;

export function LearnerMemorySection() {
	const [memory, setMemory] = useState<LearnerMemoryView | null>(null);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [saved, setSaved] = useState(false);
	const [loadVersion, setLoadVersion] = useState(0);

	useEffect(() => {
		const controller = new AbortController();
		setLoading(true);
		setError("");
		void fetch("/api/learner-profile", { signal: controller.signal })
			.then(async response => {
				if (!response.ok) throw new Error("Could not load Learner Memory.");
				return await response.json() as LearnerMemoryView;
			})
			.then(result => { if (!controller.signal.aborted) { setMemory(result); setSaved(false); } })
			.catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load Learner Memory."); })
			.finally(() => { if (!controller.signal.aborted) setLoading(false); });
		return () => controller.abort();
	}, [loadVersion]);

	const editProfile = (edit: (profile: LearnerProfile) => LearnerProfile) => {
		setMemory(previous => previous ? { ...previous, profile: edit(previous.profile) } : previous);
		setSaved(false);
	};
	const updateMistake = (id: string, patch: Partial<Pick<LearnerMistake, "topic" | "pattern" | "hint" | "count">>) => {
		const updatedAt = new Date().toISOString();
		editProfile(profile => ({ ...profile, recurringMistakes: profile.recurringMistakes.map(
			item => item.id === id ? { ...item, ...patch, updatedAt } : item,
		) }));
	};
	const addMistake = () => {
		const item = { id: globalThis.crypto.randomUUID(), topic: "", pattern: "", hint: "", count: 1, updatedAt: new Date().toISOString() };
		editProfile(profile => ({ ...profile, recurringMistakes: [...profile.recurringMistakes, item] }));
	};
	const save = async () => {
		if (!memory || saving) return;
		const profile = { ...memory.profile };
		for (const [key] of listFields) profile[key] = profile[key].map(text => text.trim()).filter(Boolean);
		setSaving(true);
		setSaved(false);
		setError("");
		try {
			const response = await fetch("/api/learner-profile", {
				method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ profile, enabled: memory.enabled }),
			});
			const result = await response.json();
			if (!response.ok) throw new Error(result.error ?? "Could not save Learner Memory.");
			setMemory(result);
			setSaved(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save Learner Memory.");
		} finally {
			setSaving(false);
		}
	};

	return <SettingsSection title="Learner Memory">
		{loading && <p role="status" className="text-sm text-muted-foreground">Loading Learner Memory…</p>}
		{error && <div className="flex flex-wrap items-center gap-2">
			<p role="alert" className="text-sm text-error">{error}</p>
			<Button type="button" size="sm" variant="ghost" onClick={() => setLoadVersion(version => version + 1)} disabled={loading || saving}>Reload</Button>
		</div>}
		{memory && !loading && <form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-5">
			<fieldset disabled={saving} className="min-w-0 space-y-4">
				<label className="flex items-start gap-2 text-sm">
					<input type="checkbox" className="mt-1 accent-current" checked={memory.enabled} onChange={event => {
						const enabled = event.target.checked;
						setMemory(current => current ? { ...current, enabled } : current);
						setSaved(false);
					}} />
					<span>
						<span className="block font-medium">Use Learner Memory in prompts</span>
						<span className="block text-muted-foreground">Include a short profile with Teaching and Practice messages sent to your configured model.</span>
					</span>
				</label>
				{listFields.map(([key, label]) => <label key={key} className="block text-sm">
					<span className="mb-1 block font-medium">{label}</span>
					<textarea aria-label={label} value={memory.profile[key].join("\n")} rows={3} placeholder="One entry per line"
						className="block min-h-16 w-full rounded-md border bg-background px-2.5 py-2 outline-none focus-visible:ring-1 focus-visible:ring-ring"
						onChange={event => {
							const lines = event.target.value.split(/\r?\n/);
							editProfile(profile => ({ ...profile, [key]: lines }));
						}}
					/>
				</label>)}
				<div className="space-y-3">
					<div className="flex items-center justify-between gap-2">
						<h3 className="text-sm font-medium">Recurring mistakes</h3>
						<Button type="button" size="sm" variant="outline" disabled={memory.profile.recurringMistakes.length >= MAX_PROFILE_MISTAKES} onClick={addMistake}>Add mistake</Button>
					</div>
					{memory.profile.recurringMistakes.map((item, index) => <div key={item.id} className="space-y-2 rounded-lg border p-3">
						<div className="flex items-end gap-2">
							<label className="min-w-0 flex-1 text-sm">Topic
								<Input value={item.topic} maxLength={100} required onChange={event => updateMistake(item.id, { topic: event.target.value })} />
							</label>
							<label className="w-20 text-sm">Count
								<Input type="number" min={1} max={9999} value={item.count} required
									onChange={event => updateMistake(item.id, { count: Number(event.target.value) || 1 })} />
							</label>
							<Button type="button" size="sm" variant="ghost" aria-label={`Remove mistake ${index + 1}`}
								onClick={() => editProfile(profile => ({ ...profile, recurringMistakes: profile.recurringMistakes.filter(mistake => mistake.id !== item.id) }))}>
								Remove
							</Button>
						</div>
						<label className="block text-sm">Pattern
							<Input value={item.pattern} maxLength={320} required onChange={event => updateMistake(item.id, { pattern: event.target.value })} />
						</label>
						<label className="block text-sm">Hint
							<Input value={item.hint} maxLength={320} onChange={event => updateMistake(item.id, { hint: event.target.value })} />
						</label>
					</div>)}
				</div>
			</fieldset>
			<div className="flex items-center gap-3">
				<Button type="submit" data-testid="save-learner-memory" disabled={saving}>{saving ? "Saving…" : "Save Learner Memory"}</Button>
				{saved && <span role="status" className="text-sm text-muted-foreground">Learner Memory saved</span>}
			</div>
		</form>}
	</SettingsSection>;
}

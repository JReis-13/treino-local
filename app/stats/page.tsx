"use client";

import Link from "next/link";
import { ExerciseLoadRecords } from "@/components/exercise-load-records";
import { useMemo, useState } from "react";
import { useApp } from "@/components/app-provider";
import { filteredEntries, loadProgression, statsOverview, type StatsRange } from "@/lib/training/statistics";
import { durationMinutes, formatLocalDate, localDateString } from "@/lib/dates";
import type { TrainingData } from "@/types/training";
import type { StatsEntry } from "@/lib/training/statistics";

function selectProgression(data: TrainingData, entries: StatsEntry[], exerciseIds: string[], requested: string) {
  if (!exerciseIds.length) return null;
  const byPlan = new Map<string, StatsEntry[]>();
  for (const entry of entries) {
    const planEntries = byPlan.get(entry.planId);
    if (planEntries) planEntries.push(entry);
    else byPlan.set(entry.planId, [entry]);
  }
  const resolve = (id: string) => {
    const [planId, blockId] = id.split("|");
    return { id, progression: loadProgression(byPlan.get(planId) ?? [], blockId, data, planId) };
  };
  if (exerciseIds.includes(requested)) return resolve(requested);
  let first: ReturnType<typeof resolve> | undefined;
  let firstWithHistory: ReturnType<typeof resolve> | undefined;
  for (const id of exerciseIds) {
    const result = resolve(id);
    if (result.progression.points.length) return result;
    first ??= result;
    if (result.progression.history.length) firstWithHistory ??= result;
  }
  return firstWithHistory ?? first ?? null;
}

function Trend({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return <p className="quiet-note">A trend appears after two recorded values.</p>;
  const low = Math.min(...values), high = Math.max(...values), spread = Math.max(1, high - low);
  const points = values.map((value, index) => `${12 + index * 276 / (values.length - 1)},${102 - (value - low) / spread * 82}`).join(" ");
  return <svg className="stats-trend" viewBox="0 0 300 116" role="img" aria-label={label}><polyline points={points} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export default function StatsPage() {
  const { data } = useApp();
  const [planId, setPlanId] = useState("active");
  const [workoutId, setWorkoutId] = useState("all");
  const [range, setRange] = useState<StatsRange>("all");
  const [exerciseId, setExerciseId] = useState("");
  const selectedPlan = planId === "active" ? data?.activePlanId ?? "all" : planId;
  const today = localDateString();
  const entries = useMemo(() => data ? filteredEntries(data, selectedPlan, workoutId, range, today) : [],
    [data, selectedPlan, workoutId, range, today]);
  const exercises = useMemo(() => {
    const names = new Map(data?.plans.map(plan => [plan.id, plan.name]));
    return new Map(entries.flatMap(entry => entry.session?.workoutSnapshot.blocks
      .filter(block => block.kind === "exercise")
      .map(block => [`${entry.planId}|${block.id}`, selectedPlan === "all" ?
        `${block.name} · ${names.get(entry.planId) ?? "Removed plan"}` : block.name] as const) ?? []));
  }, [data, entries, selectedPlan]);
  const selection = useMemo(() => data ? selectProgression(data, entries, [...exercises.keys()], exerciseId) : null,
    [data, entries, exercises, exerciseId]);
  if (!data) return <div className="loading">Loading statistics…</div>;
  const overview = statsOverview(entries, range, today);
  const workouts = data.plans.filter((plan) => selectedPlan === "all" || plan.id === selectedPlan)
    .flatMap((plan) => plan.workouts.map((workout) => [`${plan.id}|${workout.id}`,
      selectedPlan === "all" ? `${workout.title} · ${plan.name}` : workout.title] as const));
  const chosenExercise = selection?.id;
  const progression = selection?.progression ?? { points: [], mixedUnits: false, history: [], nonNumericCount: 0, historyReason: "NO_HISTORY" };
  const firstLoad = progression.points[0]?.amount;
  const latestLoad = progression.points.at(-1)?.amount;
  const loadChange = firstLoad !== undefined && latestLoad !== undefined ? Math.round((latestLoad - firstLoad) * 10) / 10 : undefined;
  const percentChange = firstLoad && loadChange !== undefined ? Math.round(loadChange / firstLoad * 100) : undefined;
  const durations = entries.flatMap((entry) => entry.session ? [durationMinutes(entry.session.startedAt, entry.session.completedAt)] : [])
    .filter((value): value is number => value !== null).reverse();
  const distribution = workouts.map(([id, label]) => ({ id, label,
    count: entries.filter((entry) => `${entry.planId}|${entry.workoutId}` === id).length })).filter((item) => item.count);
  return <div className="page-stack stats-page"><div className="page-heading"><p className="eyebrow">LOCAL RECORDS</p><h1>Statistics<span className="dot-accent">.</span></h1><p>Your recorded workouts on this device.</p></div>
    <div className="stats-filters"><label className="date-field"><span>PLAN</span><select value={planId} onChange={(event) => { setPlanId(event.target.value); setWorkoutId("all"); setExerciseId(""); }}><option value="active">Current plan</option><option value="all">All plans</option>{data.plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}</select></label><label className="date-field"><span>RANGE</span><select value={range} onChange={(event) => setRange(event.target.value as StatsRange)}><option value="4w">4 weeks</option><option value="3m">3 months</option><option value="6m">6 months</option><option value="all">All time</option></select></label></div>
    <div className="stats-metrics"><div className="mini-panel"><small>COMPLETED SESSIONS</small><strong>{overview.workouts}</strong></div><div className="mini-panel"><small>AVG DURATION</small><strong>{overview.averageDuration ?? "—"}{overview.averageDuration !== null ? " min" : ""}</strong></div><div className="mini-panel"><small>PER WEEK</small><strong>{overview.perWeek}</strong></div></div>
    <p className="quiet-note stats-context">{overview.durationSample} timed session{overview.durationSample === 1 ? "" : "s"} · {overview.exercisesCompleted} exercise block{overview.exercisesCompleted === 1 ? "" : "s"} completed. Imported dates have no duration or load.</p>
    <details className="stats-more-filter"><summary>{workoutId === "all" ? "All workouts" : workouts.find(([id]) => id === workoutId)?.[1] ?? "Workout"} · change filter</summary><label className="date-field"><span>WORKOUT</span><select value={workoutId} onChange={(event) => { setWorkoutId(event.target.value); setExerciseId(""); }}><option value="all">All workouts</option>{workouts.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label></details>
    <section className="review-card"><h2>Workout duration</h2><p className="quiet-note">{overview.durationSample ? `${overview.durationSample} timed sessions${overview.shortest !== null ? ` · ${overview.shortest}–${overview.longest} min` : ""}` : "No recorded duration in this period."}</p>{overview.durationSample > 0 && <Trend values={durations} label="Workout duration trend in minutes" />}</section>
    <section className="review-card"><h2>Load progression</h2>{exercises.size ? <><label className="date-field"><span>EXERCISE</span><select value={chosenExercise} onChange={(event) => setExerciseId(event.target.value)}>{Array.from(exercises, ([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>{progression.mixedUnits ? <p className="quiet-note">Recorded units differ; no numeric trend is shown.</p> : progression.points.length ? <><Trend values={progression.points.map((point) => point.amount)} label="Recorded load progression" /><div className="load-summary-grid"><div><small>FIRST</small><strong>{progression.points[0].amount}{progression.points[0].unit}</strong></div><div><small>LATEST</small><strong>{progression.points.at(-1)!.amount}{progression.points[0].unit}</strong></div><div><small>HIGHEST</small><strong>{Math.max(...progression.points.map((point) => point.amount))}{progression.points[0].unit}</strong></div></div>{progression.points.length > 1 && loadChange !== undefined && <p className="quiet-note">Recorded change: {loadChange >= 0 ? "+" : ""}{loadChange}{progression.points[0].unit}{percentChange !== undefined ? ` (${percentChange >= 0 ? "+" : ""}${percentChange}%)` : ""}.</p>}<div className="stats-points">{progression.points.slice(-5).reverse().map((point, index) => <span key={`${point.completedAt}-${index}`}>{formatLocalDate(point.date)} · {point.amount}{point.unit}</span>)}</div></> : !progression.history.length ? <p className="quiet-note">No recorded loads for this exercise in this period.</p> : null}{progression.nonNumericCount > 0 && <p className="quiet-note">Loads were recorded as expressions that are not numerically comparable. They are preserved below exactly as recorded.</p>}{(progression.nonNumericCount > 0 || progression.mixedUnits) && <><p className="quiet-note">Recent recorded loads · Open a session for details.</p><ExerciseLoadRecords history={progression.history.slice(0, 5)} /></>}{!progression.history.length && progression.historyReason !== "NO_HISTORY" && <p className="quiet-note">Older records cannot be safely assigned to this exercise. <Link href="/history/" className="inline-action">Review local History →</Link></p>}</> : <p className="quiet-note">Complete a workout with a load to see progression.</p>}</section>
    <section className="review-card"><h2>Workout mix</h2>{distribution.length ? distribution.map((item) => <div className="stats-distribution" key={item.id}><span>{item.label}</span><strong>{item.count}</strong></div>) : <p className="quiet-note">No workouts in this period.</p>}</section>
  </div>;
}

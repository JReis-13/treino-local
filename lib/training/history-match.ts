import type { LegacyCompletion, TrainingData, TrainingPlanRecord, TrainingSession } from "@/types/training";

const occurrenceKey = (workoutId: string, date: string) => JSON.stringify([workoutId, date]);

/** Prepare the lookup once when reconciling a batch of imported dates. */
export function createLocalSessionMatcher(data: TrainingData) {
  const sessionsByPlan = new Map<string, Map<string, TrainingSession[]>>();
  for (const session of data.sessions) {
    if (session.status !== "completed" || session.sourceReconciliation === "removed" || !session.localDate) continue;
    let occurrences = sessionsByPlan.get(session.planId);
    if (!occurrences) sessionsByPlan.set(session.planId, occurrences = new Map());
    const key = occurrenceKey(session.workoutId, session.localDate);
    const sessions = occurrences.get(key);
    if (sessions) sessions.push(session);
    else occurrences.set(key, [session]);
  }

  const countsByPlan = new Map<TrainingPlanRecord, Map<string, number>>();
  return (plan: TrainingPlanRecord, legacy: LegacyCompletion): TrainingSession | undefined => {
    const key = occurrenceKey(legacy.workoutId, legacy.date);
    const candidates = sessionsByPlan.get(plan.id)?.get(key);
    if (!candidates) return undefined;
    return candidates.find(session => {
      if (session.completionReceipt) return session.completionReceipt.slot === legacy.sourceSlot;
      if (session.syncStatus !== "synced") return false;
      if (plan.source.kind !== "google") return true;
      if (session.duplicateDateAllowed) return false;
      let counts = countsByPlan.get(plan);
      if (!counts) {
        counts = new Map();
        for (const item of plan.legacyCompletions) {
          const itemKey = occurrenceKey(item.workoutId, item.date);
          counts.set(itemKey, (counts.get(itemKey) ?? 0) + 1);
        }
        countsByPlan.set(plan, counts);
      }
      return counts.get(key) === 1;
    });
  };
}

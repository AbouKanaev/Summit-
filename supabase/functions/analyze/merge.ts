type Criteria = { hydration: number; acne: number; texture: number; pores: number; dark_circles: number };
type Result = { score: number; criteria: Criteria } & Record<string, unknown>;

export const CONSISTENCY_THRESHOLD = 15; // score delta (vs previous) that triggers a second-pass consistency check

export function needsSecondPass(newScore: number, previousScore: number | null): boolean {
  if (previousScore === null) return false;
  return Math.abs(newScore - previousScore) > CONSISTENCY_THRESHOLD;
}

// Average the two passes for the numbers (stability), keep the narrative from the
// pass whose overall score ended up closest to the merged score.
export function mergeResults(a: Result, b: Result): Result {
  const keys = Object.keys(a.criteria) as (keyof Criteria)[];
  const criteria = Object.fromEntries(keys.map((k) => [k, Math.round((a.criteria[k] + b.criteria[k]) / 2)])) as Criteria;
  const score = Math.round((a.score + b.score) / 2);
  const narrative = Math.abs(b.score - score) < Math.abs(a.score - score) ? b : a;
  return { ...narrative, score, criteria };
}

// The facts behind the pull-request verdict (docs/stories/pr-evals.md, Epic 2): Safe to merge, Hold or Skipped, and
// what triggered the run. The PR comment and Ship both read these, through the glossary, so the two never disagree.
import { compareRuns, evaluateGates, type Comparison } from "./compare.ts";
import { readSkips } from "./ci_history.ts";
import { triggersOf } from "./ci_trigger.ts";
import { gateOf, noiseCheck, readCalibration } from "./ci_calibrate.ts";
import type { Files } from "./server/overview.ts";

type Obj = Record<string, unknown>;
export type Decision = "safe" | "hold" | "skipped";

/** One suite judged on its own run, for a first run with nothing to compare against: only the gates that need no pair. */
export interface AbsoluteGate { name: string; kind: string; rate: number; ci: { low: number; high: number } | null; n_tasks: number; gate: Obj | null; passed: boolean; reasons: string[]; drop_unchecked: boolean }
export function absoluteGates(f: Files, run: Obj, suites?: string[]): AbsoluteGate[] {
  return Object.entries((run.suites as Record<string, Obj>) ?? {}).filter(([name]) => !suites?.length || suites.includes(name)).map(([name, s]) => {
    const g = gateOf(f, name); const has = Object.keys(g).length > 0; const rate = Number(s.pass_rate); const reasons: string[] = [];
    if (g.min_pass_rate !== undefined && rate < Number(g.min_pass_rate)) reasons.push(`pass rate ${rate}% is below the ${g.min_pass_rate}% gate`);
    const ci = s.ci as Obj | undefined;
    return { name, kind: String(f.suites.find((x) => x.name === name)?.kind ?? name), rate, ci: ci ? { low: Number(ci.low), high: Number(ci.high) } : null, n_tasks: Number(s.n_tasks ?? 0), gate: has ? g : null,
      passed: reasons.length === 0 || Boolean(g.report_only), reasons: g.report_only && reasons.length ? reasons.map((r) => `${r} (report only)`) : reasons, drop_unchecked: g.max_drop_pts !== undefined && !g.report_only };
  });
}

export interface Verdict { decision: "safe" | "hold"; failing: string[]; comparison?: Comparison; absolute?: AbsoluteGate[] }
/** The verdict for run B: against base A when there is one, else on the gates a single run can check. */
export function verdictFor(evalsDir: string, f: Files, runId: string, baseId?: string, suites?: string[]): Verdict {
  if (baseId) {
    const c = compareRuns(evalsDir, baseId, runId); const g = evaluateGates(c);
    const failing = c.suites.filter((s) => s.gate_result && !s.gate_result.passed).map((s) => s.name);
    return { decision: g.passed ? "safe" : "hold", failing, comparison: c };
  }
  const run = f.runs.find((r) => r.run_id === runId); if (!run) throw new Error(`no run ${runId} under runs/`);
  const absolute = absoluteGates(f, run, suites);
  const failing = absolute.filter((s) => !s.passed).map((s) => s.name);
  return { decision: failing.length ? "hold" : "safe", failing, absolute };
}

/** The glossary's `pr` source: the decision and the trigger as facts, for a run (with its base) or for a skipped commit. */
export function prFacts(evalsDir: string, ctx: Record<string, string>, f: Files): Obj | null {
  const paths = triggersOf(f.config).ai_paths;
  if (ctx.skip) {
    const s = [...readSkips(evalsDir)].reverse().find((x) => x.commit === ctx.skip || String(x.pr) === ctx.skip); if (!s) return null;
    return { decision: "skipped", trigger: "skipped", ai_paths_count: paths.length, skip_files: s.files.length, failing: "", failing_count: 0, base_exists: false, base_run: null, unfiltered: false, paths_shown: "", paths_more: 0, paths_total: 0, by: null, via: null, branch: s.branch ?? null, run_id: null, pr: s.pr ?? null };
  }
  const run = ctx.run ? f.runs.find((r) => r.run_id === ctx.run) : f.runs[f.runs.length - 1]; if (!run) return null;
  const base = ctx.base && f.runs.some((r) => r.run_id === ctx.base) ? ctx.base : undefined;
  let v: Verdict; try { v = verdictFor(evalsDir, f, String(run.run_id), base); } catch { return null; }
  const t = (run.trigger as Obj | undefined) ?? {}; const touched = ((t.paths as string[] | undefined) ?? []).map(String);
  return {
    decision: v.decision, failing: v.failing.join(", "), failing_count: v.failing.length, base_exists: Boolean(base), base_run: base ?? null, run_id: run.run_id,
    trigger: t.kind ?? "none", unfiltered: t.kind === "paths" && touched.length === 0, paths_shown: touched.slice(0, 3).join(", "), paths_more: Math.max(0, touched.length - 3), paths_total: touched.length,
    by: t.by ?? null, via: t.via ?? null, branch: run.branch ?? null, ai_paths_count: paths.length, skip_files: 0, pr: t.pr ?? null,
  };
}
export function prContexts(evalsDir: string, f: Files): Record<string, string>[] {
  return [...f.runs.filter((r) => r.trigger).map((r) => ({ run: String(r.run_id), ...((r.trigger as Obj).base ? { base: String((r.trigger as Obj).base) } : {}) })), ...readSkips(evalsDir).map((s) => ({ skip: s.commit }))];
}

/** The glossary's `noise` source: one gated suite against the noise floor. */
export function noiseFacts(evalsDir: string, ctx: Record<string, string>, f: Files): Obj | null {
  if (!f.suites.some((s) => s.name === ctx.suite)) return null;
  const cal = readCalibration(evalsDir); const n = noiseCheck(cal, f, ctx.suite!); const s = cal?.suites[ctx.suite!];
  const why: Record<string, string> = { model_changed: "the agent's model changed", command_changed: "the agent's command changed", tasks_changed: "the suite's task count changed by more than a fifth", too_old: "it is more than two months old" };
  return { suite: ctx.suite, state: n.state, detectable_drop: n.detectable_drop_pts ?? null, max_drop: n.max_drop_pts ?? null, has_drop_gate: n.max_drop_pts !== undefined, stale_why: n.reason ? why[n.reason] ?? n.reason : null, trials_for_gate: n.trials_for_gate ?? null, trials: s?.trials ?? null, repeats: cal?.repeats ?? null, measured_at: cal?.measured_at?.slice(0, 10) ?? null };
}
export function noiseContexts(f: Files): Record<string, string>[] {
  return f.suites.map((s) => String(s.name)).filter((n) => { const g = gateOf(f, n); return !g.report_only && (g.min_pass_rate !== undefined || g.max_drop_pts !== undefined); }).map((suite) => ({ suite }));
}
/** The glossary term that says what triggered a run. */
export const triggerTerm = (kind: unknown): string | undefined => ({ paths: "ai_paths", request: "run_by_request", nightly: "nightly_run", push: "always_on" } as Record<string, string>)[String(kind)];
/** The glossary term that names the decision. */
export const decisionTerm = (d: Decision): string => ({ safe: "safe_to_merge", hold: "hold", skipped: "skipped_run" })[d];

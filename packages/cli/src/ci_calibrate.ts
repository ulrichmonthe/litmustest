// The noise floor (docs/stories/pr-evals.md, Epic 3): run each gated suite a few times on one unchanged commit, measure
// how far it moves by chance, and propose gate settings a comparison can actually tell apart from that chance.
// `litmustest ci calibrate` is the only writer of evals/ci/calibration.json; the server may only mark it stale.
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { run as runSuites, type RunOptions, type RunResult } from "./run.ts";
import { SchemaSet } from "./schemas.ts";
import { pairedDelta } from "./stats.ts";
import { loadFiles, type Files } from "./server/overview.ts";
import type { App } from "./server/app.ts";

type Obj = Record<string, unknown>;
export const STALE_AFTER_DAYS = 60;
export const TASK_CHANGE_SHARE = 0.2;
export const calibrationPath = (evalsDir: string) => join(evalsDir, "ci", "calibration.json");

export interface NoiseSuite { pass_rates: number[]; spread_pts: number; noise_pts?: number; detectable_drop_pts: number; n_tasks: number; trials: number; flaky?: string[]; cost_usd?: number; duration_s?: number; trials_for_gate?: number }
export interface Calibration { measured_at: string; commit: string; agent_command?: string; agent_model?: string | null; repeats: number; status: "measured" | "stale"; stale_reason?: StaleReason; suites: Record<string, NoiseSuite>; estimate?: { cost_usd: number; duration_s: number } }
export type StaleReason = "model_changed" | "command_changed" | "tasks_changed" | "too_old";

export function readCalibration(evalsDir: string): Calibration | undefined {
  const p = calibrationPath(evalsDir); if (!existsSync(p)) return undefined;
  try { return JSON.parse(readFileSync(p, "utf8")) as Calibration; } catch { return undefined; }
}

/** The suites a gate protects: a min_pass_rate or a max_drop_pts that is not report only. */
export function gateOf(f: Files, suite: string): Obj { return ((f.suites.find((s) => s.name === suite)?.gate as Obj | undefined) ?? ((f.config.gates as Record<string, Obj> | undefined)?.[suite]) ?? {}); }
export function gatedSuites(f: Files): string[] {
  return f.suites.map((s) => String(s.name)).filter((n) => { const g = gateOf(f, n); return !g.report_only && (g.min_pass_rate !== undefined || g.max_drop_pts !== undefined); });
}
const suiteTaskCount = (f: Files, suite: string) => f.tasks.filter((t) => t.suite === suite).length;

/** Whether the measurement still describes the suites as they are: the agent, its model, the task counts and its age. */
export function noiseStatus(cal: Calibration, f: Files, now = new Date()): { status: "measured" | "stale"; reason?: StaleReason } {
  if (cal.status === "stale") return { status: "stale", reason: cal.stale_reason };
  const r = staleReason(cal, f); if (r) return { status: "stale", reason: r };
  if (now.getTime() - Date.parse(cal.measured_at) > STALE_AFTER_DAYS * 86_400_000) return { status: "stale", reason: "too_old" };
  return { status: "measured" };
}
/** What a change to the files makes stale (age aside, which needs no write to be true). */
function staleReason(cal: Calibration, f: Files): StaleReason | undefined {
  const agent = (f.config.agent as Obj | undefined) ?? {};
  if (cal.agent_model !== undefined && (agent.model ?? null) !== (cal.agent_model ?? null)) return "model_changed";
  if (cal.agent_command !== undefined && agent.command !== cal.agent_command) return "command_changed";
  for (const [name, s] of Object.entries(cal.suites)) { const now = suiteTaskCount(f, name); if (s.n_tasks && Math.abs(now - s.n_tasks) / s.n_tasks > TASK_CHANGE_SHARE) return "tasks_changed"; }
  return undefined;
}
/**
 * The server's one write to calibration.json: after a save changes the agent, its model or a suite, mark a measured
 * calibration stale, the way a judge's is marked when its prompt changes. Returns the file and its old text when it wrote.
 */
export function markNoiseStale(evalsDir: string): { abs: string; rel: string; before: string } | undefined {
  const p = calibrationPath(evalsDir); if (!existsSync(p)) return undefined;
  const before = readFileSync(p, "utf8"); let cal: Calibration; try { cal = JSON.parse(before) as Calibration; } catch { return undefined; }
  if (cal.status === "stale") return undefined;
  const reason = staleReason(cal, loadFiles(evalsDir)); if (!reason) return undefined;
  writeFileSync(p, JSON.stringify({ ...cal, status: "stale", stale_reason: reason }, null, 2) + "\n");
  return { abs: p, rel: "ci/calibration.json", before };
}

/** For one suite's gate: is it set below what the suite can measure? The comment and Ship both print this. */
export interface NoiseCheck { state: "not_measured" | "stale" | "tight" | "ok"; detectable_drop_pts?: number; max_drop_pts?: number; reason?: StaleReason; trials_for_gate?: number }
export function noiseCheck(cal: Calibration | undefined, f: Files, suite: string, now = new Date()): NoiseCheck {
  const g = gateOf(f, suite); const max = g.max_drop_pts !== undefined ? Number(g.max_drop_pts) : undefined;
  const s = cal?.suites[suite]; if (!cal || !s) return { state: "not_measured", max_drop_pts: max };
  const st = noiseStatus(cal, f, now);
  if (st.status === "stale") return { state: "stale", reason: st.reason, detectable_drop_pts: s.detectable_drop_pts, max_drop_pts: max };
  if (max !== undefined && max < s.detectable_drop_pts) return { state: "tight", detectable_drop_pts: s.detectable_drop_pts, max_drop_pts: max, trials_for_gate: trialsFor(s, max) };
  return { state: "ok", detectable_drop_pts: s.detectable_drop_pts, max_drop_pts: max };
}
/** The interval narrows with the square root of the trials: trials per task estimated to bring the detectable drop to `target`. */
export const trialsFor = (s: NoiseSuite, target: number) => Math.ceil(s.trials * (s.detectable_drop_pts / Math.max(target, 0.5)) ** 2);

// ---- measuring
const trialsOf = (run: Obj, task: string): boolean[] => ((((run.tasks as Record<string, Obj>)?.[task]?.trials as Obj[]) ?? []).filter((t) => !t.infra_error)).map((t) => Boolean(t.pass));
const seconds = (r: Obj) => Math.max(0, (Date.parse(String(r.finished_at ?? r.started_at)) - Date.parse(String(r.started_at))) / 1000);

/** The numbers for one suite from repeats of it on one commit. */
export function measureSuite(runs: Obj[], f: Files, suite: string): NoiseSuite {
  const quarantine = new Set(((f.suites.find((s) => s.name === suite)?.quarantine as string[] | undefined) ?? []).map(String));
  const all = Object.keys((runs[0]!.tasks as Record<string, Obj>) ?? {}).filter((t) => (runs[0]!.tasks as Record<string, Obj>)[t]!.suite === suite);
  const ids = all.filter((t) => !quarantine.has(t));
  const rates = runs.map((r) => Number(((r.suites as Record<string, Obj>)?.[suite]?.pass_rate) ?? 0));
  let half = 0, noise = 0;
  for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
    const d = pairedDelta(ids.map((t) => trialsOf(runs[i]!, t)), ids.map((t) => trialsOf(runs[j]!, t)), 1000, 1 + i * 31 + j);
    half = Math.max(half, (d.ci.high - d.ci.low) / 2); noise = Math.max(noise, Math.abs(d.delta));
  }
  const flaky = all.filter((t) => { const xs = runs.flatMap((r) => trialsOf(r, t)); return xs.some(Boolean) && xs.some((x) => !x); });
  const trials = Math.max(1, ...runs.map((r) => Number(((r.suites as Record<string, Obj>)?.[suite]?.k) ?? r.trials ?? 1)));
  const cost = runs.reduce((a, r) => a + Object.values((r.tasks as Record<string, Obj>) ?? {}).filter((t) => t.suite === suite).flatMap((t) => (t.trials as Obj[]) ?? []).reduce((b, t) => b + Number(t.cost_usd ?? 0), 0), 0) / runs.length;
  const share = runs.reduce((a, r) => { const ts = Object.values((r.tasks as Record<string, Obj>) ?? {}); const mine = ts.filter((t) => t.suite === suite).flatMap((t) => (t.trials as Obj[]) ?? []).length; const total = ts.flatMap((t) => (t.trials as Obj[]) ?? []).length; return a + (total ? (seconds(r) * mine) / total : 0); }, 0) / runs.length;
  const out: NoiseSuite = { pass_rates: rates, spread_pts: +(Math.max(...rates) - Math.min(...rates)).toFixed(1), noise_pts: +noise.toFixed(1), detectable_drop_pts: Math.max(1, Math.ceil(half)), n_tasks: suiteTaskCount(f, suite), trials, cost_usd: +cost.toFixed(4), duration_s: Math.round(share) };
  if (flaky.length) out.flaky = flaky;
  const max = gateOf(f, suite).max_drop_pts; if (max !== undefined && Number(max) < out.detectable_drop_pts) out.trials_for_gate = trialsFor(out, Number(max));
  return out;
}

export interface CalibrateNoiseOptions extends Omit<RunOptions, "suites" | "runId" | "trigger"> { suites?: string[]; repeats?: number; run?: (o: RunOptions) => Promise<RunResult>; onRepeat?: (i: number, of: number) => void }
export interface CalibrateNoiseResult { calibration: Calibration; path: string; warnings: string[] }

/** Run the suites `repeats` times on this commit and write the noise floor. The repeats are not kept as runs. */
export async function calibrateNoise(o: CalibrateNoiseOptions): Promise<CalibrateNoiseResult> {
  const f = loadFiles(o.evalsDir); const repeats = o.repeats ?? 3;
  if (repeats < 2) throw new Error("--repeats must be 2 or more: one run says nothing about chance");
  const suites = o.suites?.length ? o.suites : gatedSuites(f);
  if (!suites.length) throw new Error("no gated suites: give --suite, or add a gate under gates in litmustest.yaml");
  for (const s of suites) if (!f.suites.some((x) => x.name === s)) throw new Error(`no suite '${s}' under suites/`);
  const exec = o.run ?? runSuites; const now = o.now ?? new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "").replace("T", "_").toLowerCase();
  const runs: Obj[] = []; const warnings: string[] = [];
  for (let i = 1; i <= repeats; i++) {
    o.onRepeat?.(i, repeats);
    const r = await exec({ ...o, suites, runId: `noise_${stamp}_${i}`, now: new Date(now.getTime() + i) });
    runs.push(r.summary); warnings.push(...r.warnings.map((w) => `repeat ${i}: ${w}`));
    rmSync(r.path, { force: true }); // a repeat is a measurement, not a run anyone should compare against
  }
  const commits = new Set(runs.map((r) => String(r.commit))); if (commits.size > 1) throw new Error(`the commit changed between repeats (${[...commits].join(", ")}); measure on one unchanged commit`);
  const agent = (f.config.agent as Obj | undefined) ?? {};
  const cal: Calibration = { measured_at: now.toISOString().replace(/\.\d{3}Z$/, "Z"), commit: String(runs[0]!.commit), ...(agent.command ? { agent_command: String(agent.command) } : {}), agent_model: agent.model ? String(agent.model) : null, repeats, status: "measured", suites: {} };
  for (const s of suites) cal.suites[s] = measureSuite(runs, f, s);
  cal.estimate = { cost_usd: +(runs.reduce((a, r) => a + Number(r.cost_usd ?? 0), 0) / runs.length).toFixed(4), duration_s: Math.round(runs.reduce((a, r) => a + seconds(r), 0) / runs.length) };
  const errs = new SchemaSet().check("ci_calibration", cal); if (errs.length) throw new Error(`calibration would not validate: ${errs.join("; ")}`);
  const path = calibrationPath(o.evalsDir); mkdirSync(join(o.evalsDir, "ci"), { recursive: true });
  writeFileSync(path, JSON.stringify(cal, null, 2) + "\n");
  return { calibration: cal, path, warnings };
}

// ---- proposing gate settings
export interface GateProposal { suite: string; file: string; change: "max_drop_pts" | "quarantine"; from: unknown; to: unknown; why: string }
/**
 * What the measurement suggests: raise a drop gate that is tighter than the suite can measure to its detectable drop,
 * and put tasks that flipped with nothing changed on the suite's quarantine list. Suites without a drop gate get none:
 * adding a new way to fail is a person's call, so those are only reported.
 */
export function gateProposals(evalsDir: string, cal: Calibration): { proposals: GateProposal[]; notes: string[]; items: { path: string; data: unknown }[] } {
  const f = loadFiles(evalsDir); const proposals: GateProposal[] = []; const notes: string[] = [];
  const suiteData = new Map<string, Obj>(); const config = structuredClone(f.config) as Obj; let configChanged = false;
  for (const [name, s] of Object.entries(cal.suites)) {
    const file = f.suites.find((x) => x.name === name); if (!file) continue;
    const own = file.gate as Obj | undefined; const g = gateOf(f, name);
    const max = g.max_drop_pts !== undefined ? Number(g.max_drop_pts) : undefined;
    if (max === undefined) notes.push(`${name}: no drop gate. If you add one, set max_drop_pts to ${s.detectable_drop_pts} or more.`);
    else if (max < s.detectable_drop_pts) {
      const why = `a drop under ${s.detectable_drop_pts} points may be chance at ${s.trials} trials per task; about ${trialsFor(s, max)} trials per task would make ${max} points measurable instead`;
      if (own?.max_drop_pts !== undefined) { const d = suiteData.get(name) ?? structuredClone(file); (d.gate as Obj).max_drop_pts = s.detectable_drop_pts; suiteData.set(name, d); proposals.push({ suite: name, file: `suites/${name}.yaml`, change: "max_drop_pts", from: max, to: s.detectable_drop_pts, why }); }
      else { ((config.gates as Record<string, Obj>)[name] as Obj).max_drop_pts = s.detectable_drop_pts; configChanged = true; proposals.push({ suite: name, file: "litmustest.yaml", change: "max_drop_pts", from: max, to: s.detectable_drop_pts, why }); }
    }
    const have = new Set(((file.quarantine as string[] | undefined) ?? []).map(String)); const add = (s.flaky ?? []).filter((t) => !have.has(t));
    if (add.length) { const d = suiteData.get(name) ?? structuredClone(file); d.quarantine = [...have, ...add]; suiteData.set(name, d); proposals.push({ suite: name, file: `suites/${name}.yaml`, change: "quarantine", from: [...have], to: [...have, ...add], why: `${add.length} task${add.length > 1 ? "s" : ""} passed and failed across ${cal.repeats} unchanged runs` }); }
  }
  const items = [...[...suiteData.entries()].map(([n, d]) => ({ path: `suites/${n}.yaml`, data: d })), ...(configChanged ? [{ path: "litmustest.yaml", data: config }] : [])];
  return { proposals, notes, items };
}
export function applyGateProposals(app: App, cal: Calibration): { proposals: GateProposal[]; notes: string[]; status: number; problems?: unknown } {
  const p = gateProposals(app.evalsDir, cal);
  if (!p.items.length) return { ...p, status: 200 };
  const r = app.putFiles(p.items);
  return { proposals: p.proposals, notes: p.notes, status: r.status, ...(r.status !== 200 ? { problems: (r.body as Obj).problems ?? (r.body as Obj).message } : {}) };
}

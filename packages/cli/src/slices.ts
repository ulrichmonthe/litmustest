// Worst slices (docs/stories/next-design.md §6): pass rates by persona, scenario, tag, suite and failure mode, from fields
// that already exist. Small slices are not ranked, and a drop between two runs is called real only after correcting for
// how many slices were compared (Holm), so a long list does not turn chance into findings.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mulberry32, wilson } from "./stats.ts";
import { loadFiles, type Files } from "./server/overview.ts";

type Obj = Record<string, unknown>;
export const MIN_TRIALS = 10;
/** A change is only tested on a slice of three tasks or more: a bootstrap over two tasks cannot see its own uncertainty. */
export const MIN_TASKS = 3;
export const MAX_VALUES = 12;

export interface Slice { key: string; value: string; label: string; kind: "input" | "metadata" | "tag" | "suite" | "failure_mode"; tasks: string[]; trials: number; rate: number | null; ci: { low: number; high: number } | null; change: { pts: number; ci: { low: number; high: number }; p: number; real: boolean } | null; too_few: boolean }
export interface SliceReport { run: string; base?: string; compared: number; slices: Slice[]; keys: string[] }

const scalar = (v: unknown): v is string | number | boolean => ["string", "number", "boolean"].includes(typeof v) && String(v).length <= 60;
/** Every slice a task belongs to: scalar input fields, its source trace's metadata, its tags, its suite, its checks' failure modes. */
function sliceTags(evalsDir: string, t: Obj): { key: string; value: string; kind: Slice["kind"] }[] {
  const out: { key: string; value: string; kind: Slice["kind"] }[] = [];
  for (const [k, v] of Object.entries((t.input as Obj | undefined) ?? {})) if (scalar(v) && !["message", "goal", "from", "turns"].includes(k)) out.push({ key: k, value: String(v), kind: "input" });
  const src = String(t.source ?? ""); if (src.startsWith("trace:")) {
    const p = join(evalsDir, "datasets", "traces", `${src.slice(6)}.json`);
    if (existsSync(p)) try { for (const [k, v] of Object.entries(((JSON.parse(readFileSync(p, "utf8")) as Obj).metadata as Obj | undefined) ?? {})) if (scalar(v) && !out.some((x) => x.key === k)) out.push({ key: k, value: String(v), kind: "metadata" }); } catch { /* reported by validate */ }
  }
  for (const tag of (t.tags as string[] | undefined) ?? []) out.push({ key: "tag", value: String(tag), kind: "tag" });
  out.push({ key: "suite", value: String(t.suite), kind: "suite" });
  for (const m of new Set(((t.checks as Obj[]) ?? []).map((c) => c.failure_mode).filter(Boolean))) out.push({ key: "failure mode", value: String(m), kind: "failure_mode" });
  return out;
}

const trialsOf = (run: Obj, task: string): boolean[] => ((((run.tasks as Record<string, Obj>)?.[task]?.trials as Obj[]) ?? []).filter((x) => !x.infra_error)).map((x) => Boolean(x.pass));
const rateOf = (xs: boolean[]) => (xs.length ? (100 * xs.filter(Boolean).length) / xs.length : 0);

/** Bootstrap over the slice's tasks: the mean change in pass rate, its interval, and a two-sided p-value. */
function pairedChange(a: boolean[][], b: boolean[][], seed: number): { pts: number; ci: { low: number; high: number }; p: number } {
  const diffs = a.map((x, i) => rateOf(b[i]!) - rateOf(x)); const n = diffs.length;
  const mean = diffs.reduce((s, d) => s + d, 0) / n; const rng = mulberry32(seed); const ms: number[] = [];
  for (let r = 0; r < 2000; r++) { let s = 0; for (let i = 0; i < n; i++) s += diffs[Math.floor(rng() * n)]!; ms.push(s / n); }
  ms.sort((x, y) => x - y);
  const below = ms.filter((m) => m <= 0).length / ms.length, above = ms.filter((m) => m >= 0).length / ms.length;
  return { pts: +mean.toFixed(1), ci: { low: +ms[Math.floor(0.025 * (ms.length - 1))]!.toFixed(1), high: +ms[Math.floor(0.975 * (ms.length - 1))]!.toFixed(1) }, p: Math.min(1, 2 * Math.min(below, above)) };
}

/** Holm's step-down correction: marks which p-values stay under alpha once you account for testing all of them. */
export function holm(ps: number[], alpha = 0.05): boolean[] {
  const order = ps.map((p, i) => ({ p, i })).sort((x, y) => x.p - y.p); const out = new Array<boolean>(ps.length).fill(false);
  for (let k = 0; k < order.length; k++) { if (order[k]!.p > alpha / (order.length - k)) break; out[order[k]!.i] = true; }
  return out;
}

/** The slices of run B, and with base A how each moved. Keys with 2 to 12 values become slices; others are lists, not slices. */
export function slices(evalsDir: string, runId: string, baseId?: string, f: Files = loadFiles(evalsDir)): SliceReport {
  const run = f.runs.find((r) => r.run_id === runId); if (!run) throw new Error(`no run ${runId} under runs/`);
  const base = baseId ? f.runs.find((r) => r.run_id === baseId) : undefined; if (baseId && !base) throw new Error(`no run ${baseId} under runs/`);
  const ran = new Set(Object.keys((run.tasks as Obj) ?? {}));
  const groups = new Map<string, { key: string; value: string; kind: Slice["kind"]; tasks: string[] }>();
  for (const t of f.tasks.filter((x) => ran.has(String(x.id)))) for (const tag of sliceTags(evalsDir, t)) {
    const id = `${tag.key}=${tag.value}`; const g = groups.get(id) ?? { ...tag, tasks: [] }; g.tasks.push(String(t.id)); groups.set(id, g);
  }
  const values = new Map<string, Set<string>>(); for (const g of groups.values()) values.set(g.key, new Set([...(values.get(g.key) ?? []), g.value]));
  const keys = [...values].filter(([k, v]) => (v.size >= 2 && v.size <= MAX_VALUES) || k === "failure mode").map(([k]) => k);
  const out: Slice[] = [];
  let seed = 11;
  for (const g of groups.values()) {
    if (!keys.includes(g.key)) continue;
    const xs = g.tasks.flatMap((t) => trialsOf(run, t)); const tooFew = xs.length < MIN_TRIALS;
    const w = xs.length ? wilson(xs.filter(Boolean).length, xs.length) : null;
    let change: Slice["change"] = null;
    if (base && !tooFew) {
      const common = g.tasks.filter((t) => trialsOf(base, t).length && trialsOf(run, t).length);
      if (common.length >= MIN_TASKS) { const c = pairedChange(common.map((t) => trialsOf(base, t)), common.map((t) => trialsOf(run, t)), seed++); change = { ...c, real: false }; }
    }
    out.push({ key: g.key, value: g.value, label: `${g.key}: ${g.value}`, kind: g.kind, tasks: g.tasks, trials: xs.length, rate: xs.length ? +rateOf(xs).toFixed(1) : null, ci: w ? { low: w.low, high: w.high } : null, change, too_few: tooFew });
  }
  const tested = out.filter((s) => s.change); const real = holm(tested.map((s) => s.change!.p));
  tested.forEach((s, i) => { s.change!.real = real[i]! && s.change!.ci.high < 0 || real[i]! && s.change!.ci.low > 0; });
  out.sort((a, b) => Number(a.too_few) - Number(b.too_few) || (base ? (a.change?.pts ?? 0) - (b.change?.pts ?? 0) : (a.rate ?? 100) - (b.rate ?? 100)) || a.label.localeCompare(b.label));
  return { run: runId, ...(baseId ? { base: baseId } : {}), compared: tested.length, slices: out, keys };
}

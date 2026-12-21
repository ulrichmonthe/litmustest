// Agreement between reviewers (docs/stories/next-design.md §5). A share of labelled traces goes, blind, to a second
// reviewer as a batch of their own; per failure mode, percent agreement and Cohen's kappa (agreement beyond chance), each
// with a bootstrap interval; disagreements are settled by a new label marked as a resolution, never by editing a line.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify as yaml } from "yaml";
import { mulberry32, wilson } from "./stats.ts";
import { SchemaSet } from "./schemas.ts";
import { loadFiles, type Files } from "./server/overview.ts";

type Obj = Record<string, unknown>;
export const KAPPA_CLEAR = 0.6;
const hash = (s: string) => parseInt(createHash("sha256").update(s).digest("hex").slice(0, 8), 16) / 0xffffffff;

interface Read { annotator: string; label: "Pass" | "Fail"; note?: string; at: string; resolution?: boolean }
/** Per failure mode and trace: each annotator's latest Pass or Fail, and the latest resolution if one was recorded. */
function reads(f: Files): Map<string, Map<string, { by: Map<string, Read>; resolution?: Read }>> {
  const out = new Map<string, Map<string, { by: Map<string, Read>; resolution?: Read }>>();
  for (const l of [...f.labels].sort((a, b) => String(a.at).localeCompare(String(b.at)))) {
    if (l.label !== "Pass" && l.label !== "Fail") continue;
    const mode = String(l.failure_mode); const trace = String(l.trace_id);
    const m = out.get(mode) ?? new Map(); out.set(mode, m);
    const t = m.get(trace) ?? { by: new Map<string, Read>() }; m.set(trace, t);
    const r: Read = { annotator: String(l.annotator), label: l.label, note: l.note as string | undefined, at: String(l.at), ...(l.resolution ? { resolution: true } : {}) };
    if (l.resolution) t.resolution = r; else t.by.set(r.annotator, r);
  }
  return out;
}

export function kappa(pairs: [string, string][]): number {
  const n = pairs.length; if (!n) return 0;
  const po = pairs.filter(([a, b]) => a === b).length / n;
  const pa = pairs.filter(([a]) => a === "Fail").length / n, pb = pairs.filter(([, b]) => b === "Fail").length / n;
  const pe = pa * pb + (1 - pa) * (1 - pb);
  return pe >= 1 ? 1 : +((po - pe) / (1 - pe)).toFixed(2);
}

export interface Disagreement { trace_id: string; a: Read; b: Read; resolved?: Read }
export interface ModeAgreement { mode: string; n: number; agree: number; pct: number; pct_ci: { low: number; high: number }; kappa: number; kappa_ci: { low: number; high: number }; clear: boolean; disagreements: Disagreement[]; judge?: { agree: number; n: number; pct: number; ci: { low: number; high: number }; split: "test" | "dev" } }
export interface AgreementReport { annotators: string[]; second_read: number; modes: ModeAgreement[] }

/** Agreement for every failure mode that has traces read by two people. Empty modes when there is only one reviewer. */
export function agreement(evalsDir: string, f: Files = loadFiles(evalsDir)): AgreementReport {
  const all = reads(f); const annotators = [...new Set(f.labels.map((l) => String(l.annotator)))].sort();
  const modes: ModeAgreement[] = [];
  for (const [mode, traces] of all) {
    const twice = [...traces].filter(([, t]) => t.by.size >= 2);
    if (!twice.length) continue;
    const pairs = twice.map(([id, t]) => { const [a, b] = [...t.by.values()].sort((x, y) => x.at.localeCompare(y.at)); return { id, a: a!, b: b!, resolved: t.resolution }; });
    const labels = pairs.map((p) => [p.a.label, p.b.label] as [string, string]);
    const agree = labels.filter(([a, b]) => a === b).length; const w = wilson(agree, labels.length);
    const rng = mulberry32(7); const ks: number[] = [];
    for (let r = 0; r < 1000; r++) ks.push(kappa(Array.from({ length: labels.length }, () => labels[Math.floor(rng() * labels.length)]!)));
    ks.sort((a, b) => a - b); const kci = { low: ks[Math.floor(0.025 * (ks.length - 1))]!, high: ks[Math.floor(0.975 * (ks.length - 1))]! }; const k = kappa(labels);
    const j = f.judges.find((x) => String(x.judge?.failure_mode ?? x.name) === mode);
    const split = (j?.calibration?.test as Obj | null | undefined) ? "test" : (j?.calibration?.dev as Obj | undefined)?.matrix ? "dev" : undefined;
    const m = split ? ((j!.calibration![split] as Obj).matrix as Obj) : undefined;
    const judge = m ? (() => { const ag = Number(m.tp) + Number(m.tn), n = ag + Number(m.fp) + Number(m.fn); const wi = wilson(ag, n); return { agree: ag, n, pct: n ? +((100 * ag) / n).toFixed(1) : 0, ci: { low: wi.low, high: wi.high }, split: split as "test" | "dev" }; })() : undefined;
    modes.push({ mode, n: labels.length, agree, pct: +((100 * agree) / labels.length).toFixed(1), pct_ci: { low: w.low, high: w.high }, kappa: k, kappa_ci: { low: +kci.low.toFixed(2), high: +kci.high.toFixed(2) }, clear: k >= KAPPA_CLEAR,
      disagreements: pairs.filter((p) => p.a.label !== p.b.label).map((p) => ({ trace_id: p.id, a: p.a, b: p.b, ...(p.resolved ? { resolved: p.resolved } : {}) })), ...(judge ? { judge } : {}) });
  }
  const cfg = ((f.config.review as Obj | undefined) ?? {});
  return { annotators, second_read: Number(cfg.second_read ?? 0.1), modes: modes.sort((a, b) => a.kappa - b.kappa) };
}

/** Traces someone else labelled that `annotator` has not, in the second-read share (picked by trace id, so the same every time). */
export function secondReadCandidates(evalsDir: string, annotator: string, f: Files = loadFiles(evalsDir)): string[] {
  const share = Number(((f.config.review as Obj | undefined) ?? {}).second_read ?? 0.1);
  const byTrace = new Map<string, Set<string>>();
  for (const l of f.labels) { if (l.label !== "Pass" && l.label !== "Fail") continue; const s = byTrace.get(String(l.trace_id)) ?? new Set(); s.add(String(l.annotator)); byTrace.set(String(l.trace_id), s); }
  return [...byTrace].filter(([id, who]) => who.size === 1 && !who.has(annotator) && hash(`second:${id}`) < share && existsSync(join(evalsDir, "datasets", "traces", `${id}.json`))).map(([id]) => id).sort();
}

/** Write a blind batch of second reads for one reviewer: the review queue hides other people's labels in it. */
export function secondReadBatch(evalsDir: string, annotator: string, o: { now?: Date; max?: number } = {}): { batch: string; path: string; traces: number } {
  const ids = secondReadCandidates(evalsDir, annotator).slice(0, o.max ?? 50);
  if (!ids.length) throw new Error(`no traces waiting for a second read by ${annotator}`);
  const now = o.now ?? new Date(); const slug = annotator.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "reviewer";
  const name = `second-read-${slug}-${now.toISOString().slice(0, 10)}`;
  const batch = { name, created: now.toISOString().replace(/\.\d{3}Z$/, "Z"), source: "second reads", blind: true, reviewer: annotator, sampler: { size: ids.length, clusters: 1, seed: 1 }, items: ids.map((trace_id) => ({ trace_id, cluster: 0, reason: "random" })), coverage: { total_traces: ids.length, sampled: ids.length, clusters: [] } };
  const errs = new SchemaSet().check("batch", batch); if (errs.length) throw new Error(`batch would not validate: ${errs.join("; ")}`);
  mkdirSync(join(evalsDir, "batches"), { recursive: true }); const path = join(evalsDir, "batches", `${name}.yaml`);
  writeFileSync(path, `# Second reads for ${annotator}, written by litmustest agreement. Other people's labels are hidden in the review queue.\n${yaml(batch)}`);
  return { batch: name, path, traces: ids.length };
}
void readdirSync; void readFileSync;

// Production monitoring (docs/stories/next-design.md §2): each day, sample the production traces, run the trusted judges
// and the listed code checks on them, and commit one summary file, evals/monitor/<date>.json. Each trace's verdicts go to
// the local transcript store, not to git. An alert is a check whose fail rate over the last 7 days rose significantly
// above the 28 days before, or crossed monitor.max_fail_rate. Only trusted judges count, as in gates.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { jsonlLineToTrace } from "./adapters/jsonl.ts";
import { labelsFor } from "./calibrate.ts";
import { kmeans, tfidf } from "./cluster.ts";
import { ingest } from "./ingest.ts";
import { defaultJudgeAsk, judgeView, loadJudge, type JudgeAsk, type JudgeScore } from "./judge_run.ts";
import { readSource } from "./sample.ts";
import { SchemaSet } from "./schemas.ts";
import { correctForJudgeError, mulberry32, passRateWithJudgeError, wilson, type Matrix } from "./stats.ts";
import { localRoot } from "./storage/index.ts";
import { traceView, type TraceView } from "./trace_view.ts";
import { judgeStatus, loadFiles, type Files } from "./server/overview.ts";
import type { Fetch } from "./adapters/platforms.ts";

type Obj = Record<string, unknown>;
export const monitorDir = (evalsDir: string) => join(evalsDir, "monitor");
const today = (d = new Date()) => d.toISOString().slice(0, 10);

export interface MonitorConfig { per_day: number; window_days: number; baseline_days: number; max_fail_rate: Record<string, number>; code: { id: string; fn: string; failure_mode?: string }[] }
export function monitorConfig(config: Obj): MonitorConfig {
  const m = (config.monitor as Obj | undefined) ?? {};
  return { per_day: Number(m.per_day ?? 200), window_days: Number(m.window_days ?? 7), baseline_days: Number(m.baseline_days ?? 28), max_fail_rate: (m.max_fail_rate as Record<string, number> | undefined) ?? {}, code: ((m.code as MonitorConfig["code"] | undefined) ?? []) };
}

export interface DayCheck { kind: "judge" | "code"; failure_mode?: string; n: number; fails: number; unknown: number; fail_rate: number; ci: { low: number; high: number }; corrected: boolean }
export interface Day { date: string; at: string; source: string; considered: number; sampled: number; judge_calls: number; checks: Record<string, DayCheck>; left_out?: Record<string, string> }

export interface MonitorOptions { evalsDir: string; date?: string; perDay?: number; judgeAsk?: JudgeAsk; judgeScore?: JudgeScore; python?: string; fetch?: Fetch; env?: Record<string, string | undefined>; now?: Date; onProgress?: (done: number, total: number) => void }

/** Pick the day's sample: one representative of each kind of conversation (k-means on the first message), then at random. */
export function pickSample<T extends { id: string; text: string }>(items: T[], size: number, seed: number): T[] {
  if (items.length <= size) return items;
  const k = Math.max(1, Math.min(8, Math.floor(size / 4), items.length));
  const reps = new Set(kmeans(tfidf(items.map((i) => i.text)), k, seed).representatives.filter((r) => r >= 0));
  const rng = mulberry32(seed); const rest = items.map((_, i) => i).filter((i) => !reps.has(i));
  for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [rest[i], rest[j]] = [rest[j]!, rest[i]!]; }
  return [...reps, ...rest].slice(0, size).map((i) => items[i]!);
}
const seedOf = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

/** A trace as the trial shape a code check reads: input, output, transcript and tool calls. */
function asTrial(v: TraceView): Obj {
  return { input: v.turns.find((t) => t.role === "user")?.content ?? "", output: [...v.turns].reverse().find((t) => t.role === "agent")?.content ?? "",
    transcript: v.turns.map((t) => ({ role: t.role === "agent" ? "assistant" : t.role, content: t.content, ...(t.tool ? { tool: t.tool } : {}) })),
    tool_calls: v.calls.map((c) => ({ name: c.name, args: c.args ?? {}, result: c.result ?? null })) };
}

/** Score one day's sample and write evals/monitor/<date>.json (validated). Returns the summary and the file path. */
export async function monitor(o: MonitorOptions): Promise<{ day: Day; path: string; verdicts: string; warnings: string[] }> {
  const evalsDir = resolve(o.evalsDir); const f = loadFiles(evalsDir); const cfg = monitorConfig(f.config);
  const date = o.date ?? today(o.now); const warnings: string[] = [];
  const pulled = await readSource(evalsDir, { fetch: o.fetch, env: o.env, since: new Date(Date.parse(date) - 86_400_000).toISOString() });
  warnings.push(...pulled.warnings);
  // traces scored on an earlier day are not scored again
  const verdictDir = join(localRoot(evalsDir), "monitor"); const seen = new Set<string>();
  if (existsSync(verdictDir)) for (const file of readdirSync(verdictDir).filter((x) => x.endsWith(".jsonl") && x !== `${date}.jsonl`)) for (const l of readFileSync(join(verdictDir, file), "utf8").split("\n")) { if (!l.trim()) continue; try { seen.add(String((JSON.parse(l) as Obj).trace_id)); } catch { /* a torn line */ } }
  const fresh = pulled.lines.filter((l) => l.id !== undefined && !seen.has(String(l.id)));
  const views = fresh.map((l) => { const v = traceView(jsonlLineToTrace(l).trace); return { id: String(l.id), text: v.turns.find((t) => t.role === "user")?.content ?? "", v }; });
  const sample = pickSample(views, o.perDay ?? cfg.per_day, seedOf(date));

  // what runs: trusted judges, and the code checks listed under monitor.code
  const threshold = Number((f.config.judges as Obj | undefined)?.trust_threshold ?? 90);
  const judges = f.judges.filter((j) => j.judge).map((j) => ({ j, s: judgeStatus(j, threshold) }));
  const leftOut: Record<string, string> = {};
  for (const { j, s } of judges) if (s.status !== "trusted") leftOut[j.name] = `judge is ${s.status}; only trusted judges count`;
  const trusted = judges.filter((x) => x.s.status === "trusted").map(({ j }) => ({ name: j.name, files: loadJudge(evalsDir, j.name), matrix: (j.calibration?.test as Obj | undefined)?.matrix as Matrix | undefined }));
  const ask = o.judgeAsk ?? defaultJudgeAsk;
  const tallies = new Map<string, { kind: "judge" | "code"; failure_mode?: string; outcomes: boolean[]; unknown: number; matrix?: Matrix }>();
  for (const t of trusted) tallies.set(t.name, { kind: "judge", failure_mode: String(t.files.judge.failure_mode), outcomes: [], unknown: 0, matrix: t.matrix });
  for (const c of cfg.code) tallies.set(c.id, { kind: "code", failure_mode: c.failure_mode, outcomes: [], unknown: 0 });
  mkdirSync(verdictDir, { recursive: true }); const verdictFile = join(verdictDir, `${date}.jsonl`); writeFileSync(verdictFile, "");
  let calls = 0, done = 0;
  for (const item of sample) {
    for (const t of trusted) {
      const v = await judgeView(t.files, evalsDir, item.v, labelsFor(evalsDir, String(t.files.judge.failure_mode)), { ask, score: o.judgeScore });
      calls++; const tally = tallies.get(t.name)!;
      if (v.result === "Unknown") tally.unknown++; else tally.outcomes.push(v.result === "Pass");
      appendFileSync(verdictFile, JSON.stringify({ trace_id: item.id, check: t.name, verdict: v.result, critique: v.critique, ...(v.score !== undefined ? { score: v.score, cutoff: Number(t.files.judge.cutoff ?? 0.5) } : {}) }) + "\n");
    }
    for (const c of cfg.code) {
      const tally = tallies.get(c.id)!; const fn = resolve(evalsDir, c.fn);
      const script = ["import importlib.util, json, sys", "fn, trial = sys.argv[1], json.loads(sys.argv[2])", "spec = importlib.util.spec_from_file_location('grader', fn); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)", "print(json.dumps({'pass': bool(m.check(trial, {}))}))"].join("\n");
      let verdict = "Unknown";
      try { const out = execFileSync(o.python ?? "python3", ["-I", "-c", script, fn, JSON.stringify(asTrial(item.v))], { cwd: dirname(evalsDir), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] }); verdict = (JSON.parse(out.trim().split("\n").pop()!) as { pass: boolean }).pass ? "Pass" : "Fail"; } catch (e) { warnings.push(`${c.id} on ${item.id}: ${(e as Error).message.split("\n")[0]}`); }
      if (verdict === "Unknown") tally.unknown++; else tally.outcomes.push(verdict === "Pass");
      appendFileSync(verdictFile, JSON.stringify({ trace_id: item.id, check: c.id, verdict }) + "\n");
    }
    o.onProgress?.(++done, sample.length);
  }

  const checks: Record<string, DayCheck> = {};
  for (const [id, t] of tallies) {
    const fails = t.outcomes.filter((x) => !x).length; const n = t.outcomes.length;
    const r = rateWithError(fails, n, t.matrix);
    checks[id] = { kind: t.kind, ...(t.failure_mode ? { failure_mode: t.failure_mode } : {}), n, fails, unknown: t.unknown, fail_rate: r.rate, ci: r.ci, corrected: r.corrected };
  }
  const day: Day = { date, at: (o.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z"), source: pulled.source, considered: fresh.length, sampled: sample.length, judge_calls: calls, checks, ...(Object.keys(leftOut).length ? { left_out: leftOut } : {}) };
  const errs = new SchemaSet().check("monitor_day", day); if (errs.length) throw new Error(`the day's summary would not validate: ${errs.join("; ")}`);
  mkdirSync(monitorDir(evalsDir), { recursive: true }); const path = join(monitorDir(evalsDir), `${date}.json`);
  writeFileSync(path, JSON.stringify(day, null, 2) + "\n");
  return { day, path, verdicts: verdictFile, warnings };
}

/** A fail rate with its interval; for a judge with a trusted matrix, corrected for the judge's errors (Rogan–Gladen, bootstrapped). */
export function rateWithError(fails: number, n: number, matrix?: Matrix): { rate: number; ci: { low: number; high: number }; corrected: boolean } {
  if (!n) return { rate: 0, ci: { low: 0, high: 100 }, corrected: false };
  if (!matrix) { const w = wilson(fails, n); return { rate: +((100 * fails) / n).toFixed(1), ci: { low: w.low, high: w.high }, corrected: false }; }
  const outcomes = [...Array(n - fails).fill(true), ...Array(fails).fill(false)] as boolean[];
  const p = passRateWithJudgeError(outcomes, { matrix }, 500);
  return { rate: +(100 - p.rate).toFixed(1), ci: { low: +(100 - p.ci.high).toFixed(1), high: +(100 - p.ci.low).toFixed(1) }, corrected: true };
}

export function readDays(evalsDir: string): Day[] {
  const dir = monitorDir(evalsDir); if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((x) => /^\d{4}-\d\d-\d\d\.json$/.test(x)).sort().flatMap((x) => { try { return [JSON.parse(readFileSync(join(dir, x), "utf8")) as Day]; } catch { return []; } });
}

export interface CheckTrend { id: string; kind: string; failure_mode?: string; recent: { fails: number; n: number; rate: number; ci: { low: number; high: number } }; before: { fails: number; n: number; rate: number; ci: { low: number; high: number } } | null; change: { pts: number; ci: { low: number; high: number }; significant: boolean } | null; status: "rising" | "falling" | "steady" | "too_few" | "over_limit"; limit?: number; series: { date: string; rate: number }[] }
export interface ProductionReport { days: number; latest: Day | null; checks: CheckTrend[]; alerts: CheckTrend[]; left_out: Record<string, string> }

/** The last `window` days against the `baseline` days before them, per check, pooled across days. */
export function productionReport(evalsDir: string, f: Files = loadFiles(evalsDir), now = new Date()): ProductionReport {
  const cfg = monitorConfig(f.config); const days = readDays(evalsDir); const latest = days[days.length - 1] ?? null;
  const end = latest ? Date.parse(latest.date) : now.getTime(); const dayMs = 86_400_000;
  const recentDays = days.filter((d) => Date.parse(d.date) > end - cfg.window_days * dayMs);
  const beforeDays = days.filter((d) => Date.parse(d.date) <= end - cfg.window_days * dayMs && Date.parse(d.date) > end - (cfg.window_days + cfg.baseline_days) * dayMs);
  const threshold = Number((f.config.judges as Obj | undefined)?.trust_threshold ?? 90);
  const matrixOf = (id: string) => { const j = f.judges.find((x) => x.name === id); return j && judgeStatus(j, threshold).status === "trusted" ? ((j.calibration?.test as Obj | undefined)?.matrix as Matrix | undefined) : undefined; };
  const ids = [...new Set(days.flatMap((d) => Object.keys(d.checks)))];
  const pool = (ds: Day[], id: string) => { let fails = 0, n = 0; for (const d of ds) { const c = d.checks[id]; if (c) { fails += c.fails; n += c.n; } } return { fails, n }; };
  const checks = ids.map((id): CheckTrend => {
    const kind = latest?.checks[id]?.kind ?? days.find((d) => d.checks[id])!.checks[id]!.kind; const m = matrixOf(id);
    const r = pool(recentDays, id); const b = pool(beforeDays, id);
    const rr = rateWithError(r.fails, r.n, m); const br = b.n ? rateWithError(b.fails, b.n, m) : null;
    let change: CheckTrend["change"] = null;
    if (br && r.n && b.n) {
      // difference of two proportions with a normal interval, on the corrected rates
      const p1 = rr.rate / 100, p2 = br.rate / 100; const se = Math.sqrt((p1 * (1 - p1)) / r.n + (p2 * (1 - p2)) / b.n) * 100;
      const pts = +(rr.rate - br.rate).toFixed(1); change = { pts, ci: { low: +(pts - 1.96 * se).toFixed(1), high: +(pts + 1.96 * se).toFixed(1) }, significant: pts - 1.96 * se > 0 || pts + 1.96 * se < 0 };
    }
    const limit = cfg.max_fail_rate[id];
    const status: CheckTrend["status"] = r.n < 30 ? "too_few" : limit !== undefined && rr.rate > limit ? "over_limit" : change?.significant ? (change.pts > 0 ? "rising" : "falling") : "steady";
    return { id, kind, ...(latest?.checks[id]?.failure_mode ? { failure_mode: latest.checks[id]!.failure_mode } : {}), recent: { ...r, rate: rr.rate, ci: rr.ci }, before: br ? { ...b, rate: br.rate, ci: br.ci } : null, change, status, ...(limit !== undefined ? { limit } : {}),
      series: days.filter((d) => d.checks[id] && Date.parse(d.date) > end - (cfg.window_days + cfg.baseline_days) * dayMs).map((d) => ({ date: d.date, rate: d.checks[id]!.fail_rate })) };
  });
  return { days: days.length, latest, checks, alerts: checks.filter((c) => c.status === "rising" || c.status === "over_limit"), left_out: latest?.left_out ?? {} };
}

/**
 * Traces a production judge or check failed, or a judge was unsure about, by id, with why: the review queue's priority
 * lane (docs/stories/next-design.md §3). The latest verdict per trace and check counts.
 */
export function flaggedTraces(evalsDir: string): Map<string, string> {
  const dir = join(localRoot(resolve(evalsDir)), "monitor"); const latest = new Map<string, Obj>();
  if (!existsSync(dir)) return new Map();
  for (const file of readdirSync(dir).filter((x) => x.endsWith(".jsonl")).sort()) for (const l of readFileSync(join(dir, file), "utf8").split("\n")) { if (!l.trim()) continue; try { const v = JSON.parse(l) as Obj; latest.set(`${v.trace_id}|${v.check}`, v); } catch { /* torn line */ } }
  // Most unsure first (docs/stories/next-design.md §3): an Unknown, then a score judge's Fail by how near its cutoff the
  // probability fell, then a text judge's Fail, then a code check's Fail, which is never unsure.
  const flagged = new Map<string, { why: string; unsure: number }>();
  for (const v of latest.values()) {
    if (v.verdict !== "Fail" && v.verdict !== "Unknown") continue;
    const id = String(v.trace_id); const scored = typeof v.score === "number";
    const unsure = v.verdict === "Unknown" ? 0 : scored ? Math.abs(Number(v.score) - Number(v.cutoff ?? 0.5)) : v.critique !== undefined ? 0.5 : 1;
    const why = v.verdict === "Unknown" ? `judge unsure in production: ${v.check}` : `failed in production: ${v.check}${scored ? ` (probability ${Number(v.score).toFixed(2)})` : ""}`;
    const had = flagged.get(id); if (!had || unsure < had.unsure) flagged.set(id, { why, unsure });
  }
  return new Map([...flagged].sort((x, y) => x[1].unsure - y[1].unsure || x[0].localeCompare(y[0])).map(([id, f]) => [id, f.why]));
}

/**
 * Send a check's recent failures to the review queue: the traces it failed in the last window, as a new batch in the
 * priority lane. They are ingested like any sampled trace, so labelling them works as in any batch.
 */
export async function sendToReview(evalsDir: string, check: string, o: { count?: number; fetch?: Fetch; env?: Record<string, string | undefined>; now?: Date } = {}): Promise<{ batch: string; traces: number; batchFile: string; files: string[] }> {
  evalsDir = resolve(evalsDir); const verdictDir = join(localRoot(evalsDir), "monitor");
  if (!existsSync(verdictDir)) throw new Error("no production verdicts on this machine; run litmustest monitor first");
  const failing: string[] = [];
  for (const file of readdirSync(verdictDir).filter((x) => x.endsWith(".jsonl")).sort().reverse()) for (const l of readFileSync(join(verdictDir, file), "utf8").split("\n")) { if (!l.trim()) continue; try { const v = JSON.parse(l) as Obj; if (v.check === check && v.verdict === "Fail" && !failing.includes(String(v.trace_id))) failing.push(String(v.trace_id)); } catch { /* torn line */ } }
  const ids = failing.slice(0, o.count ?? 20); if (!ids.length) throw new Error(`${check} failed no production trace that is still on this machine`);
  const pulled = await readSource(evalsDir, { fetch: o.fetch, env: o.env }); const want = new Set(ids);
  const lines = pulled.lines.filter((l) => want.has(String(l.id))); if (!lines.length) throw new Error("the failing traces are no longer in the trace source");
  const tmp = mkdtempSync(join(tmpdir(), "litmustest-prod-")); const file = join(tmp, "failing.jsonl"); writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const batch = `prod-${check.replace(/_/g, "-")}-${today(o.now)}`;
  const r = ingest({ cwd: dirname(evalsDir), evalsDir, source: file, size: lines.length, clusters: 1, batch, now: o.now, lane: "priority", reason: `production: ${check} failed` });
  rmSync(tmp, { recursive: true, force: true });
  return { batch, traces: lines.length, batchFile: r.batchFile, files: r.files };
}

export const MONITOR_WORKFLOW = `name: litmustest monitor
on:
  schedule:
    - cron: "0 6 * * *"   # every day, 06:00 UTC
  workflow_dispatch:
jobs:
  monitor:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - run: npm ci
      - name: Score today's production sample
        env:
          ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
          TYPESAFE_API_KEY: \${{ secrets.TYPESAFE_API_KEY }}
          LANGFUSE_PUBLIC_KEY: \${{ secrets.LANGFUSE_PUBLIC_KEY }}
          LANGFUSE_SECRET_KEY: \${{ secrets.LANGFUSE_SECRET_KEY }}
          BRAINTRUST_API_KEY: \${{ secrets.BRAINTRUST_API_KEY }}
        run: npx @concertedlabs/litmustest monitor
      - name: Open a pull request with the day's summary
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          if [ -z "$(git status --porcelain evals/monitor)" ]; then echo "nothing new"; exit 0; fi
          branch="evals/monitor-$(date -u +%F)"
          git switch -c "$branch"
          git -c user.name=litmustest -c user.email=litmustest@users.noreply.github.com add evals/monitor
          git -c user.name=litmustest -c user.email=litmustest@users.noreply.github.com commit -m "evals: production summary $(date -u +%F)"
          git push -u origin "$branch"
          gh pr create --title "Production summary $(date -u +%F)" --body "Today's production sample, scored by the trusted judges. Review it on the Production page of litmustest serve."
`;
void correctForJudgeError;

// The dashboard's view of CI (docs/stories/pr-evals.md): Ship reads the verdict, the trigger and the noise floor;
// Cover reads the AI paths, the skipped pull requests, the filter-miss candidates and the miss and waste rates.
// Writes go through the same functions as `litmustest ci detect --apply` and `litmustest ci review`.
import { prHeader, noiseLines } from "../ci.ts";
import { readCalibration, noiseStatus } from "../ci_calibrate.ts";
import { applyAiPaths, detectAiPaths, reviewMiss, triggerReport } from "../ci_detect.ts";
import { triggersOf } from "../ci_trigger.ts";
import { loadFiles } from "./overview.ts";
import { HttpError, type App, type Reply } from "./app.ts";

type Obj = Record<string, unknown>;

/** GET /api/ci: everything Cover's AI paths section and Ship's skipped list show. */
export function ciRoute(app: App, opts: { detect?: boolean } = {}): Reply {
  const f = loadFiles(app.evalsDir); const t = triggersOf(f.config); const report = triggerReport(app.evalsDir, f);
  const cal = readCalibration(app.evalsDir);
  const skips = report.skips.slice().reverse().slice(0, 50).map((s) => ({ ...s, header: prHeader(app.evalsDir, { skip: s.commit }, f) }));
  let detection: Obj | undefined;
  if (opts.detect) { try { const d = detectAiPaths(app.evalsDir); detection = { paths: d.paths, added: d.added, scanned: d.scanned }; } catch (e) { detection = { error: (e as Error).message }; } }
  return { status: 200, body: {
    triggers: t, report: { ...report, skips: undefined }, skips,
    noise: cal ? { measured_at: cal.measured_at, commit: cal.commit, repeats: cal.repeats, ...noiseStatus(cal, f), suites: cal.suites, estimate: cal.estimate ?? null } : null,
    ...(detection ? { detection } : {}),
  } };
}

/** The decision and trigger lines and the noise-floor sentences for a run pair, as the PR comment prints them. */
export function shipHeader(app: App, a: string, b: string): Obj {
  const f = loadFiles(app.evalsDir); const run = f.runs.find((r) => r.run_id === b);
  const h = prHeader(app.evalsDir, { run: b, base: a }, f);
  const suites = Object.keys((run?.suites as Obj | undefined) ?? {});
  return { header: h, trigger: run?.trigger ?? null, noise: noiseLines(app.evalsDir, suites.filter((s) => { const g = ((f.suites.find((x) => x.name === s)?.gate as Obj | undefined) ?? (f.config.gates as Record<string, Obj> | undefined)?.[s] ?? {}); return !g.report_only && (g.min_pass_rate !== undefined || g.max_drop_pts !== undefined); }), f) };
}

/** POST /api/ci/detect {apply}: the proposal, and with apply the pending change (`litmustest ci detect --apply`). */
export function detectRoute(app: App, body: Obj): Reply {
  const d = detectAiPaths(app.evalsDir);
  if (!body.apply) return { status: 200, body: d };
  const r = applyAiPaths(app, d.paths.map((p) => p.path));
  if (r.status !== 200) throw new HttpError(r.status, r.message ?? "refused");
  return { status: 200, body: { ...d, applied: r.added } };
}

/** POST /api/ci/review {pr, verdict, path?, note?, by}: a person's decision on a filter-miss candidate (`litmustest ci review`). */
export function reviewRoute(app: App, body: Obj): Reply {
  const pr = Number(body.pr); const verdict = String(body.verdict);
  if (!Number.isInteger(pr) || pr < 1) throw new HttpError(400, "pr is required");
  if (verdict !== "miss" && verdict !== "not_miss") throw new HttpError(400, "verdict is miss or not_miss");
  const by = String(body.by ?? "").trim(); if (!by) throw new HttpError(400, "by is required: a filter-miss decision is a person's");
  return reviewMiss(app, { pr, verdict, path: body.path ? String(body.path) : undefined, note: body.note ? String(body.note) : undefined, by });
}

// Production monitoring (docs/stories/next-design.md §2): a daily sample scored by trusted judges, one summary file a
// day, trends with intervals, an alert on a significant rise, and the failures sent to the review queue's priority lane.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse as parseYaml, stringify as yaml } from "yaml";
import { monitor, pickSample, productionReport, rateWithError, readDays, sendToReview } from "../packages/cli/src/monitor.ts";
import { doctor } from "../packages/cli/src/graduate.ts";
import { home } from "../packages/cli/src/server/home.ts";
import { App } from "../packages/cli/src/server/app.ts";
import { SchemaSet } from "../packages/cli/src/schemas.ts";
import { validateEvals } from "../packages/cli/src/validate.ts";
vi.setConfig({ testTimeout: 120_000 });

const SAMPLE = join(import.meta.dirname, "..", "examples", "support-agent");
let repo: string; let evals: string;
beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "litmustest-mon-")); evals = join(repo, "evals");
  cpSync(join(SAMPLE, "evals"), evals, { recursive: true }); cpSync(join(SAMPLE, "traces", "support.jsonl"), join(repo, "support.jsonl"));
  const c = parseYaml(readFileSync(join(evals, "litmustest.yaml"), "utf8"));
  c.sources.traces.path = "support.jsonl"; c.monitor = { per_day: 20, window_days: 2, baseline_days: 5, max_fail_rate: { missed_refund: 99 } };
  writeFileSync(join(evals, "litmustest.yaml"), yaml(c));
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "seed");
});
const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, encoding: "utf8" });
/** A tone judge that fails `share` of conversations, picked by id so it is the same on every run. */
const judgeFailing = (share: number) => async (_s: string, user: string) => { const id = /Trace to judge · (\S+)/.exec(user)![1]!; const n = Number(id.replace(/\D/g, "")); return JSON.stringify({ critique: "c", result: (n * 37) % 100 < share * 100 ? "Fail" : "Pass" }); };

describe("sampling and rates", () => {
  it("picks one of each kind of conversation, then at random, the same way for the same seed", () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, text: i % 3 === 0 ? "refund charge twice" : i % 3 === 1 ? "invoice vat address" : "cancel plan monthly" }));
    const a = pickSample(items, 12, 5), b = pickSample(items, 12, 5);
    expect(a.map((x) => x.id)).toEqual(b.map((x) => x.id)); expect(new Set(a.map((x) => x.text)).size).toBe(3);
    expect(pickSample(items.slice(0, 4), 12, 5)).toHaveLength(4);
  });
  it("corrects a judge's fail rate for its own errors, and gives every rate an interval", () => {
    expect(rateWithError(10, 100)).toMatchObject({ rate: 10, corrected: false });
    const c = rateWithError(10, 100, { tp: 9, tn: 10, fp: 0, fn: 1, unknown: 0 });
    expect(c.corrected).toBe(true); expect(c.rate).toBeGreaterThan(10); expect(c.ci.low).toBeLessThanOrEqual(c.rate); expect(c.ci.high).toBeGreaterThanOrEqual(c.rate);
  });
});

describe("a week of production", () => {
  beforeAll(async () => {
    // five quiet days, then two bad ones
    for (let d = 1; d <= 7; d++) await monitor({ evalsDir: evals, date: `2026-12-0${d}`, judgeAsk: judgeFailing(d <= 5 ? 0.05 : 0.6) });
  });
  it("writes one validated summary a day, scores only trusted judges, and never scores a trace twice", () => {
    const days = readDays(evals); expect(days.map((d) => d.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"]);
    const s = new SchemaSet(); for (const d of days) expect(s.check("monitor_day", d)).toEqual([]);
    expect(days[0]!.sampled).toBe(20); expect(Object.keys(days[0]!.checks)).toEqual(["tone_mismatch"]); expect(days[0]!.left_out!.missed_refund).toMatch(/stale/);
    expect(days[1]!.considered).toBe(280); // the 20 scored on day one are not offered again
    const verdicts = readdirSync(join(repo, ".litmustest", "transcripts", "monitor")); expect(verdicts).toHaveLength(7);
    expect(validateEvals(evals).errors).toBe(0);
    expect(() => new App(evals).putFile("monitor/2026-12-01.json", "{}")).toThrow(/litmustest monitor only/);
  });
  it("calls a significant rise an alert, with intervals, and Home and doctor show it", () => {
    const r = productionReport(evals); const tone = r.checks.find((c) => c.id === "tone_mismatch")!;
    expect(tone.recent.n).toBe(40); expect(tone.before!.n).toBe(100); expect(tone.status).toBe("rising"); expect(tone.change!.significant).toBe(true);
    expect(tone.recent.ci.low).toBeLessThan(tone.recent.rate); expect(tone.series).toHaveLength(7);
    expect(r.alerts.map((a) => a.id)).toEqual(["tone_mismatch"]);
    expect((doctor(evals).alerts as any[]).find((a) => a.kind === "Production")!.href).toBe("#/library/production");
    expect((home(evals).up_next as any[]).some((u) => u.term === "production")).toBe(true);
  });
  it("sends the failures to the review queue's priority lane as a new batch", async () => {
    const r = await sendToReview(evals, "tone_mismatch", { count: 5, now: new Date("2026-12-07T12:00:00Z") });
    expect(r.traces).toBe(5); expect(r.batch).toBe("prod-tone-mismatch-2026-12-07");
    const b = parseYaml(readFileSync(r.batchFile, "utf8").replace(/^#.*\n/, ""));
    expect(b.items.every((i: any) => i.lane === "priority" && i.why === "production: tone_mismatch failed")).toBe(true);
    expect(new SchemaSet().check("batch", b)).toEqual([]); expect(validateEvals(evals).errors).toBe(0);
    await expect(sendToReview(evals, "nope")).rejects.toThrow(/failed no production trace/);
  });
});
void existsSync; void rmSync;

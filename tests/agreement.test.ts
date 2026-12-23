// Agreement between reviewers (docs/stories/next-design.md §5): second reads are blind, agreement and kappa carry
// intervals, a resolution settles a disagreement without editing earlier labels, and the judge is read against people.
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { agreement, kappa, secondReadBatch, secondReadCandidates } from "../packages/cli/src/agreement.ts";
import { labelsFor } from "../packages/cli/src/calibrate.ts";
import { App } from "../packages/cli/src/server/app.ts";
import { SchemaSet } from "../packages/cli/src/schemas.ts";
import { validateEvals } from "../packages/cli/src/validate.ts";

const EXAMPLE = join(import.meta.dirname, "..", "examples", "support-agent", "evals");

describe("kappa", () => {
  it("is 1 for perfect agreement, 0 at chance, and low when both mostly say Pass", () => {
    expect(kappa([["Fail", "Fail"], ["Pass", "Pass"]])).toBe(1);
    expect(kappa([["Fail", "Pass"], ["Pass", "Fail"], ["Fail", "Fail"], ["Pass", "Pass"]])).toBe(0);
    const lazy: [string, string][] = [...Array(18).fill(["Pass", "Pass"]), ["Fail", "Pass"], ["Pass", "Fail"]];
    expect(lazy.filter(([a, b]) => a === b).length / lazy.length).toBe(0.9); expect(kappa(lazy)).toBeLessThan(0);
  });
});

describe("second reads", () => {
  let evals: string; let app: App;
  beforeAll(() => {
    const root = mkdtempSync(join(tmpdir(), "litmustest-agree-")); evals = join(root, "evals"); cpSync(EXAMPLE, evals, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: root }); app = new App(evals);
  });
  it("hides with one reviewer, then a blind batch shows the second reviewer none of the first labels", () => {
    expect(agreement(evals).modes.every((m) => m.n === 0) || agreement(evals).modes.length === 0).toBe(true);
    const ids = secondReadCandidates(evals, "Bo"); expect(ids.length).toBeGreaterThan(0);
    const r = secondReadBatch(evals, "Bo", { now: new Date("2026-12-21T00:00:00Z") });
    const b = parseYaml(readFileSync(r.path, "utf8").replace(/^#.*\n/, "")); expect(b).toMatchObject({ blind: true, reviewer: "Bo" });
    expect(new SchemaSet().check("batch", b)).toEqual([]);
    const shown = app.batch(r.batch).body as any; expect(shown.items.every((i: any) => i.labels.length === 0)).toBe(true);
    // Bo labels tone_mismatch on every second read, disagreeing with the first reviewer on half of them
    const first = labelsFor(evals, "tone_mismatch");
    let k = 0; for (const id of ids) { const f = first.get(id); if (!f) continue; const label = k++ % 2 ? f.label : f.label === "Pass" ? "Fail" : "Pass"; expect(app.appendLabel(r.batch, { trace_id: id, failure_mode: "tone_mismatch", label, annotator: "Bo", note: "second read" }).status).toBe(200); }
    expect((app.batch(r.batch).body as any).items.filter((i: any) => i.labels.length).every((i: any) => i.labels.every((l: any) => l.annotator === "Bo"))).toBe(true);
  });
  it("reports agreement and kappa with intervals, flags an unclear definition, and reads the judge beside people", () => {
    const m = agreement(evals).modes.find((x) => x.mode === "tone_mismatch")!;
    expect(m.n).toBeGreaterThan(0); expect(m.pct_ci.low).toBeLessThanOrEqual(m.pct); expect(m.kappa_ci.low).toBeLessThanOrEqual(m.kappa); expect(m.kappa_ci.high).toBeGreaterThanOrEqual(m.kappa);
    expect(m.clear).toBe(false); expect(m.disagreements.length).toBeGreaterThan(0); expect(m.judge).toMatchObject({ split: "test" });
  });
  it("a resolution settles a disagreement and becomes the trace's label; earlier lines are untouched", () => {
    const d = agreement(evals).modes.find((x) => x.mode === "tone_mismatch")!.disagreements[0]!;
    const before = readFileSync(join(evals, "labels", "2026-10-22.jsonl"), "utf8");
    expect(app.appendLabel("resolutions", { trace_id: d.trace_id, failure_mode: "tone_mismatch", label: "Fail", annotator: "Cy", resolution: true }).status).toBe(200);
    expect(agreement(evals).modes.find((x) => x.mode === "tone_mismatch")!.disagreements.find((x) => x.trace_id === d.trace_id)!.resolved!.annotator).toBe("Cy");
    expect(labelsFor(evals, "tone_mismatch").get(d.trace_id)!.label).toBe("Fail");
    expect(readFileSync(join(evals, "labels", "2026-10-22.jsonl"), "utf8")).toBe(before);
    expect(validateEvals(evals).errors).toBe(0);
  });
});

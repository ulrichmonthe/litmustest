// Worst slices (docs/stories/next-design.md §6): slices from existing fields, intervals on every rate, small slices not
// ranked, and a drop called real only after Holm's correction for how many slices were compared.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { holm, slices } from "../packages/cli/src/slices.ts";

const EXAMPLE = join(import.meta.dirname, "..", "examples", "support-agent", "evals");

describe("Holm's correction", () => {
  it("keeps the smallest p-values only while each beats alpha over the number left", () => {
    expect(holm([0.01, 0.04, 0.03, 0.5])).toEqual([true, false, false, false]); // 0.01 < 0.05/4; then 0.03 > 0.05/3
    expect(holm([0.001, 0.01, 0.02])).toEqual([true, true, true]);
    expect(holm([])).toEqual([]);
  });
});

describe("slices of the example's runs", () => {
  it("finds persona, scenario, suite and failure-mode slices, each rate with its interval", () => {
    const r = slices(EXAMPLE, "run_0041", "run_0040");
    expect(r.keys).toEqual(expect.arrayContaining(["persona", "scenario", "suite", "failure mode"]));
    for (const s of r.slices.filter((x) => !x.too_few)) { expect(s.ci!.low).toBeLessThanOrEqual(s.rate!); expect(s.ci!.high).toBeGreaterThanOrEqual(s.rate!); }
    expect(r.slices.filter((s) => s.change).every((s) => s.tasks.length >= 3)).toBe(true);
    // ranked by the largest drop first; slices with too few trials last and never tested
    const ranked = r.slices.filter((s) => !s.too_few && s.change);
    for (let i = 1; i < ranked.length; i++) expect(ranked[i]!.change!.pts).toBeGreaterThanOrEqual(ranked[i - 1]!.change!.pts);
    expect(r.slices.filter((s) => s.too_few).every((s) => !s.change)).toBe(true);
  });
  it("calls a drop real only after correction, and a run alone is ranked by its worst rate", () => {
    const root = mkdtempSync(join(tmpdir(), "litmustest-slices-")); const evals = join(root, "evals"); cpSync(EXAMPLE, evals, { recursive: true });
    // make every frustrated customer's task fail in a copy of the later run
    const p = join(evals, "runs", "run_0041.json"); const run = JSON.parse(readFileSync(p, "utf8"));
    const tasks = JSON.parse(readFileSync(join(evals, "runs", "run_0040.json"), "utf8")).tasks;
    for (const [id, t] of Object.entries(run.tasks as Record<string, any>)) { if (id.endsWith("_frustrated")) for (const tr of t.trials) { tr.pass = false; tr.infra_error = false; } else t.trials = tasks[id]?.trials ?? t.trials; }
    writeFileSync(p, JSON.stringify(run));
    const r = slices(evals, "run_0041", "run_0040"); const fr = r.slices.find((s) => s.label === "persona: frustrated")!;
    expect(fr.change!.real).toBe(true); expect(fr.change!.pts).toBeLessThan(-20); expect(r.slices[0]!.change!.pts).toBeLessThanOrEqual(fr.change!.pts);
    expect(r.slices.filter((s) => s.change?.real).every((s) => s.change!.p <= 0.05)).toBe(true);
    const alone = slices(evals, "run_0041"); expect(alone.slices.every((s) => s.change === null)).toBe(true);
    expect(() => slices(evals, "nope")).toThrow(/no run/);
  });
});

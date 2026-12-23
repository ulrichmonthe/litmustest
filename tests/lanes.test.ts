// Choosing what people review (docs/stories/next-design.md §3): a batch has a priority lane (what production flagged)
// and a random lane; every label records its lane; and only random-lane labels reach a judge's test split.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse as parseYaml, stringify as yaml } from "yaml";
import { makeSplits, labelsFor } from "../packages/cli/src/calibrate.ts";
import { monitor } from "../packages/cli/src/monitor.ts";
import { sample } from "../packages/cli/src/sample.ts";
import { App } from "../packages/cli/src/server/app.ts";
import { SchemaSet } from "../packages/cli/src/schemas.ts";
import { validateEvals } from "../packages/cli/src/validate.ts";
vi.setConfig({ testTimeout: 120_000 });

const SAMPLE = join(import.meta.dirname, "..", "examples", "support-agent");

describe("splits", () => {
  it("never puts a priority-lane label in the test split, and still gives the random ones their 40%", () => {
    const labels = new Map<string, { label: "Pass" | "Fail"; lane?: "random" | "priority" }>();
    for (let i = 0; i < 40; i++) labels.set(`r${i}`, { label: i % 2 ? "Pass" : "Fail" });
    for (let i = 0; i < 40; i++) labels.set(`p${i}`, { label: i % 2 ? "Pass" : "Fail", lane: "priority" });
    const s = makeSplits("tone", labels);
    expect(s.test.some((id) => id.startsWith("p"))).toBe(false);
    expect(s.test.length).toBe(16); // 40% of the 40 random labels
    expect([...s.train, ...s.dev].filter((id) => id.startsWith("p"))).toHaveLength(40);
    // older labels with no lane count as random, so existing splits keep their shape
    const old = new Map([...labels].filter(([id]) => id.startsWith("r")));
    expect(makeSplits("tone", old).test).toEqual(s.test);
  });
});

describe("a batch with two lanes", () => {
  let repo: string; let evals: string;
  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), "litmustest-lanes-")); evals = join(repo, "evals");
    cpSync(join(SAMPLE, "evals"), evals, { recursive: true }); // the example has ingested its own traces already, so production here is the same conversations under new ids
    writeFileSync(join(repo, "support.jsonl"), readFileSync(join(SAMPLE, "traces", "support.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => { const o = JSON.parse(l); o.id = o.id.replace("tr_", "tr_9"); return JSON.stringify(o); }).join("\n") + "\n");
    const c = parseYaml(readFileSync(join(evals, "litmustest.yaml"), "utf8")); c.sources.traces.path = "support.jsonl"; c.sources.sampler.random_share = 0.3; writeFileSync(join(evals, "litmustest.yaml"), yaml(c));
    execFileSync("git", ["init", "-q"], { cwd: repo });
    // production scored 100 traces; the tone judge failed about a third of them
    await monitor({ evalsDir: evals, date: "2026-12-20", perDay: 100, judgeAsk: async (_s, user) => { const n = Number(/Trace to judge · tr_9(\d+)/.exec(user)![1]); return JSON.stringify({ critique: "c", result: n % 3 === 0 ? "Fail" : "Pass" }); } });
  });
  it("fills 70% with what production flagged, then draws the rest at random, and the batch validates", async () => {
    const r = await sample({ evalsDir: evals, size: 20, batch: "lanes", now: new Date("2026-12-21T00:00:00Z") });
    const b = parseYaml(readFileSync(join(evals, "batches", "lanes.yaml"), "utf8").replace(/^#.*\n/, ""));
    const pri = b.items.filter((i: any) => i.lane === "priority"); const rnd = b.items.filter((i: any) => i.lane !== "priority");
    expect(pri).toHaveLength(14); expect(rnd).toHaveLength(6);
    expect(pri.every((i: any) => i.reason === "flagged" && i.why === "failed in production: tone_mismatch")).toBe(true);
    expect(new SchemaSet().check("batch", b)).toEqual([]); expect(validateEvals(evals).errors).toBe(0); void r;
  });
  it("a label copies its lane from the batch, and calibration keeps it out of test", () => {
    const b = parseYaml(readFileSync(join(evals, "batches", "lanes.yaml"), "utf8").replace(/^#.*\n/, ""));
    const app = new App(evals); const p = b.items.find((i: any) => i.lane === "priority"); const q = b.items.find((i: any) => i.lane !== "priority");
    expect((app.appendLabel("lanes", { trace_id: p.trace_id, failure_mode: "tone_mismatch", label: "Fail", annotator: "ana" }).body as any).label.lane).toBe("priority");
    expect((app.appendLabel("lanes", { trace_id: q.trace_id, failure_mode: "tone_mismatch", label: "Pass", annotator: "ana" }).body as any).label.lane).toBe("random");
    expect(labelsFor(evals, "tone_mismatch").get(p.trace_id)!.lane).toBe("priority");
    expect(validateEvals(evals).errors).toBe(0);
  });
});

describe("priority order", () => {
  it("puts the most unsure first: Unknown, then probabilities by how near their cutoff, then a text judge's Fail, then a code check's", async () => {
    const { flaggedTraces } = await import("../packages/cli/src/monitor.ts");
    const repo = mkdtempSync(join(tmpdir(), "lt-order-")); const evals = join(repo, "evals");
    const { mkdirSync } = await import("node:fs"); mkdirSync(join(repo, ".litmustest", "transcripts", "monitor"), { recursive: true }); mkdirSync(evals);
    writeFileSync(join(evals, "litmustest.yaml"), "version: 1\n");
    const lines = [
      { trace_id: "tr_code", check: "refund_in_policy", verdict: "Fail" },
      { trace_id: "tr_text", check: "tone", verdict: "Fail", critique: "curt" },
      { trace_id: "tr_far", check: "missed_refund", verdict: "Fail", critique: "", score: 0.97, cutoff: 0.5 },
      { trace_id: "tr_near", check: "missed_refund", verdict: "Fail", critique: "", score: 0.58, cutoff: 0.5 },
      { trace_id: "tr_unsure", check: "tone", verdict: "Unknown", critique: "" },
      { trace_id: "tr_ok", check: "tone", verdict: "Pass", critique: "" },
    ];
    writeFileSync(join(repo, ".litmustest", "transcripts", "monitor", "2026-12-20.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const got = flaggedTraces(evals);
    expect([...got.keys()]).toEqual(["tr_unsure", "tr_near", "tr_far", "tr_text", "tr_code"]);
    expect(got.get("tr_near")).toMatch(/probability 0\.58/);
  });
});

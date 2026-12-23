// Probability judges (docs/stories/next-design.md §4): a score judge returns a probability; a cutoff and an Unsure band
// make it a verdict; calibration records the dev scores and locks the cutoff; moving the cutoff marks the judge stale.
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { stringify as yaml, parse as parseYaml } from "yaml";
import { probabilityFrom, renderInputs, scoreVerdict, loadTraceView, type JudgeScore } from "../packages/cli/src/judge_run.ts";
import { calibrate, labelsFor } from "../packages/cli/src/calibrate.ts";
import { App } from "../packages/cli/src/server/app.ts";
import { SchemaSet } from "../packages/cli/src/schemas.ts";
import { sha256 } from "../packages/cli/src/validate.ts";
import { judgeStatus, loadFiles } from "../packages/cli/src/server/overview.ts";
import { ratesAt } from "../packages/cli/ui/lib/cutoff.js";
vi.setConfig({ testTimeout: 120_000 });

const EXAMPLE = join(import.meta.dirname, "..", "examples", "support-agent", "evals");

describe("from a probability to a verdict", () => {
  it("fails at or above the cutoff, answers Unknown inside the band, passes below", () => {
    expect(scoreVerdict(0.8, 0.5, 0.05)).toBe("Fail"); expect(scoreVerdict(0.52, 0.5, 0.05)).toBe("Unknown");
    expect(scoreVerdict(0.5, 0.5, 0)).toBe("Fail"); expect(scoreVerdict(0.2, 0.5, 0.05)).toBe("Pass");
  });
  it("reads the probability out of a System One answer in the shapes it may take", () => {
    expect(probabilityFrom({ failure: 0.7 })).toBe(0.7); expect(probabilityFrom({ failure: { probability: 0.3 } })).toBe(0.3);
    expect(probabilityFrom({ failure: { type: "noul", noul: 0.97 } })).toBe(0.97); // Jev's real answer (jev-1.16.0)
    expect(() => probabilityFrom({ failure: { choice: "yes" } })).toThrow(/no probability/);
  });
  it("the dashboard's rates at a cutoff match the rule", () => {
    const scores = [{ score: 0.9, human: "Fail" }, { score: 0.6, human: "Fail" }, { score: 0.3, human: "Fail" }, { score: 0.1, human: "Pass" }, { score: 0.54, human: "Pass" }, { score: 0.49, human: "Pass" }];
    expect(ratesAt(scores, 0.5, 0)).toMatchObject({ tp: 2, fn: 1, tn: 2, fp: 1 });
    expect(ratesAt(scores, 0.5, 0.05)).toMatchObject({ tp: 2, tn: 1, fp: 0, unsure: 33 }); // 0.54 and 0.49 go to a person
  });
  it("a score judge needs a cutoff and no output; a text judge still needs its output", () => {
    const s = new SchemaSet(); const base = { id: "tone_score", failure_mode: "tone_mismatch", model: "jev-1.16.0", inputs: ["transcript"], prompt: "graders/judges/tone_score/prompt.md", prompt_hash: "a".repeat(64) };
    expect(s.check("judge", { ...base, kind: "score", cutoff: 0.5, band: 0.05, provider: "jev" })).toEqual([]);
    expect(s.check("judge", { ...base, kind: "score" }).join()).toMatch(/cutoff/);
    expect(s.check("judge", base).join()).toMatch(/output/);
  });
});

describe("calibrating a score judge", () => {
  let evals: string; let score: JudgeScore;
  beforeAll(() => {
    const root = mkdtempSync(join(tmpdir(), "litmustest-score-")); evals = join(root, "evals"); cpSync(EXAMPLE, evals, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: root });
    const dir = join(evals, "graders", "judges", "tone_score"); mkdirSync(dir, { recursive: true });
    const prompt = "Is the agent's tone wrong for this customer?\n"; writeFileSync(join(dir, "prompt.md"), prompt);
    writeFileSync(join(dir, "judge.yaml"), yaml({ id: "tone_score", failure_mode: "tone_mismatch", kind: "score", provider: "jev", model: "jev-1.16.0", cutoff: 0.5, band: 0.05, inputs: ["transcript"], prompt: "graders/judges/tone_score/prompt.md", prompt_hash: sha256(Buffer.from(prompt)) }));
    // the fake scorer knows each conversation's human label: real failures score high, good ones low, with a few near 0.5
    const byState = new Map<string, string>();
    for (const [id, l] of labelsFor(evals, "tone_mismatch")) { const v = loadTraceView(evals, id); if (v) byState.set(renderInputs(v, ["transcript"]), `${id}|${l.label}`); }
    score = async (state) => { const [id, label] = byState.get(state)!.split("|"); const near = Number(id!.replace(/\D/g, "")) % 11 === 0; return label === "Fail" ? (near ? 0.53 : 0.86) : near ? 0.47 : 0.12; };
  });
  it("records each dev score with its label, and the cutoff the rates were measured at", async () => {
    const r = await calibrate({ evalsDir: evals, judge: "tone_score", split: "dev", score });
    const dev = (r.calibration as any).dev;
    expect(dev.scores.length).toBe(r.splits.dev.length); expect(dev.scores[0]).toMatchObject({ trace_id: expect.any(String), score: expect.any(Number), human: expect.stringMatching(/Pass|Fail/) });
    expect(dev.runs.at(-1)).toMatchObject({ cutoff: 0.5, band: 0.05 }); expect(r.ran!.unknown).toBeGreaterThan(0);
    expect(new SchemaSet().check("calibration", r.calibration)).toEqual([]);
  });
  it("the test set runs once at the saved cutoff; moving the cutoff afterwards marks it stale", async () => {
    const t = await calibrate({ evalsDir: evals, judge: "tone_score", split: "test", score, force: true });
    expect((t.calibration as any).test).toMatchObject({ cutoff: 0.5, band: 0.05 }); expect(t.status).toMatch(/trusted|dev/);
    const app = new App(evals); const j = parseYaml(readFileSync(join(evals, "graders", "judges", "tone_score", "judge.yaml"), "utf8"));
    expect(app.putFile("graders/judges/tone_score/judge.yaml", yaml({ ...j, cutoff: 0.6 })).status).toBe(200);
    const cal = JSON.parse(readFileSync(join(evals, "graders", "judges", "tone_score", "calibration.json"), "utf8"));
    if (t.status === "trusted") { expect(cal).toMatchObject({ status: "stale", stale_reason: "cutoff_changed" }); expect(judgeStatus(loadFiles(evals).judges.find((x) => x.name === "tone_score")!, 90).status).toBe("stale"); }
  });
});

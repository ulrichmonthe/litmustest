// Step-level scoring (docs/stories/next-design.md §1): a check with `at` runs on each step it matches, a judge on a step
// sees nothing after it, a step that never happened fails unless the check is optional, and the reference must pass.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse as parseYaml, stringify as yaml } from "yaml";
import { foldSteps, matchSteps, stepArg, viewUpTo } from "../packages/cli/src/steps.ts";
import { run, viewFromTrial } from "../packages/cli/src/run.ts";
import { validateEvals } from "../packages/cli/src/validate.ts";
import { SchemaSet } from "../packages/cli/src/schemas.ts";
import { trial } from "../packages/cli/src/server/transcripts.ts";
import { App } from "../packages/cli/src/server/app.ts";
vi.setConfig({ testTimeout: 120_000 });

const EXAMPLE = join(import.meta.dirname, "..", "examples", "support-agent", "evals");
const FAKE = join(import.meta.dirname, "fixtures", "agents", "fake_agent.mjs");
const TASK = "duplicate_charge_business_business";
const ref = JSON.parse(readFileSync(join(EXAMPLE, "refs", `${TASK}.json`), "utf8"));
const view = viewFromTrial(ref, "t");

describe("matching steps", () => {
  it("finds calls of a tool, replies and each of them, and narrows with nth", () => {
    expect(view.turns.map((t) => t.role)).toEqual(["user", "tool", "tool", "tool", "tool", "agent"]);
    expect(matchSteps(view, { tool: "process_refund" })).toEqual([3]);
    expect(matchSteps(view, { each: "tool_call" })).toEqual([1, 2, 3, 4]);
    expect(matchSteps(view, { each: "tool_call", nth: -1 })).toEqual([4]);
    expect(matchSteps(view, { turn: "agent" })).toEqual([5]);
    expect(matchSteps(view, { tool: "fetch_policy" })).toEqual([]);
    expect(stepArg(view, 3)).toMatchObject({ index: 3, role: "tool", tool: "process_refund", call: { name: "process_refund" } });
    expect(viewUpTo(view, 2).turns).toHaveLength(3); expect(viewUpTo(view, 2).calls).toHaveLength(2);
  });
  it("folds steps into one binary verdict", () => {
    expect(foldSteps([], { tool: "x" }, false)).toMatchObject({ pass: false, reason: expect.stringMatching(/never happened/) });
    expect(foldSteps([], { tool: "x" }, true)).toMatchObject({ pass: true, skipped: true });
    expect(foldSteps([{ step: 1, pass: true, reason: "" }, { step: 3, pass: false, reason: "too much" }], { each: "tool_call" }, false)).toMatchObject({ pass: false, step: 3, reason: "failed at step 4 (1 of 2 steps): too much" });
    expect(foldSteps([{ step: 1, pass: true, reason: "" }, { step: 3, pass: null, reason: "?" }], { each: "tool_call" }, false).pass).toBeNull();
  });
  it("the schema takes one of tool, turn or each, and refuses nth 0", () => {
    const s = new SchemaSet(); const base = { id: "x", type: "code", fn: "graders/code/x.py" };
    expect(s.check("check.code", { ...base, at: { tool: "process_refund", nth: 1 }, optional: true })).toEqual([]);
    expect(s.check("check.code", { ...base, at: { tool: "a", each: "tool_call" } }).length).toBeGreaterThan(0);
    expect(s.check("check.code", { ...base, at: { tool: "a", nth: 0 } }).length).toBeGreaterThan(0);
    expect(s.check("check.judge", { id: "t", type: "judge", failure_mode: "tone_mismatch", at: { each: "agent_turn" } })).toEqual([]);
  });
});

describe("running step checks", () => {
  let repo: string; let evals: string; const seen: string[] = [];
  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "litmustest-steps-")); evals = join(repo, "evals");
    cpSync(EXAMPLE, evals, { recursive: true }); for (const f of readdirSync(join(evals, "runs"))) rmSync(join(evals, "runs", f));
    writeFileSync(join(evals, "litmustest.yaml"), readFileSync(join(evals, "litmustest.yaml"), "utf8").replace(/command: .*\n/, `command: node ${FAKE}\n`));
    // a grader that reads the step it was given: the refund it judges must be a process_refund call with an amount
    writeFileSync(join(evals, "graders", "code", "refund_step.py"), "def check(trial, args):\n    s = args['step']\n    return s['tool'] == 'process_refund' and s['call']['name'] == 'process_refund'\n");
    const p = join(evals, "tasks", "regression", `${TASK}.yaml`); const t = parseYaml(readFileSync(p, "utf8"));
    t.checks.push({ id: "refund_step", type: "code", fn: "graders/code/refund_step.py", at: { tool: "process_refund" } });
    t.checks.push({ id: "policy_read", type: "code", fn: "graders/code/refund_step.py", at: { tool: "fetch_policy" }, optional: true });
    writeFileSync(p, yaml(t));
    execFileSync("git", ["init", "-q"], { cwd: repo });
  });
  it("the reference passes them under validate --deep, and a step that never happens fails it unless optional", () => {
    expect(validateEvals(evals, { deep: true, deepOnly: TASK }).problems.filter((x) => x.level === "error")).toEqual([]);
    const p = join(evals, "tasks", "regression", `${TASK}.yaml`); const t = parseYaml(readFileSync(p, "utf8"));
    const strict = structuredClone(t); strict.checks.find((c: any) => c.id === "policy_read").optional = false; writeFileSync(p, yaml(strict));
    expect(validateEvals(evals, { deep: true, deepOnly: TASK }).problems.map((x) => x.message).join("\n")).toMatch(/policy_read.*each call of fetch_policy never happens in the reference/);
    writeFileSync(p, yaml(t));
  });
  it("grades each matched step, records where, and a judge on a step sees nothing after it", async () => {
    const p = join(evals, "tasks", "regression", `${TASK}.yaml`); const t = parseYaml(readFileSync(p, "utf8"));
    t.checks.push({ id: "tone_each_call", type: "judge", failure_mode: "tone_mismatch", at: { each: "tool_call" } }); writeFileSync(p, yaml(t));
    // trust the tone judge for this test, so its verdicts count
    const cal = join(evals, "graders", "judges", "tone_mismatch", "calibration.json"); const c = JSON.parse(readFileSync(cal, "utf8")); c.status = "trusted"; writeFileSync(cal, JSON.stringify(c));
    const judgeAsk = async (_s: string, user: string) => { const own = user.split("### Trace to judge").pop()!; seen.push(own); return JSON.stringify({ critique: "ok", result: /send_confirmation/.test(own) ? "Fail" : "Pass" }); };
    const r = await run({ evalsDir: evals, tasks: [TASK], trials: 1, runId: "run_steps", judgeAsk });
    const g = r.trials[0]!.grades;
    expect(g.find((x) => x.check === "refund_step")).toMatchObject({ pass: true, at: "each call of process_refund", steps: [{ step: 3, pass: true }] });
    expect(g.find((x) => x.check === "policy_read")).toMatchObject({ pass: true, reason: expect.stringMatching(/skipped/) });
    const tone = g.find((x) => x.check === "tone_each_call")!;
    expect(tone.steps!.map((x) => x.step)).toEqual([1, 2, 3, 4]); expect(tone.pass).toBe(false); expect(tone.step).toBe(4);
    // four calls, each seeing one more tool turn than the last, and none seeing the agent's final reply
    // the task's own whole-trial tone check sees the final reply; the four step calls never do
    const steps = seen.filter((x) => !/AGENT:/.test(x)); expect(seen.length - steps.length).toBe(1);
    expect(steps.map((x) => (x.match(/\[tool /g) ?? []).length).sort()).toEqual([1, 2, 3, 4]);
    const trialSummary = (r.summary.tasks as any)[TASK].trials[0];
    expect(trialSummary.failed_at_step).toBe(4); expect(trialSummary.failed_checks).toContain("tone_each_call");
    expect(new SchemaSet().check("run_summary", r.summary)).toEqual([]);
    // the trial page reads the same steps
    const body = (await trial(new App(evals), "run_steps", TASK, 1)).body as any;
    expect(body.grades.find((x: any) => x.check === "tone_each_call").steps).toHaveLength(4);
  });
});

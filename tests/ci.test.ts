// docs/stories/pr-evals.md: evals on the pull requests that change behaviour. Every acceptance check that can run
// without GitHub runs here, against a copy of examples/support-agent with the fake agent and a fake gh.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parse as parseYaml, stringify as yaml } from "yaml";
import { authorize, ci, prHeader, workflow } from "../packages/cli/src/ci.ts";
import { appendSkip, COMMENT_MARKER, pullHistory, readSkips, upsertComment } from "../packages/cli/src/ci_history.ts";
import { globRegex, matchPaths, parseRunComment, planFromEvent, type Gh } from "../packages/cli/src/ci_trigger.ts";
import { calibrateNoise, gateProposals, noiseCheck, readCalibration, applyGateProposals } from "../packages/cli/src/ci_calibrate.ts";
import { detectAiPaths, filterMisses, reviewMiss, triggerReport } from "../packages/cli/src/ci_detect.ts";
import { branchFor, run } from "../packages/cli/src/run.ts";
import { App } from "../packages/cli/src/server/app.ts";
import { loadFiles } from "../packages/cli/src/server/overview.ts";
import { doctor } from "../packages/cli/src/graduate.ts";
import { home } from "../packages/cli/src/server/home.ts";
import { validateEvals } from "../packages/cli/src/validate.ts";
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const ROOT = join(import.meta.dirname, "..");
const SAMPLE = join(ROOT, "examples", "support-agent");
const FAKE = join(import.meta.dirname, "fixtures", "agents", "fake_agent.mjs");
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A git repo holding a copy of the example's evals with the fake agent; `runs` keeps or drops the seeded runs. */
function repo(o: { runs?: boolean; config?: (c: any) => void } = {}): { root: string; evals: string } {
  const root = mkdtempSync(join(tmpdir(), "litmustest-ci-")); const evals = join(root, "evals");
  cpSync(join(SAMPLE, "evals"), evals, { recursive: true });
  if (!o.runs) for (const f of readdirSync(join(evals, "runs"))) rmSync(join(evals, "runs", f));
  const c = parseYaml(readFileSync(join(evals, "litmustest.yaml"), "utf8")); c.agent = { command: `node ${FAKE}` }; c.runs.concurrency = 8; o.config?.(c);
  writeFileSync(join(evals, "litmustest.yaml"), yaml(c));
  git(root, "init", "-q", "-b", "main"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "seed");
  return { root, evals };
}
const noEnv = { PATH: process.env.PATH };
/** A judge that passes everything, so the fake agent's planted failures are the only ones (no model key in tests). */
const judgeAsk = async () => JSON.stringify({ critique: "fine", result: "Pass" });

/** A fake gh: records every call, answers the few things litmustest asks. */
function fakeGh(o: { permission?: string; comments?: { id: number; body: string }[]; artifact?: (dir: string) => void } = {}) {
  const calls: { args: string[]; input?: string }[] = []; const comments = o.comments ?? [];
  const gh: Gh = (args, input) => {
    calls.push({ args, input });
    if (args[0] === "run" && args[1] === "list") return JSON.stringify([{ databaseId: 900, status: "completed" }, { databaseId: 899, status: "completed" }]);
    if (args[0] === "run" && args[1] === "download") { if (!o.artifact || args[2] !== "900") throw new Error("no artifact"); o.artifact(args[args.indexOf("--dir") + 1]!); return ""; }
    if (args[0] === "api" && args.some((a) => a.endsWith("/permission"))) return `${o.permission ?? "read"}\n`;
    if (args[0] === "api" && args[1] === "--paginate") return comments.filter((c) => c.body.includes(COMMENT_MARKER)).map((c) => c.id).join("\n");
    if (args[0] === "api" && args[2] === "PATCH") { const id = Number(args[3]!.split("/").pop()); const c = comments.find((x) => x.id === id)!; c.body = JSON.parse(input!).body; return "{}"; }
    if (args[0] === "api" && args[2] === "POST") { comments.push({ id: 100 + comments.length, body: JSON.parse(input!).body }); return "{}"; }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  return { gh, calls, comments };
}

describe("Epic 0: CI fixes", () => {
  it("P0-S1 records the pull request's branch on a detached checkout, the push branch, else git's", () => {
    const { root } = repo(); git(root, "checkout", "-q", "--detach");
    expect(branchFor(root, { GITHUB_HEAD_REF: "prompt-tweak", GITHUB_REF_NAME: "42/merge" })).toBe("prompt-tweak");
    expect(branchFor(root, { GITHUB_REF_NAME: "main" })).toBe("main");
    expect(branchFor(root, {})).toBeUndefined();
    git(root, "checkout", "-q", "main"); expect(branchFor(root, { GITHUB_REF_NAME: "42/merge" })).toBe("main");
  });
  it("P0-S1 a run in a detached pull-request checkout names the PR's branch in its summary", async () => {
    const { root, evals } = repo(); git(root, "checkout", "-q", "--detach");
    const r = await run({ evalsDir: evals, suites: ["regression"], trials: 1, dryRun: true, runId: "run_pr", env: { GITHUB_HEAD_REF: "prompt-tweak", GITHUB_REF_NAME: "42/merge" } });
    expect(r.summary.branch).toBe("prompt-tweak");
  });
  it("P0-S2 the workflow keeps main's runs and the skips as a 90-day artifact, on pushes to main and nightly", () => {
    const w = workflow();
    expect(w).toMatch(/push:\n {4}branches: \[main\]/); expect(w).toContain("name: litmustest-history"); expect(w).toContain("retention-days: 90");
    expect(w).toContain("evals/runs"); expect(w).toContain("evals/ci"); expect(w).toContain('cron: "0 3 * * *"');
    expect(workflow({ nightly: false })).not.toContain("schedule:");
    const c = workflow({ history: "commit" }); expect(c).toContain("contents: write"); expect(c).toContain("git add evals/runs");
  });
  it("P0-S2 a pull request fetches main's latest run from the artifact when none is committed, and says which", async () => {
    const { evals } = repo();
    const main = await run({ evalsDir: evals, suites: ["regression"], trials: 2, runId: "run_main_1", env: { LITMUSTEST_BRANCH: "main" } });
    const saved = readFileSync(main.path, "utf8"); rmSync(main.path);
    const { gh, calls } = fakeGh({ artifact: (dir) => { mkdirSync(join(dir, "runs"), { recursive: true }); writeFileSync(join(dir, "runs", "run_main_1.json"), saved); mkdirSync(join(dir, "ci")); writeFileSync(join(dir, "ci", "skips.jsonl"), JSON.stringify({ pr: 3, commit: "abcdef1", files: ["web/a.css"], at: "2026-12-01T00:00:00Z" }) + "\n"); } });
    const r = await ci({ evalsDir: evals, gh, env: { ...noEnv, GITHUB_ACTIONS: "true", GITHUB_BASE_REF: "main", GITHUB_HEAD_REF: "feature", GITHUB_RUN_ID: "901" }, trials: 2 });
    expect(calls.some((c) => c.args[1] === "download" && c.args[2] === "900")).toBe(true);
    expect(r.base).toBe("run_main_1"); expect(r.history).toMatch(/history from workflow run 900: 1 run summaries, 1 skips/);
    expect(r.markdown).toContain("Compared with run_main_1, kept in the litmustest-history artifact.");
    expect(readSkips(evals).map((s) => s.pr)).toEqual([3]);
    // a second pull keeps what is already there
    expect(pullHistory(evals, { gh, env: {} }).runs).toEqual([]);
  });
  it("P0-S2 with no base anywhere the comment says so in one line", async () => {
    const { evals } = repo();
    const r = await ci({ evalsDir: evals, gh: fakeGh().gh, env: noEnv, trials: 1, suites: ["capability"] });
    expect(r.base).toBeUndefined(); expect(r.markdown).toContain("Nothing to compare against yet");
  });
  it("P0-S3 a first run below min_pass_rate fails; the drop gate says there is nothing to compare yet", async () => {
    const { evals } = repo();
    const r = await ci({ evalsDir: evals, gh: fakeGh().gh, env: noEnv, trials: 2 });
    const reg = (loadFiles(evals).runs[0]!.suites as any).regression.pass_rate;
    expect(reg).toBeLessThan(95);
    expect(r.passed).toBe(false); expect(r.decision).toBe("hold");
    expect(r.markdown).toMatch(/\| regression \| .*❌ pass rate .* below the 95% gate/);
    expect(r.markdown.split("\n")[1]).toMatch(/^\*\*Hold\*\*: /);
  });
});

describe("Epic 1: when evals run", () => {
  it("globs: ** crosses folders, * does not, a trailing slash is a folder", () => {
    expect(globRegex("src/**/*.ts").test("src/a/b/c.ts")).toBe(true); expect(globRegex("src/*.ts").test("src/a/b.ts")).toBe(false);
    expect(globRegex("prompts/").test("prompts/x/y.md")).toBe(true); expect(globRegex("**/prompt.md").test("prompt.md")).toBe(true);
    expect(matchPaths(["web/a.css", "src/agent.ts"], ["src/agent.ts", "prompts/**"])).toEqual(["src/agent.ts"]);
  });
  it("P1-S1/P1-S2 a pull request that touches no AI path is skipped fast, logged, and said on the PR; one that does runs", async () => {
    const { evals } = repo({ runs: true, config: (c) => { c.ci = { pr_comment: true, triggers: { ai_paths: ["src/agent.ts", "prompt.md"] } }; } });
    const { gh, comments, calls } = fakeGh({ comments: [{ id: 7, body: "a person's comment" }] });
    const t0 = Date.now();
    const s = await ci({ evalsDir: evals, gh, comment: true, prNumber: "42", repo: "acme/app", env: noEnv, changedFiles: ["web/a.css", "README.md"] });
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(s.skipped).toBe(true); expect(s.passed).toBe(true); expect(s.run_id).toBeUndefined();
    expect(readdirSync(join(evals, "runs"))).toHaveLength(2); // nothing ran
    const line = readSkips(evals).at(-1)!; expect(line.pr).toBe(42); expect(line.files).toEqual(["web/a.css", "README.md"]);
    expect(s.markdown.split("\n")[1]).toBe("**Skipped**: this pull request touches none of the 2 AI paths, so the evals did not run. Comment `/litmustest run` to run them anyway. The list is on Cover, under AI paths.");
    expect(comments).toHaveLength(2); expect(comments[1]!.body).toContain(COMMENT_MARKER);
    // the next push edits the same comment
    await ci({ evalsDir: evals, gh, comment: true, prNumber: "42", repo: "acme/app", env: noEnv, changedFiles: ["web/b.css"] });
    expect(comments).toHaveLength(2); expect(calls.filter((c) => c.args[2] === "PATCH")).toHaveLength(1); expect(comments[1]!.body).toContain("1 changed file, none on the 2 AI paths");
    expect(validateEvals(evals).errors).toBe(0);
    // touching an AI path runs, and the summary says which
    const r = await ci({ evalsDir: evals, gh, comment: true, prNumber: "42", repo: "acme/app", env: noEnv, changedFiles: ["src/agent.ts", "web/a.css"], trials: 2 });
    expect(r.skipped).toBeUndefined(); expect(r.trigger).toMatchObject({ kind: "paths", paths: ["src/agent.ts"], pr: 42 });
    expect((loadFiles(evals).runs.find((x) => x.run_id === r.run_id)!.trigger as any).paths).toEqual(["src/agent.ts"]);
    expect(r.markdown.split("\n")[3]).toBe("Ran because this pull request touches src/agent.ts.");
  });
  it("P1-S1 with no AI paths every pull request runs, and the comment suggests ci detect", async () => {
    const { evals } = repo({ runs: true });
    const r = await ci({ evalsDir: evals, gh: fakeGh().gh, env: noEnv, changedFiles: ["web/a.css"], trials: 1, suites: ["regression"] });
    expect(r.trigger).toMatchObject({ kind: "paths", paths: [] }); expect(r.markdown).toContain("litmustest ci detect proposes a list");
  });
  it("P1-S3 reads labels, /litmustest run comments and the Actions button from the event", () => {
    const pr = (labels: string[], extra = {}) => ({ name: "pull_request", payload: { action: "synchronize", pull_request: { number: 5, labels: labels.map((name) => ({ name })), head: { sha: "abcdef1234567" } }, sender: { login: "ana" }, ...extra } });
    expect(planFromEvent(pr([]), {}, ["main"])).toMatchObject({ mode: "paths", pr: 5 });
    expect(planFromEvent(pr(["evals:run"]), { GITHUB_ACTOR: "ana" }, ["main"])).toMatchObject({ mode: "request", via: "label", by: "ana", pr: 5 });
    expect(planFromEvent(pr([], { action: "labeled", label: { name: "evals:full" } }), {}, ["main"])).toMatchObject({ mode: "request", via: "label", all_suites: true });
    expect(planFromEvent({ name: "issue_comment", payload: { issue: { number: 9 }, comment: { body: "/litmustest run quality\nplease", user: { login: "bo" } } } }, {}, ["main"])).toMatchObject({ mode: "request", via: "comment", by: "bo", pr: 9, suites: ["quality"] });
    expect(planFromEvent({ name: "workflow_dispatch", payload: { inputs: { pr: "12", suites: "" } } }, { GITHUB_ACTOR: "cy" }, ["main"])).toMatchObject({ mode: "request", via: "button", by: "cy", pr: 12 });
    expect(planFromEvent({ name: "push", payload: {} }, { GITHUB_REF_NAME: "main" }, ["main"])).toMatchObject({ mode: "push", branch: "main" });
    expect(planFromEvent({ name: "schedule", payload: {} }, { GITHUB_REF_NAME: "main" }, ["main"])).toMatchObject({ mode: "nightly", all_suites: true });
    expect(parseRunComment("looks good")).toBeUndefined(); expect(parseRunComment("/litmustest run")).toEqual([]);
  });
  it("P1-S3 a comment needs write access: others get a reply and nothing runs", () => {
    const out = join(mkdtempSync(join(tmpdir(), "litmustest-out-")), "out");
    const no = fakeGh({ permission: "read" }); const r = authorize({ by: "stranger", pr: 4, repo: "acme/app", gh: no.gh, env: { GITHUB_OUTPUT: out } });
    expect(r).toMatchObject({ allowed: false, replied: true }); expect(no.comments[0]!.body).toContain("needs write access"); expect(readFileSync(out, "utf8")).toBe("allowed=false\n");
    const yes = fakeGh({ permission: "write" }); expect(authorize({ by: "ana", pr: 4, repo: "acme/app", gh: yes.gh, env: {} })).toMatchObject({ allowed: true }); expect(yes.comments).toHaveLength(0);
  });
  it("P1-S3 a forced run on a pull request that touches no AI path is a real gate, with the same comment and a 'by request' line", async () => {
    const { evals } = repo({ runs: true, config: (c) => { c.ci = { triggers: { ai_paths: ["src/agent.ts"] } }; } });
    const ev = join(mkdtempSync(join(tmpdir(), "litmustest-ev-")), "event.json");
    writeFileSync(ev, JSON.stringify({ issue: { number: 8, pull_request: {} }, comment: { body: "/litmustest run", user: { login: "ana" } } }));
    const r = await ci({ evalsDir: evals, gh: fakeGh().gh, env: { ...noEnv, GITHUB_EVENT_NAME: "issue_comment", GITHUB_EVENT_PATH: ev, GITHUB_BASE_REF: "main" }, changedFiles: ["web/a.css"], trials: 2 });
    expect(r.skipped).toBeUndefined(); expect(r.trigger).toMatchObject({ kind: "request", by: "ana", via: "comment", pr: 8 });
    expect(r.markdown).toContain("Run by request of ana via comment.");
    expect(r.passed).toBe(false); // the fake agent fails regression's gate, and a forced run still blocks
  });
  it("P1-S4 the nightly runs every suite and records it", async () => {
    const { evals } = repo({ runs: true });
    const r = await ci({ evalsDir: evals, gh: fakeGh().gh, env: { ...noEnv, GITHUB_EVENT_NAME: "schedule", GITHUB_REF_NAME: "main" }, trials: 1 });
    const s = loadFiles(evals).runs.find((x) => x.run_id === r.run_id)!;
    expect((s.trigger as any).kind).toBe("nightly"); expect(Object.keys(s.suites as object).sort()).toEqual(["capability", "quality", "regression"]);
    expect(r.markdown).toContain("The nightly run of every suite on main.");
  });
});

describe("Epic 2: the PR comment and Ship", () => {
  it("P2-S1 the decision comes first, then the trigger, then today's comparison; Ship's API carries the same lines", async () => {
    const { evals } = repo({ runs: true });
    const r = await ci({ evalsDir: evals, gh: fakeGh().gh, env: noEnv, force: true, by: "ana", trials: 1, suites: ["regression"], base: "run_0041" });
    const lines = r.markdown.split("\n");
    expect(lines[0]).toBe(COMMENT_MARKER); expect(lines[1]).toMatch(/^\*\*(Hold|Safe to merge)\*\*: /); expect(lines[3]).toBe("Run by request of ana via cli.");
    expect(r.markdown).toContain(`### litmustest: ${r.run_id} vs run_0041`); expect(r.markdown).toContain("| Suite | A | B |"); expect(r.markdown).toContain("Cost $");
    const body = new App(evals).compare("run_0041", r.run_id!).body as any;
    expect(`**${body.header.title}**: ${body.header.line1}`).toBe(lines[1]); expect(body.header.line2).toBe(lines[3]); expect(body.trigger.kind).toBe("request");
    // a skipped commit has a header of its own
    appendSkip(evals, { pr: 6, commit: "abcdef1", files: ["a.css"], at: "2026-12-18T00:00:00Z" });
    expect(prHeader(evals, { skip: "abcdef1" })!.title).toBe("Skipped");
  });
});

describe("Epic 3: the noise floor", () => {
  let evals: string;
  beforeAll(async () => {
    ({ evals } = repo({ config: (c) => { c.agent.model = "claude-opus-5-5"; c.gates.regression.max_drop_pts = 1; } }));
    const r = await calibrateNoise({ evalsDir: evals, suites: ["regression"], repeats: 3, trials: 3, judgeAsk });
    new App(evals).wrote([r.path]);
  });
  it("P3-S1 measures pass rates, spread, the detectable drop, flaky tasks, cost and time, and keeps no runs", () => {
    const c = readCalibration(evals)!; const s = c.suites.regression!;
    expect(c.repeats).toBe(3); expect(c.status).toBe("measured"); expect(c.agent_model).toBe("claude-opus-5-5");
    expect(s.pass_rates).toHaveLength(3); expect(s.detectable_drop_pts).toBeGreaterThanOrEqual(1); expect(s.n_tasks).toBe(19); expect(s.trials).toBe(3);
    expect(s.flaky!.some((t) => t.endsWith("_first_time"))).toBe(true);
    expect(c.estimate!.cost_usd).toBeGreaterThan(0);
    expect(readdirSync(join(evals, "runs"))).toEqual([]);
  });
  it("P3-S1 is the only writer: set and the API refuse calibration.json", () => {
    const app = new App(evals);
    expect(() => app.putFile("ci/calibration.json", "{}")).toThrow(/litmustest ci calibrate only/);
    expect(() => app.putFiles([{ path: "ci/calibration.json", content: "{}" }])).toThrow(/cannot be written/);
    expect(() => app.putFile("ci/skips.jsonl", "")).toThrow(/append-only/);
  });
  it("P3-S2 proposes max_drop_pts at the detectable drop and a quarantine list, applied only on request", () => {
    const c = readCalibration(evals)!; const p = gateProposals(evals, c);
    if (c.suites.regression!.detectable_drop_pts > 1) expect(p.proposals.find((x) => x.change === "max_drop_pts")).toMatchObject({ file: "suites/regression.yaml", from: 1, to: c.suites.regression!.detectable_drop_pts });
    expect(p.proposals.find((x) => x.change === "quarantine")!.to).toEqual(expect.arrayContaining(c.suites.regression!.flaky!));
    expect(parseYaml(readFileSync(join(evals, "suites", "regression.yaml"), "utf8")).quarantine).toBeUndefined();
  });
  it("P3-S3 a gate tighter than the noise floor warns; an unmeasured suite says so with the command", () => {
    const f = loadFiles(evals); const cal = readCalibration(evals)!;
    const n = noiseCheck(cal, f, "regression"); if (cal.suites.regression!.detectable_drop_pts > 1) expect(n.state).toBe("tight");
    expect(noiseCheck(cal, f, "quality").state).toBe("not_measured");
  });
  it("P3-S4 changing the agent's model marks it stale through the server; gates stay on", () => {
    const app = new App(evals); const c = parseYaml(readFileSync(join(evals, "litmustest.yaml"), "utf8")); c.agent.model = "claude-sonnet-5-5";
    expect(app.putFile("litmustest.yaml", yaml(c)).status).toBe(200);
    expect(readCalibration(evals)).toMatchObject({ status: "stale", stale_reason: "model_changed" });
    expect(noiseCheck(readCalibration(evals), loadFiles(evals), "regression").state).toBe("stale");
    expect((doctor(evals).alerts as any[]).some((a) => a.kind === "Noise floor stale")).toBe(true);
    expect((home(evals).up_next as any[]).some((u) => u.term === "noise_floor")).toBe(true);
    const old = { ...readCalibration(evals)!, status: "measured" as const, agent_model: "claude-sonnet-5-5", measured_at: "2026-01-01T00:00:00Z" };
    expect(noiseCheck(old, loadFiles(evals), "regression", new Date("2026-12-18T00:00:00Z"))).toMatchObject({ state: "stale", reason: "too_old" });
  });
  it("P3-S2 --apply lands the proposal in Pending changes; quarantined tasks leave the suite's rate", async () => {
    const app = new App(evals); const r = applyGateProposals(app, readCalibration(evals)!); expect(r.status).toBe(200);
    const q = parseYaml(readFileSync(join(evals, "suites", "regression.yaml"), "utf8")).quarantine as string[]; expect(q.length).toBeGreaterThan(0);
    expect(app.pending.state().files.map((x) => x.path).some((p) => p.endsWith("suites/regression.yaml"))).toBe(true);
    const run2 = await run({ evalsDir: evals, suites: ["regression"], trials: 2, runId: "run_q", judgeAsk });
    expect((run2.summary.suites as any).regression.quarantined).toEqual(q); expect((run2.summary.suites as any).regression.n_tasks).toBe(19 - q.length);
    expect(Object.keys(run2.summary.tasks as object)).toEqual(expect.arrayContaining(q));
  });
});

describe("Epic 4: calibrating the trigger", () => {
  it("P4-S1 finds the sample's agent, prompt and tools, and not tests or the evals", () => {
    const d = detectAiPaths(join(SAMPLE, "evals")); const paths = d.paths.map((p) => p.path);
    for (const p of ["examples/support-agent/src/agent.ts", "examples/support-agent/prompt.md", "examples/support-agent/src/tools.ts"]) expect(paths).toContain(p);
    expect(paths.some((p) => /test|evals\/|packages\/cli/.test(p))).toBe(false);
    expect(paths).not.toContain("examples/support-agent/src/generate_traces.ts"); expect(paths).not.toContain("examples/support-agent/src/seed_evals.ts");
    expect(d.paths.find((p) => p.path.endsWith("agent.ts"))!.reasons.join(" ")).toMatch(/imports @anthropic-ai\/sdk/);
    expect(d.diff).toContain("+       - examples/support-agent/src/agent.ts");
  });
  it("P4-S2/P4-S3 a skipped PR merged before a nightly drop is a candidate; a person's miss proposes its file; the rates follow", async () => {
    const { root, evals } = repo({ runs: true });
    const a = git(root, "rev-parse", "--short", "HEAD");
    writeFileSync(join(root, "prompt.md"), "be curt\n"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "Tweak copy (#7)");
    const b = git(root, "rev-parse", "--short", "HEAD");
    appendSkip(evals, { pr: 7, commit: b, files: ["prompt.md", "web/a.css"], at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") });
    // two nightly runs: the same tasks, regression worse in the second
    const base = JSON.parse(readFileSync(join(evals, "runs", "run_0040.json"), "utf8"));
    const n1 = { ...base, run_id: "nightly_1", commit: a, started_at: new Date(Date.now() - 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z"), trigger: { kind: "nightly" } };
    const n2 = structuredClone({ ...base, run_id: "nightly_2", commit: b, started_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), trigger: { kind: "nightly" } });
    for (const t of Object.values(n2.tasks as Record<string, any>)) if (t.suite === "regression") for (const tr of t.trials) { tr.pass = false; tr.failed_checks = ["end_state"]; }
    writeFileSync(join(evals, "runs", "nightly_1.json"), JSON.stringify(n1)); writeFileSync(join(evals, "runs", "nightly_2.json"), JSON.stringify(n2));
    const c = filterMisses(evals); expect(c).toHaveLength(1); expect(c[0]).toMatchObject({ pr: 7, runs: ["nightly_1", "nightly_2"] }); expect(c[0]!.suites[0]!.name).toBe("regression");
    expect((doctor(evals).alerts as any[]).find((x) => x.kind === "Filter miss")!.href).toBe("#/cover/triggers");
    expect(doctor(evals).ci).toMatchObject({ skipped: 1, unreviewed: 1, misses: 0 });
    const app = new App(evals);
    expect(reviewMiss(app, { pr: 7, verdict: "miss", by: "ana" }).status).toBe(422); // two files: a person says which
    const r = reviewMiss(app, { pr: 7, verdict: "miss", path: "prompt.md", by: "ana" }); expect(r.status).toBe(200); expect((r.body as any).proposed).toBe("prompt.md");
    expect(parseYaml(readFileSync(join(evals, "litmustest.yaml"), "utf8")).ci.triggers.ai_paths).toEqual(["prompt.md"]);
    const rep = triggerReport(evals); expect(rep).toMatchObject({ skipped: 1, misses: 1, unreviewed: 0, miss_rate: 100, trusted: false }); expect(rep.miss_rate_ci!.high).toBe(100);
    expect(existsSync(join(evals, "ci", "reviews.jsonl"))).toBe(true); expect(validateEvals(evals).errors).toBe(0);
  });
});

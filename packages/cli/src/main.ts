#!/usr/bin/env node
import { alertTerm, meaningBlock, muted, plainLines, termList, termText } from "./glossary_cli.ts";
import { existsSync, readFileSync } from "node:fs";
import { explainRun, explainText } from "./explain_run.ts";
import { computeCoverage } from "./coverage.ts";
import { coverageText, underThresholds } from "./coverage_cli.ts";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import { fileURLToPath } from "node:url";
import { validateEvals, type Problem } from "./validate.ts";
import { initEvals } from "./init.ts";
import { ingest } from "./ingest.ts";
import { serve } from "./serve.ts";
import { Hosted, hostedFromEnv } from "./server/hosted.ts";
import { discover } from "./discover.ts";
import { App } from "./server/app.ts";
import { calibrate } from "./calibrate.ts";
import { draftCheck, draftJudge } from "./draft.ts";
import { run } from "./run.ts";
import { compareRuns, comparisonMarkdown, evaluateGates } from "./compare.ts";
import { authorize, ci, writeWorkflow } from "./ci.ts";
import { pullHistory } from "./ci_history.ts";
import { MONITOR_WORKFLOW, monitor, productionReport, sendToReview } from "./monitor.ts";
import { agreement, secondReadBatch } from "./agreement.ts";
import { slices } from "./slices.ts";
import { ghCli } from "./ci_trigger.ts";
import { applyGateProposals, calibrateNoise, gateProposals } from "./ci_calibrate.ts";
import { applyAiPaths, detectAiPaths, reviewMiss } from "./ci_detect.ts";
import { execFileSync } from "node:child_process";
import { sample, SAMPLER_WORKFLOW } from "./sample.ts";
import { applyGraduations, doctor, graduationProposals } from "./graduate.ts";
import { applyProposals, isWriteCommand, postComparison, writeCommand } from "./write_cli.ts";

// `litmustest explain | head` closes the pipe early; that is the reader being done, not an error.
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code === "EPIPE") process.exit(0); throw e; });

const VERSION: string = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8")).version;

const HELP = `litmustest ${VERSION}

Usage:
  litmustest init [--dir evals] [--project name] [--source file.jsonl] [--force]
      Scaffold an evals/ directory with litmustest.yaml, the folders, a README
      and three empty suites. Detects a JSONL trace source in the usual places.

  litmustest ingest <source> [--dir evals] [--size N] [--clusters K] [--seed S] [--batch name]
      Normalize traces to the internal shape under datasets/traces/, cluster
      them (TF-IDF + k-means, offline), and write a review batch of one
      representative per cluster plus a random draw to batches/<name>.yaml
      with a coverage report. Defaults come from sources.sampler in the config.

  litmustest discover [--dir evals] [--batch name] [--apply] [--only a,b] [--json]
      Group the reviewers' notes into failure modes with the model and show
      each proposed failure_modes/<name>.yaml as a diff. Nothing is written
      unless --apply, which saves the files (validated) as pending changes
      on the branch for a person to commit; --only saves just the named
      failure modes. Needs ANTHROPIC_API_KEY.

  litmustest run [--dir evals] [--suite s]... [--task id]... [--trials k] [--concurrency n] [--id run_id] [--dry-run] [--explain] [--explain-failures] [--json]
      Run each task k times in a fresh trial directory via agent.command
      from litmustest.yaml, grade every check (code, outcome, transcript,
      trusted judges), tag infra failures and exclude them, and write
      evals/runs/<run_id>.json with pass rates, intervals corrected for
      judge error, pass@1 and pass^k. Raw transcripts and grades go to the
      configured store. --dry-run grades the reference solutions instead
      of running the agent.
      --explain (also on compare, calibrate, doctor) prints what each number
      means here, in one muted sentence from the glossary, under its row.
      --explain-failures asks Claude to explain each failed task afterwards.

  litmustest slices <run> [--base run] [--dir evals] [--json]
      Pass rates by slice: persona, scenario and other input or trace
      metadata with 2 to 12 values, tags, suites and failure modes, each with
      its interval. With --base, each slice's change, called real only after
      correcting for how many slices were compared. Slices under 10 trials
      are listed but not ranked.

  litmustest coverage [--dir evals] [--gaps N] [--fail-under map=pct]... [--json]
      How much of the application the evals cover, on six maps: spec
      (test-case ids in your docs, from coverage.spec), surface (API routes
      or tools, from coverage.surface, matched against the calls the latest
      run's trials made), risk (failure modes by severity), traffic (the
      surface items your ingested traces used, by how often), code (lines
      that ran during the suites, from the report at coverage.code.report)
      and frontend (pages, from coverage.frontend). Each item is guarded,
      checked, planned or none. --fail-under spec=20 exits 1 when less than
      20% of spec items are checked or guarded.

  litmustest explain <term> [--dir evals] | explain --list
      What a term means, why it matters and what good looks like, then what
      it means in this repo (every judge, suite or task it applies to) with
      the next step. Aliases work: \`explain recall\` finds tpr. An unknown term
      exits 2 with the three closest. The same words as the dashboard's panel
      and the PR comment.

  litmustest explain [--dir evals] [--run id] [--task id]... [--all] [--force] [--no-model] [--json]
      Explain the failed trials of a run (the latest by default) in plain
      words: what was tested, what went wrong and at which step, what kind
      of failure it is, and what would make it pass. Claude adds its reading
      of the transcript and saves it in the run summary as an uncommitted
      change; --no-model prints the template only and writes nothing. One
      trial per task unless --all; --force re-explains. Needs a model token.

  litmustest compare <A> <B> [--dir evals] [--json] [--markdown] [--explain] [--comment] [--pr N]
      Paired comparison of two run summaries over their common tasks: per-suite
      delta with a bootstrap interval, significant or within noise; the flip
      list (Broke, Fixed, Flaky); failed checks by failure mode; cost, tokens,
      latency and infra deltas; and the gate verdict for B. --comment posts
      it on the branch's pull request, or --pr N (needs gh).

  litmustest ci [--dir evals] [--suite s]... [--base run_id] [--base-branch main] [--comment] [--pr N] [--repo owner/name] [--force] [--by name] [--all-suites] [--nightly] [--pull-history] [--json]
      Decide whether this pull request runs the evals, run them, compare with
      the base run (the latest on the base branch, else the latest), and exit 1
      when a gate is crossed. Inside GitHub Actions it reads the event: a pull
      request runs only when it touches ci.triggers.ai_paths (else it is
      skipped, the skip is logged in evals/ci/skips.jsonl and said on the PR);
      the evals:run or evals:full label, a /litmustest run comment and the
      Actions button run it anyway; a push to an always-on branch and the
      nightly schedule run every time. --force is a run by request from here.
      --comment posts one comment on the PR and edits it on later pushes (needs
      gh). In Actions it first downloads the litmustest-history artifact
      (--pull-history does it anywhere). Suites marked report_only never fail.

  litmustest ci --write-workflow [--force] [--dir evals]
      Scaffold .github/workflows/litmustest.yml: pull requests, labels,
      comments, the Actions button, pushes to main and the nightly
      (ci.nightly), with the history artifact kept 90 days.

  litmustest ci authorize --by login --pr N [--repo owner/name]
      For the workflow, before the pull request's code is checked out: may this
      person start the evals with a /litmustest run comment? Needs write access;
      others get a reply. Writes allowed=true|false to $GITHUB_OUTPUT.

  litmustest ci calibrate [--dir evals] [--suite s]... [--repeats 3] [--trials k] [--apply] [--json]
      Measure the noise floor: run each gated suite --repeats times on this
      unchanged commit and write evals/ci/calibration.json (the only writer):
      the pass rates, their spread, the smallest drop a comparison can call
      real, flaky tasks, and what one run costs and takes. Proposes
      max_drop_pts at or above that drop and a quarantine list for the flaky
      tasks; --apply saves the proposal as pending changes.

  litmustest ci detect [--dir evals] [--depth 2] [--apply] [--json]
      Propose ci.triggers.ai_paths from the code: files that import an LLM SDK
      or name a model, the prompt files they read, the files that define the
      tools in coverage.surface, and the files that import them, up to
      --depth. Prints each with its reason and the change; --apply saves it as
      a pending change.

  litmustest ci review <pr> miss|not_miss [--path file] [--note s] [--by name] [--dir evals] [--json]
      Decide on a filter-miss candidate (a skipped pull request merged between
      two nightly runs whose suites dropped). miss adds --path, the narrowest
      file, to ci.triggers.ai_paths as a pending change. Appended to
      evals/ci/reviews.jsonl. A person's decision: refused without a terminal
      unless --by says who decided.

  litmustest ci history [--dir evals] [--json]
      Download the newest litmustest-history artifact (needs gh) and merge its
      run summaries and skips in, to see CI's history locally.

  litmustest sample [--dir evals] [--if-due] [--size N] [--clusters K] [--since ISO] [--batch name] [--write-workflow]
      The production sampler: pull traces that arrived since the last batch
      from sources.traces (new lines in a JSONL source, or new traces from
      Langfuse or Braintrust) and ingest them as a dated review batch.
      --if-due only samples when sources.sampler.every says it is time.
      --write-workflow scaffolds a weekly GitHub Action that opens a PR.

  litmustest monitor [--dir evals] [--date YYYY-MM-DD] [--per-day N] [--json]
      Production monitoring: sample the day's new traces from sources.traces
      (one per kind of conversation, then at random), score them with every
      trusted judge and the checks under monitor.code, and write
      evals/monitor/<date>.json. Each trace's verdicts stay in the local
      transcript store. Needs a model token for the judges.

  litmustest monitor report [--dir evals] [--json]
      Each check's fail rate over the last monitor.window_days against the
      monitor.baseline_days before, with intervals, and the alerts: a
      significant rise, or a rate over monitor.max_fail_rate.

  litmustest monitor review <check> [--count 20] [--dir evals] [--json]
      Send a check's recent production failures to the review queue as a new
      batch in the priority lane, so people read them.

  litmustest monitor --write-workflow [--dir evals]
      Scaffold .github/workflows/litmustest-monitor.yml: score the sample
      every day and open a pull request with the summary.

  litmustest graduate [--dir evals] [--runs 3] [--apply] [--only a,b] [--json]
      Capability tasks that passed every trial in the last 3 runs are
      proposed for the regression suite; --apply moves them (task file and
      suite lists) as pending changes; --only moves just the named tasks.
      Reports capability saturation.

  litmustest doctor [--dir evals] [--json] [--explain]
      Eval health from the files: stale or untested judges, broken and
      flaky tasks, saturation, graduation candidates, unlabelled queue,
      and the next step.

  litmustest draft-judge <failure_mode> [--dir evals]
      Draft a judge from the labels: prompt.md with Fail/Pass criteria from
      the reviewers' notes, judge.yaml with three few-shot examples from the
      train split, and calibration.json with the splits (status untested).
      Lands uncommitted on the branch. Needs ANTHROPIC_API_KEY.

  litmustest draft-check <failure_mode> [--dir evals]
      Draft a Python code check for the failure mode plus a test, write a
      fixture of labelled trials under graders/code/fixtures/, run the test
      and report agreement with the labels. Needs ANTHROPIC_API_KEY.

  litmustest calibrate <judge> [--dir evals] [--split dev|test|none] [--force] [--explain] [--json]
      Split the judge's labels 15/45/40 (train/dev/test, test locked once
      drawn), run the judge on the dev split (freely) or the test split
      (once, after dev reaches the trust threshold), and write TPR, TNR,
      bootstrap intervals, the confusion matrix and the disagreements to
      calibration.json. --split none only refreshes splits and status.

  litmustest label <trace> pass|fail [--mode m]... [--note s] [--batch b] [--annotator name] [--resolves] [--dir evals] [--json]
      Append a person's label, the way the review queue does: one overall
      verdict, plus one Fail per --mode. Lands in labels/<batch>.jsonl (the
      newest batch holding the trace). A label is a person's judgement: with
      no terminal on stdin the command refuses unless --annotator says who
      decided. --resolves marks it as settling a disagreement between two
      reviewers. Skills and agents never run it.

  litmustest agreement [--dir evals] [--json]
      How well people agree, per failure mode: traces read by two reviewers,
      percent agreement and kappa (agreement beyond chance) with intervals,
      the disagreements and whether each is settled, and the judge's agreement
      with people beside them. Kappa under 0.6 means the definition is unclear.

  litmustest agreement second-read --by name [--max 50] [--dir evals] [--json]
      Write a blind review batch of second reads for one reviewer: traces in
      the review.second_read share that someone else labelled. The review
      queue hides other people's labels in it.

  litmustest triage <run> <task> <n> agent|grader|task|infra [--note s] [--by name] [--diverged-at turn] [--dir evals] [--json]
      Confirm or override why a trial failed; written to the run summary.
      --diverged-at marks the customer turn from which a replayed
      conversation no longer fit what the agent said.

  litmustest dispute <run> <task> <n> <check> pass|fail|skip [--note s] [--annotator name] [--dir evals] [--json]
      Disagree with a judge's verdict on a trial: the trial becomes a trace
      and your label is appended for that judge's failure mode. Human-only,
      like label.

  litmustest promote <trace> [--suite capability] [--id task_id] [--mode replay|simulate] [--dir evals] [--json]
      Turn a reviewed trace into a task: the task file, a reference drafted
      from what the agent did, and the suite entry, as one pending change.
      A conversation with several customer turns keeps all of them: replay
      plays them word for word (the default in regression), simulate has a
      simulated customer pursue a goal drafted from them (the default
      elsewhere). Prints the checks the drafted reference fails, for a person
      to fix.

  litmustest flip <A> <B> <task> --expected [--undo] [--note s] [--by name] [--dir evals] [--json]
      Mark a task that flipped between runs A and B as expected (or --undo).
      It explains the change in the comparison; it never waives a gate.

  litmustest mode new|set|merge|retire|add-notes <name> [into | trace...] [--definition s] [--severity high|med|low] [--owner o] [--dir evals] [--json]
      Create or edit a failure mode, merge it into another, or retire it.

  litmustest set <path> [key=value]... [--unset key]... [--from file] [--dir evals] [--json]
      The validated save behind every dashboard editor, for any file under
      evals/ (a task, a judge, litmustest.yaml): dotted keys on a YAML or
      JSON file, or the whole file with --from (- reads stdin). Refused when
      it breaks a schema or a cross-file rule; editing a judge's prompt or
      model marks its calibration stale. calibration.json and traces stay
      read-only.

  litmustest pending [status|commit|pr|discard] [paths...] [--diff] [--message m] [--slug s] [--title t] [--body b] [--all] [--dir evals] [--json]
      The Pending changes tray: list every uncommitted change under evals/,
      commit them to an evals/<slug> branch, open the pull request (needs
      gh), or discard named paths (--all for everything).

  litmustest prefs [key=true|false]... [--dir evals] [--json]
      Your own display preferences (plain_language); kept outside the repo.

  litmustest serve [--dir evals] [--port 4242] [--host 127.0.0.1]
      Local server over evals/: reads with content hashes, validated writes
      that land on an evals/<slug> branch, the Pending changes API (commit,
      open PR, discard), append-only labels, batches and traces for the
      review queue, and server-sent events from the file watcher. Listens
      on this machine only.

  litmustest serve --hosted --repo owner/name [--dir evals] [--port 4242] [--host 0.0.0.0] [--workdir path] [--base main]
      Hosted mode, for a team with no local checkout: the server clones the
      repository as a GitHub App, people sign in with GitHub, and every save
      is a commit on an evals/<slug> pull-request branch authored by the
      person who made it. Needs the LITMUSTEST_APP_* variables; see
      docs/HOSTED.md.

  litmustest validate [path] [--dir path] [--deep] [--json] [--quiet]
      Validate an evals/ directory (default: ./evals) against the schemas and
      the cross-file rules. --deep also runs each task's code, outcome and
      transcript checks against its reference solution. Exit 1 on any error.

  litmustest --version
  litmustest --help

See docs/SPEC.md for the method behind each command.
`;

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") { process.stdout.write(HELP); return 0; }
  if (cmd === "--version" || cmd === "-v") { process.stdout.write(VERSION + "\n"); return 0; }
  // `litmustest <command> --help` prints that command's part of the usage, not an "unknown flag" error.
  if (rest.includes("--help") || rest.includes("-h")) { const part = usageOf(cmd); if (part) { process.stdout.write(part); return 0; } }
  // Commands that only read used to answer "nothing needs attention" for a directory that is not there.
  if (["doctor", "coverage", "graduate", "compare"].includes(cmd)) { const i = rest.indexOf("--dir"); const dir = resolve(i >= 0 && rest[i + 1] ? rest[i + 1]! : "evals"); if (!existsSync(join(dir, "litmustest.yaml"))) { process.stderr.write(`${cmd}: no evals directory at ${dir} (no litmustest.yaml). Pass --dir <evals dir>, or run litmustest init.\n`); return 1; } }
  // Write commands may wait on the transcript store, so they set the exit code when they finish.
  if (isWriteCommand(cmd)) { void writeCommand(cmd, rest).then((c) => { process.exitCode = c ?? 0; }); return 0; }
  if (cmd === "init") return runInit(rest);
  if (cmd === "ingest") return runIngest(rest);
  if (cmd === "serve") { runServe(rest); return 0; }
  if (cmd === "discover") { runDiscover(rest); return 0; }
  if (cmd === "calibrate") { runCalibrate(rest); return 0; }
  if (cmd === "draft-judge" || cmd === "draft-check") { runDraft(cmd, rest); return 0; }
  if (cmd === "run") { runRun(rest); return 0; }
  if (cmd === "explain") return runExplain(rest);
  if (cmd === "coverage") return runCoverage(rest);
  if (cmd === "sample") { runSample(rest); return 0; }
  if (cmd === "graduate") return runGraduate(rest);
  if (cmd === "doctor") return runDoctor(rest);
  if (cmd === "compare") return runCompare(rest);
  if (cmd === "ci") { runCi(rest); return 0; }
  if (cmd === "monitor") { runMonitor(rest); return 0; }
  if (cmd === "agreement") return runAgreement(rest);
  if (cmd === "slices") return runSlices(rest);
  if (cmd !== "validate") { process.stderr.write(`unknown command '${cmd}'\n\n${HELP}`); return 2; }

  // validate takes the directory as an argument; --dir is accepted too, because every other command spells it that way.
  const di = rest.indexOf("--dir"); const dirFlag = di >= 0 ? rest[di + 1] : undefined; if (di >= 0) rest.splice(di, 2);
  if (di >= 0 && !dirFlag) { process.stderr.write("validate: --dir needs a path\n"); return 2; }
  const flags = new Set(rest.filter((a) => a.startsWith("--")));
  const unknown = [...flags].filter((f) => !["--deep", "--json", "--quiet"].includes(f));
  if (unknown.length) { process.stderr.write(`unknown flag ${unknown.join(", ")}\n`); return 2; }
  const path = resolve(dirFlag ?? rest.find((a) => !a.startsWith("--")) ?? "evals");

  const result = validateEvals(path, { deep: flags.has("--deep") });

  if (flags.has("--json")) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return result.errors ? 1 : 0;
  }
  const byFile = new Map<string, Problem[]>();
  for (const p of result.problems) byFile.set(p.file, [...(byFile.get(p.file) ?? []), p]);
  for (const [file, ps] of byFile) {
    process.stdout.write(`${file}\n`);
    for (const p of ps) {
      if (flags.has("--quiet") && p.level !== "error") continue;
      process.stdout.write(`  ${p.level.padEnd(7)} ${p.message}\n`);
    }
  }
  const infos = result.problems.length - result.errors - result.warnings;
  process.stdout.write(`${result.errors ? "FAIL" : "OK"}: ${result.files} files, ${result.errors} errors, ${result.warnings} warnings${infos ? `, ${infos} notes` : ""}\n`);
  return result.errors ? 1 : 0;
}

/** The usage paragraphs of one command, cut from HELP. */
function usageOf(cmd: string): string | undefined {
  const parts = HELP.split(/\n(?= {2}litmustest )/).filter((p) => p.startsWith(`  litmustest ${cmd} `) || p.startsWith(`  litmustest ${cmd}\n`));
  return parts.length ? `Usage:\n${parts.map((p) => p.replace(/\n\nSee docs\/SPEC\.md[\s\S]*$/, "").trimEnd()).join("\n\n")}\n` : undefined;
}

function opts(rest: string[], known: string[]): { values: Map<string, string>; flags: Set<string>; positional: string[] } {
  const values = new Map<string, string>(); const flags = new Set<string>(); const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("--")) { positional.push(a); continue; }
    if (!known.includes(a)) throw new Error(`unknown flag ${a}`);
    const next = rest[i + 1];
    if (["--force", "--json", "--apply", "--if-due", "--write-workflow", "--comment"].includes(a) || next === undefined || next.startsWith("--")) flags.add(a); else { values.set(a, next); i++; }
  }
  return { values, flags, positional };
}

/** --only a,b: the items to apply, or undefined for all of them. */
function onlyList(v: string | undefined): string[] | undefined { return v === undefined ? undefined : v.split(",").map((x) => x.trim()).filter(Boolean); }

function runInit(rest: string[]): number {
  try {
    const { values, flags } = opts(rest, ["--dir", "--project", "--source", "--force"]);
    const r = initEvals({ dir: values.get("--dir"), project: values.get("--project"), source: values.get("--source"), force: flags.has("--force") });
    process.stdout.write(`created ${r.files.length} files under ${r.dir}\n`);
    for (const n of r.notes) process.stdout.write(`  ${n}\n`);
    return 0;
  } catch (e) { process.stderr.write(`init: ${(e as Error).message}\n`); return 1; }
}

function runIngest(rest: string[]): number {
  try {
    const { values, flags, positional } = opts(rest, ["--dir", "--size", "--clusters", "--seed", "--batch", "--json"]);
    const source = positional[0];
    if (!source) { process.stderr.write("ingest: a source file is required\n"); return 2; }
    const num = (k: string) => (values.has(k) ? Number(values.get(k)) : undefined);
    const r = ingest({ evalsDir: values.get("--dir") ?? "evals", source, size: num("--size"), clusters: num("--clusters"), seed: num("--seed"), batch: values.get("--batch") });
    if (flags.has("--json")) { process.stdout.write(JSON.stringify({ ...r, warnings: Object.fromEntries(r.warnings) }, null, 2) + "\n"); return r.invalid.length ? 1 : 0; }
    process.stdout.write(`${r.traces} traces normalized: ${r.written} written, ${r.skipped} unchanged, ${r.invalid.length} invalid\n`);
    for (const [w, n] of r.warnings) process.stdout.write(`  warning ${w} (${n})\n`);
    for (const inv of r.invalid.slice(0, 10)) process.stdout.write(`  invalid ${inv.id}: ${inv.errors.join("; ")}\n`);
    const cov = r.coverage as { total_traces: number; sampled: number; clusters: { id: number; size: number; sampled: number; terms: string[] }[] };
    process.stdout.write(`batch ${(r.batch as { name: string }).name}: ${cov.sampled} of ${cov.total_traces} traces, ${cov.clusters.length} clusters\n`);
    for (const c of cov.clusters) process.stdout.write(`  cluster ${String(c.id).padStart(2)}  ${String(c.size).padStart(4)} traces  ${String(c.sampled).padStart(3)} sampled  ${c.terms.join(", ")}\n`);
    process.stdout.write(`wrote ${r.batchFile}\n`);
    return r.invalid.length ? 1 : 0;
  } catch (e) { process.stderr.write(`ingest: ${(e as Error).message}\n`); return 1; }
}

function runCompare(rest: string[]): number {
  try {
    const { values, flags, positional } = opts(rest, ["--dir", "--json", "--markdown", "--explain", "--comment", "--pr"]);
    const [a, b] = positional; if (!a || !b) { process.stderr.write("compare: two run ids are required\n"); return 2; }
    const dir = resolve(values.get("--dir") ?? "evals");
    const c = compareRuns(dir, a, b); const g = evaluateGates(c);
    if (flags.has("--comment")) return postComparison(dir, a, b, values.get("--pr"));
    if (flags.has("--json")) { process.stdout.write(JSON.stringify({ ...c, gates_passed: g.passed }, null, 2) + "\n"); return 0; }
    const explain = flags.has("--explain") ? (suite: string) => muted(plainLines(dir, [{ id: "gate", source: "delta", ctx: { a, b, suite } }])) : undefined;
    process.stdout.write(comparisonMarkdown(c, { explain }) + "\n");
    return g.passed ? 0 : 1;
  } catch (e) { process.stderr.write(`compare: ${(e as Error).message}\n`); return 1; }
}

function runCi(rest: string[]): void {
  const sub = ["authorize", "calibrate", "detect", "review", "history"].includes(rest[0] ?? "") ? rest.shift()! : undefined;
  const suites: string[] = []; const values = new Map<string, string>(); const flags = new Set<string>(); const positional: string[] = [];
  const BOOL = ["--comment", "--write-workflow", "--json", "--force", "--all-suites", "--nightly", "--pull-history", "--apply"];
  const VAL = ["--dir", "--base", "--base-branch", "--pr", "--repo", "--trials", "--by", "--repeats", "--depth", "--path", "--note"];
  for (let i = 0; i < rest.length; i++) { const a = rest[i]!; if (a === "--suite") suites.push(rest[++i]!); else if (BOOL.includes(a)) flags.add(a); else if (a.startsWith("--")) { if (!VAL.includes(a)) { process.stderr.write(`unknown flag ${a}\n`); process.exitCode = 2; return; } values.set(a, rest[++i]!); } else positional.push(a); }
  const evalsDir = resolve(values.get("--dir") ?? "evals");
  const fail = (e: Error) => { process.stderr.write(`ci${sub ? ` ${sub}` : ""}: ${e.message}\n`); process.exitCode = 1; };
  const out = (x: unknown, text: () => string) => process.stdout.write(flags.has("--json") ? JSON.stringify(x, null, 2) + "\n" : text());
  if (sub === "authorize") { const by = values.get("--by"), pr = Number(values.get("--pr")); if (!by || !pr) { process.stderr.write("ci authorize: --by and --pr are required\n"); process.exitCode = 2; return; } const r = authorize({ by, pr, repo: values.get("--repo") }); out(r, () => `${r.allowed ? "allowed" : "not allowed"}: ${by}${r.replied ? " (replied on the pull request)" : ""}${r.reason ? ` (${r.reason})` : ""}\n`); return; }
  if (sub === "history") { try { const r = pullHistory(evalsDir, { gh: ghCli(dirname(evalsDir)) }); out(r, () => r.from ? `merged workflow run ${r.from}: ${r.runs.length} run summaries (${r.runs.join(", ") || "none new"}), ${r.skips} skips\n` : `nothing merged: ${r.reason}\n`); } catch (e) { fail(e as Error); } return; }
  if (sub === "calibrate") { runCiCalibrate(evalsDir, suites, values, flags).catch(fail); return; }
  if (sub === "detect") { try { runCiDetect(evalsDir, values, flags); } catch (e) { fail(e as Error); } return; }
  if (sub === "review") { try { process.exitCode = runCiReview(evalsDir, positional, values, flags); } catch (e) { fail(e as Error); } return; }
  if (flags.has("--write-workflow")) { try { const p = writeWorkflow(dirname(evalsDir), undefined, evalsDir, { force: flags.has("--force") }); process.stdout.write(`wrote ${p}\nAdd ANTHROPIC_API_KEY to the repository secrets. Pull requests that touch ci.triggers.ai_paths run the evals; the label ${"evals:run"}, a /litmustest run comment or the Actions button run them on any other.\n`); } catch (e) { fail(e as Error); } return; }
  ci({ evalsDir, suites, base: values.get("--base"), baseBranch: values.get("--base-branch"), comment: flags.has("--comment"), prNumber: values.get("--pr"), repo: values.get("--repo"), trials: values.has("--trials") ? Number(values.get("--trials")) : undefined, force: flags.has("--force"), by: values.get("--by"), allSuites: flags.has("--all-suites"), nightly: flags.has("--nightly"), pullHistory: flags.has("--pull-history") ? true : undefined, onProgress: (e) => process.stderr.write(`\r  ${e.done}/${e.total} trials   `) })
    .then((r) => {
      process.stderr.write("\n");
      if (flags.has("--json")) process.stdout.write(JSON.stringify(r, null, 2) + "\n"); else process.stdout.write(r.markdown + "\n");
      if (r.history) process.stderr.write(`note: ${r.history}\n`);
      if (r.reason) process.stderr.write(`note: ${r.reason}\n`);
      if (r.posted) process.stderr.write(r.updated ? "updated the PR comment\n" : "posted as a PR comment\n");
      process.exitCode = r.passed ? 0 : 1;
      if (!r.passed) process.stderr.write("a gate was crossed\n");
    })
    .catch(fail);
}

async function runCiCalibrate(evalsDir: string, suites: string[], values: Map<string, string>, flags: Set<string>): Promise<void> {
  const r = await calibrateNoise({ evalsDir, suites, repeats: values.has("--repeats") ? Number(values.get("--repeats")) : undefined, trials: values.has("--trials") ? Number(values.get("--trials")) : undefined, onRepeat: (i, n) => process.stderr.write(`repeat ${i} of ${n}\n`), onProgress: flags.has("--json") ? undefined : (e) => process.stderr.write(`\r  ${e.done}/${e.total} trials   `) });
  const app = new App(evalsDir); app.wrote([r.path]);
  const p = flags.has("--apply") ? applyGateProposals(app, r.calibration) : { ...gateProposals(evalsDir, r.calibration), status: 200 };
  if (flags.has("--json")) { process.stdout.write(JSON.stringify({ ...r, proposals: p.proposals, notes: p.notes, applied: flags.has("--apply") && p.status === 200 }, null, 2) + "\n"); return; }
  process.stderr.write("\n");
  for (const [name, s] of Object.entries(r.calibration.suites)) {
    process.stdout.write(`${name.padEnd(12)} pass rates ${s.pass_rates.join(", ")}%  spread ${s.spread_pts} pts  a drop under ${s.detectable_drop_pts} pts may be chance (${s.n_tasks} tasks × ${s.trials} trials)\n`);
    if (s.flaky?.length) process.stdout.write(`${"".padEnd(13)}flaky with nothing changed: ${s.flaky.join(", ")}\n`);
  }
  if (r.calibration.estimate) process.stdout.write(`one pull-request run of these suites: about $${r.calibration.estimate.cost_usd.toFixed(2)} and ${Math.round(r.calibration.estimate.duration_s)}s\n`);
  for (const w of r.warnings) process.stdout.write(`  warning ${w}\n`);
  process.stdout.write(`wrote ${r.path}\n`);
  for (const x of p.proposals) process.stdout.write(`propose ${x.file}: ${x.suite} ${x.change} ${JSON.stringify(x.from)} -> ${JSON.stringify(x.to)} (${x.why})\n`);
  for (const n of p.notes) process.stdout.write(`  ${n}\n`);
  if (!p.proposals.length) process.stdout.write("No gate changes proposed.\n");
  else if (flags.has("--apply")) process.stdout.write(p.status === 200 ? "Saved as pending changes; review with git diff or the tray, then commit.\n" : `refused: ${JSON.stringify((p as { problems?: unknown }).problems)}\n`);
  else process.stdout.write("Nothing changed. Re-run with --apply to save the proposal as pending changes.\n");
}

function runCiDetect(evalsDir: string, values: Map<string, string>, flags: Set<string>): void {
  const d = detectAiPaths(evalsDir, { depth: values.has("--depth") ? Number(values.get("--depth")) : undefined });
  const applied = flags.has("--apply") ? applyAiPaths(new App(evalsDir), d.paths.map((p) => p.path)) : undefined;
  if (flags.has("--json")) { process.stdout.write(JSON.stringify({ ...d, applied }, null, 2) + "\n"); return; }
  process.stdout.write(`${d.paths.length} AI path${d.paths.length === 1 ? "" : "s"} under ${d.scanned} (${d.files} files read)\n`);
  for (const p of d.paths) process.stdout.write(`  ${p.path}\n      ${p.reasons.join("; ")}\n`);
  process.stdout.write(`\n${d.diff}\n`);
  if (applied) process.stdout.write(applied.status === 200 ? "Saved as a pending change to litmustest.yaml; review it, then commit.\n" : `refused: ${applied.message}\n`);
  else process.stdout.write(d.added.length || d.removed.length ? "Nothing written. Re-run with --apply to save it as a pending change.\n" : "ci.triggers.ai_paths already matches.\n");
}

function runCiReview(evalsDir: string, positional: string[], values: Map<string, string>, flags: Set<string>): number {
  const [pr, verdict] = positional;
  if (!pr || !/^\d+$/.test(pr) || (verdict !== "miss" && verdict !== "not_miss")) { process.stderr.write("ci review: give a pull request number and miss or not_miss\n"); return 2; }
  const by = values.get("--by") ?? (process.stdin.isTTY ? gitUserName(evalsDir) : undefined);
  if (!by) { process.stderr.write("ci review: a filter-miss decision is a person's; run it at a terminal, or say who decided with --by\n"); return 2; }
  const r = reviewMiss(new App(evalsDir), { pr: Number(pr), verdict, path: values.get("--path"), note: values.get("--note"), by });
  if (flags.has("--json")) process.stdout.write(JSON.stringify(r.body, null, 2) + "\n");
  else process.stdout.write(r.status === 200 ? `recorded ${verdict} for #${pr}${(r.body as { proposed?: string }).proposed ? `; ${(r.body as { proposed?: string }).proposed} proposed for ci.triggers.ai_paths as a pending change` : ""}\n` : `refused: ${(r.body as { message?: string }).message}\n`);
  return r.status === 200 ? 0 : 1;
}
function gitUserName(evalsDir: string): string | undefined { try { return execFileSync("git", ["config", "user.name"], { cwd: dirname(evalsDir), encoding: "utf8" }).trim() || undefined; } catch { return undefined; } }

function runMonitor(rest: string[]): void {
  const sub = ["report", "review"].includes(rest[0] ?? "") ? rest.shift()! : undefined;
  let parsed; try { parsed = opts(rest, ["--dir", "--date", "--per-day", "--count", "--json", "--write-workflow"]); } catch (e) { process.stderr.write(`monitor: ${(e as Error).message}\n`); process.exitCode = 2; return; }
  const { values, flags, positional } = parsed; const evalsDir = resolve(values.get("--dir") ?? "evals");
  const fail = (e: Error) => { process.stderr.write(`monitor${sub ? ` ${sub}` : ""}: ${e.message}\n`); process.exitCode = 1; };
  const json = flags.has("--json");
  if (flags.has("--write-workflow")) { try { const p = join(dirname(evalsDir), ".github", "workflows", "litmustest-monitor.yml"); const { mkdirSync, writeFileSync, existsSync } = require("node:fs") as typeof import("node:fs"); if (existsSync(p)) throw new Error(`${p} already exists`); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, MONITOR_WORKFLOW); process.stdout.write(`wrote ${p}\n`); } catch (e) { fail(e as Error); } return; }
  if (sub === "report") {
    try {
      const r = productionReport(evalsDir); if (json) { process.stdout.write(JSON.stringify(r, null, 2) + "\n"); return; }
      if (!r.days) { process.stdout.write("No production days yet. Run litmustest monitor.\n"); return; }
      for (const c of r.checks) process.stdout.write(`${c.id.padEnd(22)} ${String(c.recent.rate).padStart(5)}% (${c.recent.ci.low}–${c.recent.ci.high}) on ${c.recent.n}${c.before ? `  before ${c.before.rate}% (${c.before.ci.low}–${c.before.ci.high}) on ${c.before.n}` : ""}${c.change ? `  ${c.change.pts > 0 ? "+" : ""}${c.change.pts} pts (${c.change.ci.low} to ${c.change.ci.high})` : ""}  ${c.status.replace("_", " ")}\n`);
      for (const [j, why] of Object.entries(r.left_out)) process.stdout.write(`  left out: ${j}: ${why}\n`);
    } catch (e) { fail(e as Error); }
    return;
  }
  if (sub === "review") {
    const check = positional[0]; if (!check) { process.stderr.write("monitor review: name the check\n"); process.exitCode = 2; return; }
    sendToReview(evalsDir, check, { count: values.has("--count") ? Number(values.get("--count")) : undefined })
      .then((r) => { new App(evalsDir).wrote(r.files); if (json) process.stdout.write(JSON.stringify(r, null, 2) + "\n"); else process.stdout.write(`batch ${r.batch}: ${r.traces} failing traces in the priority lane; label them in Teach. Pending on the branch.\n`); })
      .catch(fail);
    return;
  }
  monitor({ evalsDir, date: values.get("--date"), perDay: values.has("--per-day") ? Number(values.get("--per-day")) : undefined, onProgress: json ? undefined : (d, t) => process.stderr.write(`\r  ${d}/${t} traces   `) })
    .then((r) => {
      new App(evalsDir).wrote([r.path]);
      if (json) { process.stdout.write(JSON.stringify(r, null, 2) + "\n"); return; }
      process.stderr.write("\n");
      process.stdout.write(`${r.day.date}: ${r.day.sampled} of ${r.day.considered} new traces scored, ${r.day.judge_calls} judge calls\n`);
      for (const [id, c] of Object.entries(r.day.checks)) process.stdout.write(`  ${id.padEnd(22)} ${String(c.fail_rate).padStart(5)}% failed (${c.ci.low}–${c.ci.high})${c.corrected ? " corrected" : ""} · ${c.fails} of ${c.n}${c.unknown ? ` · ${c.unknown} unknown` : ""}\n`);
      for (const [j, why] of Object.entries(r.day.left_out ?? {})) process.stdout.write(`  left out: ${j}: ${why}\n`);
      for (const w of r.warnings.slice(0, 5)) process.stdout.write(`  warning ${w}\n`);
      process.stdout.write(`wrote ${r.path}; verdicts in ${r.verdicts}\n`);
    })
    .catch(fail);
}

function runSlices(rest: string[]): number {
  try {
    const { values, flags, positional } = opts(rest, ["--dir", "--base", "--json"]); const run = positional[0];
    if (!run) { process.stderr.write("slices: name the run\n"); return 2; }
    const r = slices(resolve(values.get("--dir") ?? "evals"), run, values.get("--base"));
    if (flags.has("--json")) { process.stdout.write(JSON.stringify(r, null, 2) + "\n"); return 0; }
    process.stdout.write(`${r.slices.length} slices of ${run}${r.base ? ` against ${r.base}; ${r.compared} compared, a change is real only after correcting for that` : ""}\n`);
    for (const s of r.slices) process.stdout.write(`  ${s.label.padEnd(38)} ${String(s.trials).padStart(4)} trials  ${s.too_few ? "too few to tell" : `${s.rate}% (${s.ci!.low}–${s.ci!.high})`}${s.change ? `  ${s.change.pts > 0 ? "+" : ""}${s.change.pts} pts (${s.change.ci.low} to ${s.change.ci.high})${s.change.real ? " real" : " noise"}` : ""}\n`);
    return 0;
  } catch (e) { process.stderr.write(`slices: ${(e as Error).message}\n`); return 1; }
}

function runAgreement(rest: string[]): number {
  const sub = rest[0] === "second-read" ? rest.shift() : undefined;
  try {
    const { values, flags } = opts(rest, ["--dir", "--by", "--max", "--json"]); const evalsDir = resolve(values.get("--dir") ?? "evals");
    if (sub) {
      const by = values.get("--by"); if (!by) { process.stderr.write("agreement second-read: say whose batch it is with --by\n"); return 2; }
      const r = secondReadBatch(evalsDir, by, { max: values.has("--max") ? Number(values.get("--max")) : undefined }); new App(evalsDir).wrote([r.path]);
      process.stdout.write(flags.has("--json") ? JSON.stringify(r, null, 2) + "\n" : `batch ${r.batch}: ${r.traces} second reads for ${by}; other people's labels are hidden in it. Pending on the branch.\n`);
      return 0;
    }
    const r = agreement(evalsDir); if (flags.has("--json")) { process.stdout.write(JSON.stringify(r, null, 2) + "\n"); return 0; }
    if (!r.modes.length) { process.stdout.write(`No trace has been read by two people yet (${r.annotators.length} reviewer${r.annotators.length === 1 ? "" : "s"}). Run litmustest agreement second-read --by <name>.\n`); return 0; }
    for (const m of r.modes) process.stdout.write(`${m.mode.padEnd(22)} ${m.pct}% agree (${m.pct_ci.low}–${m.pct_ci.high}) · kappa ${m.kappa} (${m.kappa_ci.low}–${m.kappa_ci.high}) on ${m.n}${m.clear ? "" : "  definition unclear"} · ${m.disagreements.filter((d) => !d.resolved).length} unsettled${m.judge ? ` · judge agrees ${m.judge.pct}% (${m.judge.ci.low}–${m.judge.ci.high})` : ""}\n`);
    return 0;
  } catch (e) { process.stderr.write(`agreement: ${(e as Error).message}\n`); return 1; }
}

function runSample(rest: string[]): void {
  try {
    const { values, flags } = opts(rest, ["--dir", "--if-due", "--size", "--clusters", "--since", "--batch", "--write-workflow", "--json"]);
    const evalsDir = resolve(values.get("--dir") ?? "evals");
    if (flags.has("--write-workflow")) { const p = join(dirname(evalsDir), ".github", "workflows", "litmustest-sampler.yml"); const { mkdirSync, writeFileSync, existsSync } = require("node:fs") as typeof import("node:fs"); if (existsSync(p)) throw new Error(`${p} already exists`); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, SAMPLER_WORKFLOW); process.stdout.write(`wrote ${p}\n`); return; }
    sample({ evalsDir, ifDue: flags.has("--if-due"), size: values.has("--size") ? Number(values.get("--size")) : undefined, clusters: values.has("--clusters") ? Number(values.get("--clusters")) : undefined, since: values.get("--since"), batch: values.get("--batch") })
      .then((r) => { if (flags.has("--json")) { process.stdout.write(JSON.stringify({ ...r, ingest: r.ingest ? { traces: r.ingest.traces, written: r.ingest.written, batchFile: r.ingest.batchFile } : undefined }, null, 2) + "\n"); return; } if (r.skipped) { process.stdout.write(`skipped: ${r.skipped}\n`); return; } process.stdout.write(`${r.fresh} new traces of ${r.pulled} from ${r.source} -> batch ${r.batch} (${r.ingest!.batch && (r.ingest!.coverage as { sampled: number }).sampled} sampled)\n`); for (const w of r.warnings) process.stdout.write(`  warning ${w}\n`); process.stdout.write(`wrote ${r.ingest!.batchFile}\n`); })
      .catch((e: Error) => { process.stderr.write(`sample: ${e.message}\n`); process.exitCode = 1; });
  } catch (e) { process.stderr.write(`sample: ${(e as Error).message}\n`); process.exitCode = 1; }
}

function runGraduate(rest: string[]): number {
  try {
    const { values, flags } = opts(rest, ["--dir", "--runs", "--apply", "--only", "--json"]);
    const dir = values.get("--dir") ?? "evals";
    const g = graduationProposals(resolve(dir), { runs: values.has("--runs") ? Number(values.get("--runs")) : undefined });
    if (flags.has("--json")) { process.stdout.write(JSON.stringify(g, null, 2) + "\n"); return 0; }
    process.stdout.write(`${g.proposals.length} task${g.proposals.length === 1 ? "" : "s"} ready to graduate (passed every trial in ${g.runs_considered.join(", ") || "no runs"})\n`);
    for (const p of g.proposals) process.stdout.write(`  ${p.task}  ${p.from} -> ${p.to}  ${p.trials} trials\n`);
    for (const s of g.saturation) process.stdout.write(`  saturation: ${s.suite} is at ${s.pass_rate}%; write harder tasks\n`);
    const only = onlyList(values.get("--only")); const chosen = g.proposals.map((p) => p.task).filter((t) => !only || only.includes(t));
    for (const o of only ?? []) if (!g.proposals.some((p) => p.task === o)) process.stdout.write(`  --only ${o}: not ready to graduate\n`);
    if (flags.has("--apply") && chosen.length) { const r = applyGraduations(new App(dir), chosen); process.stdout.write(`moved ${r.moved.length}: ${r.moved.join(", ")}\n`); for (const x of r.refused) process.stdout.write(`  refused ${x.task}: ${x.message}\n`); process.stdout.write("Pending on the branch; review with git diff or the tray.\n"); }
    return 0;
  } catch (e) { process.stderr.write(`graduate: ${(e as Error).message}\n`); return 1; }
}

function runDoctor(rest: string[]): number {
  try {
    const { values, flags } = opts(rest, ["--dir", "--json", "--explain"]);
    const dir = resolve(values.get("--dir") ?? "evals");
    const d = doctor(dir);
    if (flags.has("--json")) { process.stdout.write(JSON.stringify(d, null, 2) + "\n"); return 0; }
    if (!d.alerts.length) { process.stdout.write(`${d.next}\n`); return 0; }
    for (const a of d.alerts) {
      process.stdout.write(`${String(a.kind).padEnd(16)} ${a.title} ${a.body}\n${"".padEnd(17)}-> ${a.action} (${a.href})\n`);
      const t = flags.has("--explain") ? alertTerm(String(a.kind), String(a.href)) : null;
      const line = t ? plainLines(dir, [t], "".padEnd(17)) : ""; if (line) process.stdout.write(muted(line) + "\n");
    }
    process.stdout.write(`\nnext: ${d.next}\n`);
    return 0;
  } catch (e) { process.stderr.write(`doctor: ${(e as Error).message}\n`); return 1; }
}

function runRun(rest: string[]): void {
  const suites: string[] = []; const tasks: string[] = []; const values = new Map<string, string>(); const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) { const a = rest[i]!; if (a === "--suite") suites.push(rest[++i]!); else if (a === "--task") tasks.push(rest[++i]!); else if (["--dry-run", "--json", "--explain", "--explain-failures"].includes(a)) flags.add(a); else if (a.startsWith("--")) { if (!["--dir", "--trials", "--concurrency", "--id"].includes(a)) { process.stderr.write(`unknown flag ${a}\n`); process.exitCode = 2; return; } values.set(a, rest[++i]!); } }
  const t0 = Date.now();
  run({ evalsDir: resolve(values.get("--dir") ?? "evals"), suites, tasks, trials: values.has("--trials") ? Number(values.get("--trials")) : undefined, concurrency: values.has("--concurrency") ? Number(values.get("--concurrency")) : undefined, runId: values.get("--id"), dryRun: flags.has("--dry-run"),
    onProgress: flags.has("--json") ? undefined : (e) => process.stderr.write(`\r  ${e.done}/${e.total} trials  ${e.task} #${e.n} ${e.result?.infra_error ? "infra:" + e.result.infra_error_kind : e.result?.pass ? "pass" : "fail " + e.result?.failed_checks.join(",")}        `) })
    .then((r) => {
      if (flags.has("--json")) { process.stdout.write(JSON.stringify({ run_id: r.run_id, path: r.path, summary: r.summary, warnings: r.warnings }, null, 2) + "\n"); return; }
      process.stderr.write("\n");
      const s = r.summary as { suites: Record<string, { pass_rate: number; ci: { low: number; high: number }; pass_at_1: number; pass_hat_k: number; k: number; n_tasks: number; infra_errors: number; excluded_judges: string[] }>; infra_error_rate: number; cost_usd: number };
      for (const [name, x] of Object.entries(s.suites)) { process.stdout.write(`${name.padEnd(12)} ${String(x.pass_rate).padStart(5)}%  (${x.ci.low}–${x.ci.high})  pass@1 ${x.pass_at_1}%  pass^${x.k} ${x.pass_hat_k}%  ${x.n_tasks} tasks  ${x.infra_errors} infra${x.excluded_judges.length ? `  excluded: ${x.excluded_judges.join(", ")}` : ""}\n`); if (flags.has("--explain")) { const p = plainLines(resolve(values.get("--dir") ?? "evals"), [{ id: "corrected_rate", source: "suite", ctx: { suite: name, run: r.run_id } }]); if (p) process.stdout.write(muted(p) + "\n"); } }
      for (const w of r.warnings) process.stdout.write(`  warning ${w}\n`);
      process.stdout.write(`infra errors ${s.infra_error_rate}% · cost $${s.cost_usd} · ${Math.round((Date.now() - t0) / 1000)}s\nwrote ${r.path}; transcripts under ${r.transcripts_dir}\n`);
      if (flags.has("--explain-failures") && !flags.has("--dry-run")) return explainRun({ evalsDir: resolve(values.get("--dir") ?? "evals"), runId: r.run_id }).then((x) => { process.stdout.write("\n"); for (const i of x.items) process.stdout.write(explainText(i) + "\n\n"); if (x.written) process.stdout.write(`wrote ${x.written} explanation${x.written > 1 ? "s" : ""} to ${x.path}\n`); });
    })
    .catch((e: Error) => { process.stderr.write(`run: ${e.message}\n`); process.exitCode = 1; });
}

function runCoverage(rest: string[]): number {
  const values = new Map<string, string>(); const flags = new Set<string>(); const thresholds: string[] = [];
  for (let i = 0; i < rest.length; i++) { const a = rest[i]!; if (a === "--json") flags.add(a); else if (a === "--fail-under") thresholds.push(rest[++i]!); else if (["--dir", "--gaps"].includes(a)) values.set(a, rest[++i]!); else { process.stderr.write(`unknown argument ${a}\n`); return 2; } }
  const c = computeCoverage(resolve(values.get("--dir") ?? "evals"));
  if (flags.has("--json")) process.stdout.write(JSON.stringify(c, null, 2) + "\n");
  else process.stdout.write(coverageText(c, { gaps: values.has("--gaps") ? Number(values.get("--gaps")) : undefined }) + "\n");
  const under = underThresholds(c, thresholds);
  for (const u of under) process.stderr.write(`coverage: ${u}\n`);
  return under.length ? 1 : 0;
}

function runExplain(rest: string[]): number {
  const list = rest[0] === "--list" || rest[0] === "--terms";
  if (list || (rest[0] && !rest[0].startsWith("--"))) {
    let dir = "evals"; const words: string[] = [];
    for (let i = 0; i < rest.length; i++) { const a = rest[i]!; if (a === "--dir") dir = rest[++i]!; else if (a !== "--list" && a !== "--terms") words.push(a); }
    if (list) { process.stdout.write(termList(resolve(dir)) + "\n"); return 0; }
    const r = termText(words.join(" "), resolve(dir));
    if (!r.found) { process.stderr.write(r.text + "\n"); return 2; }
    process.stdout.write(r.text + "\n"); return 0;
  }
  const tasks: string[] = []; const values = new Map<string, string>(); const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) { const a = rest[i]!; if (a === "--task") tasks.push(rest[++i]!); else if (["--all", "--force", "--no-model", "--json"].includes(a)) flags.add(a); else if (["--dir", "--run", "--concurrency"].includes(a)) values.set(a, rest[++i]!); else { process.stderr.write(`unknown argument ${a}\n`); return 2; } }
  explainRun({ evalsDir: resolve(values.get("--dir") ?? "evals"), runId: values.get("--run"), tasks, all: flags.has("--all"), force: flags.has("--force"), model: !flags.has("--no-model"), concurrency: values.has("--concurrency") ? Number(values.get("--concurrency")) : undefined, onItem: flags.has("--json") ? undefined : (i) => process.stdout.write(explainText(i) + "\n\n") })
    .then((r) => {
      if (flags.has("--json")) { process.stdout.write(JSON.stringify(r, null, 2) + "\n"); return; }
      if (!r.items.length) process.stdout.write(`${r.run_id}: no failed trials to explain.\n`);
      else if (r.written) process.stdout.write(`wrote ${r.written} explanation${r.written > 1 ? "s" : ""} to ${r.path}; review and commit it with the run.\n`);
      if (r.items.some((i) => i.error)) process.exitCode = 1;
    })
    .catch((e: Error) => { process.stderr.write(`explain: ${e.message}\n`); process.exitCode = 1; });
  return 0;
}

function runDraft(cmd: string, rest: string[]): void {
  const { values, positional } = opts(rest, ["--dir"]);
  const mode = positional[0];
  if (!mode) { process.stderr.write(`${cmd}: a failure mode name is required\n`); process.exitCode = 2; return; }
  const evalsDir = resolve(values.get("--dir") ?? "evals");
  (cmd === "draft-judge" ? draftJudge({ evalsDir, failureMode: mode }) : draftCheck({ evalsDir, failureMode: mode }))
    .then((r) => {
      for (const f of r.files) process.stdout.write(`${f.action.padEnd(8)} ${f.path}\n`);
      for (const n of r.notes) process.stdout.write(`  ${n}\n`);
      if (r.agreement) process.stdout.write(`\n${r.agreement.output}\n`);
      process.stdout.write("Uncommitted on the branch: review with git diff or the Pending changes tray.\n");
    })
    .catch((e: Error) => { process.stderr.write(`${cmd}: ${e.message}\n`); process.exitCode = 1; });
}

function runCalibrate(rest: string[]): void {
  const { values, flags, positional } = opts(rest, ["--dir", "--split", "--force", "--json", "--explain"]);
  const judge = positional[0];
  if (!judge) { process.stderr.write("calibrate: a judge name is required\n"); process.exitCode = 2; return; }
  const split = (values.get("--split") ?? "dev") as "dev" | "test" | "none";
  if (!["dev", "test", "none"].includes(split)) { process.stderr.write("calibrate: --split must be dev, test or none\n"); process.exitCode = 2; return; }
  calibrate({ evalsDir: resolve(values.get("--dir") ?? "evals"), judge, split, force: flags.has("--force"), onProgress: flags.has("--json") ? undefined : (d, t, v) => process.stderr.write(`\r  ${d}/${t} judged${v.result === "Unknown" ? " (unknown)" : ""}   `) })
    .then((r) => {
      if (!flags.has("--json")) process.stderr.write("\n");
      if (flags.has("--json")) { process.stdout.write(JSON.stringify(r, null, 2) + "\n"); return; }
      process.stdout.write(`${r.judge}: ${r.labels} labels -> train ${r.splits.train.length} / dev ${r.splits.dev.length} / test ${r.splits.test.length}\n`);
      for (const w of r.warnings) process.stdout.write(`  warning ${w}\n`);
      if (r.ran) {
        const m = r.ran.matrix;
        process.stdout.write(`${split}: TPR ${r.ran.tpr}% (${r.ran.tpr_ci.low}–${r.ran.tpr_ci.high}) · TNR ${r.ran.tnr}% (${r.ran.tnr_ci.low}–${r.ran.tnr_ci.high}) · unknown ${r.ran.unknown}\n`);
        process.stdout.write(`  matrix: tp ${m.tp}  fn ${m.fn}  fp ${m.fp}  tn ${m.tn}\n`);
        if (r.ran.disagreements.length) { process.stdout.write(`  ${r.ran.disagreements.length} disagreements:\n`); for (const d of r.ran.disagreements.slice(0, 15)) process.stdout.write(`    ${d.trace_id}  human ${d.human} / judge ${d.judge}  ${String(d.critique).slice(0, 100)}\n`); }
      }
      process.stdout.write(`status: ${r.status}  (wrote ${r.path})\n`);
      if (flags.has("--explain")) { const p = plainLines(resolve(values.get("--dir") ?? "evals"), ["tpr", "tnr", r.status === "stale" ? "stale" : "calibration"].map((id) => ({ id, source: "judge", ctx: { judge } })), "  "); if (p) process.stdout.write(muted(p) + "\n"); }
    })
    .catch((e: Error) => { process.stderr.write(`calibrate: ${e.message}\n`); process.exitCode = 1; });
}

function runDiscover(rest: string[]): void {
  const { values, flags } = opts(rest, ["--dir", "--batch", "--apply", "--only", "--json"]);
  const dir = values.get("--dir") ?? "evals";
  discover({ evalsDir: resolve(dir), batch: values.get("--batch") }).then((r) => {
    if (flags.has("--json")) { process.stdout.write(JSON.stringify(r, null, 2) + "\n"); return; }
    process.stdout.write(`${r.proposals.length} proposed failure-mode files from ${r.notes_used} notes on ${r.traces_used} traces (model ${r.model}); ${r.unassigned.length} notes fit no mode\n\n`);
    for (const p of r.proposals) process.stdout.write(`== ${p.action} ${p.path}\n   ${p.rationale}\n${p.diff}\n`);
    if (!flags.has("--apply")) { process.stdout.write("Nothing written. Re-run with --apply to save these as pending changes, or accept them in the dashboard.\n"); return; }
    const app = new App(dir);
    for (const line of applyProposals(app, r.proposals, onlyList(values.get("--only")))) process.stdout.write(line + "\n");
    process.stdout.write(`Pending on branch ${app.git.branch()}. Review with git diff, then commit, or open the Pending changes tray.\n`);
  }).catch((e: Error) => { process.stderr.write(`discover: ${e.message}\n`); process.exitCode = 1; });
}

function runServe(rest: string[]): void {
  try {
    const hosted = rest.includes("--hosted");
    const { values } = opts(rest.filter((a) => a !== "--hosted"), ["--dir", "--port", "--host", "--repo", "--workdir", "--base"]);
    const port = values.has("--port") ? Number(values.get("--port")) : undefined;
    if (hosted) {
      const repo = values.get("--repo") ?? process.env.LITMUSTEST_REPO; if (!repo) throw new Error("--hosted needs --repo owner/name (or LITMUSTEST_REPO)");
      Hosted.start(hostedFromEnv(repo, { dir: values.get("--dir"), workDir: values.get("--workdir"), base: values.get("--base") }))
        .then((h) => serve({ evalsDir: h.evalsDir, port, host: values.get("--host"), hosted: h }))
        .then((r) => process.stdout.write(`litmustest hosting ${repo} on ${r.url} (clone at ${r.app.git.root}); saves land on evals/ pull-request branches\n`))
        .catch((e: Error) => { process.stderr.write(`serve: ${e.message}\n`); process.exitCode = 1; });
      return;
    }
    for (const f of ["--repo", "--workdir", "--base"]) if (values.has(f)) throw new Error(`${f} goes with --hosted`);
    serve({ evalsDir: values.get("--dir") ?? "evals", port, host: values.get("--host") })
      .then((r) => process.stdout.write(`litmustest serving ${r.app.evalsDir} on ${r.url} (branch ${r.app.git.branch()})\n`))
      .catch((e: Error) => { process.stderr.write(`serve: ${e.message}\n`); process.exitCode = 1; });
  } catch (e) { process.stderr.write(`serve: ${(e as Error).message}\n`); process.exitCode = 1; }
}

// Commands that finish later set process.exitCode themselves; a 0 returned now must not hide a failure they already recorded.
const code = main(process.argv.slice(2));
if (code !== 0 || process.exitCode === undefined) process.exitCode = code;

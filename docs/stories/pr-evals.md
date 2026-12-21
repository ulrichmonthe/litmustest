# Evals on the PRs that change behaviour: user stories

As of 2026-12-18. Source: a conversation with a developer whose eval loop today is a manual hand-off (post the request, ask a colleague to confirm the data landed and find the experiment id, ask another to run the evaluation). They want evals to run on the pull request and post the result there.

The pitch is not "evals on every PR". It is: evals run automatically on the PRs that touch AI behaviour, anyone can run them on any other PR, and both the trigger and the gate are calibrated so a red result means something.

Work one epic per PR, in order. Each story is done when every acceptance check passes against `examples/support-agent/`.

## Rules that apply to every story

- **Files are the source of truth.** The trigger config lives in `litmustest.yaml`; the noise floor in `evals/ci/calibration.json`; skips in an append-only log. No state outside `evals/` except the GitHub workflow itself.
- **Agents propose; people decide.** `ci detect` and `ci calibrate` write through `App.putFiles` and end in `App.wrote(paths)`: a pending change a person commits. Neither edits a gate or a path list on its own.
- **One writer.** `evals/ci/calibration.json` is written by `litmustest ci calibrate` only, like a judge's `calibration.json`. The server may mark it `stale`; nothing else writes it.
- **A skip is never silent.** A run that did not happen says so, why, and how to force it, in the same place a result would have appeared.
- **Same gates either way.** A run started by hand uses the same suites' gates and the same comment as an automatic run; only the "triggered by" line differs.
- **Dashboard is a client of the CLI.** Any new write route gets a command and a row in `tests/parity.test.ts`.
- **Words come from the glossary.** New terms (`ai_paths`, noise floor, filter miss, skipped run, run by request) get entries in `plugin/glossary/terms.yaml` before they appear in the UI, the CLI or the PR comment.

## Where it lives

| Piece | Place in the dashboard | Code |
| --- | --- | --- |
| The PR verdict, what triggered it, the noise floor and its status | Ship | `ci.ts`, `compare.ts`, `ui/screens/ship.js` |
| The AI-path list, filter misses, miss and waste rates | Cover | `ci_detect.ts`, `coverage.ts`, `graduate.ts` (doctor), `ui/screens/coverage.js` |
| An alert for an unreviewed filter miss or a stale noise floor | Home | `server/overview.ts` alerts |

Teach is untouched: nothing here needs human labels.

## Epic 0: Fix CI before extending it

These are defects in today's `litmustest ci`, found by reading the code. Fix them first; every later story depends on runs being recorded and compared correctly.

### P0-S1 Record the PR's branch, not `HEAD`

As a reviewer, I want a CI run to name the branch it ran for so that the base-branch comparison and the run history are right.

Acceptance:

- [x] On a GitHub `pull_request` checkout (detached HEAD), `run.ts` records `GITHUB_HEAD_REF` as `branch`; on a push, `GITHUB_REF_NAME`; locally, `git rev-parse --abbrev-ref HEAD` as today.
- [x] A test sets the GitHub variables on a detached checkout and asserts the summary's `branch`.

### P0-S2 Keep the base runs CI compares against

As a reviewer, I want every PR compared with a recent run on `main` so that the comparison is not against whatever someone happened to commit.

Acceptance:

- [x] The generated workflow gains a `push: branches: [main]` job that runs the gated suites and keeps the run summary (as a build artifact named `litmustest-runs`, retained 90 days), or commits it when `ci.base_run` says so.
- [x] On a PR, `litmustest ci` fetches the latest `main` run summary from that artifact (with `gh`) when none is committed, and says which run it used.
- [x] With no base anywhere, the comment says so in one line.

### P0-S3 A first run still checks the absolute gates

As a reviewer, I want `min_pass_rate` enforced even with nothing to compare against so that a new suite cannot pass a gate it fails.

Acceptance:

- [x] With no base run, `ci` evaluates every gate that needs no comparison (`min_pass_rate`) and exits 1 when one fails; `max_drop_pts` is reported as "nothing to compare yet".
- [x] A test: a first run below `min_pass_rate` exits 1.

## Epic 1: When evals run

### P1-S1 Run automatically only on PRs that touch AI paths

As a developer, I want evals to run on my PR when it changes the AI's behaviour, and not when it changes CSS, so that the check is worth waiting for.

Acceptance:

- [x] `schemas/config.json` gains `ci.triggers`: `ai_paths` (globs, relative to the repo root), `suites` (what an automatic run covers; default every gated suite), `always_on` (branches where every push runs; default `[main]`). Valid and invalid examples are added under `tests/schemas/examples/config/`; `docs/SCHEMAS.md` is regenerated.
- [x] `litmustest ci` lists the PR's changed files (`git diff --name-only <base>...HEAD`) and matches them against `ai_paths`. No match: it exits 0 with `skipped: no AI paths touched` and runs nothing.
- [x] With no `ai_paths` configured, every PR runs, as today, and the comment suggests `litmustest ci detect`.
- [x] The run summary records `trigger: { kind: "paths", paths: [...] }`.
- [ ] Timing: a PR that touches no AI path finishes the job in under 30 seconds on the sample repo. (The skip itself is checked under 30 seconds in `tests/ci.test.ts`; the GitHub job still runs `npm ci` first and has not run in GitHub Actions.)

### P1-S2 Say when a run was skipped

As a reviewer, I want to see that evals did not run, and why, so that a missing result is never read as a pass.

Acceptance:

- [x] A skipped PR gets a short comment (with `--comment`): "Skipped: this PR touches no AI path. Comment `/litmustest run` to run anyway." It names the configured paths' count and links the Cover page section that lists them.
- [x] The comment is updated in place on later pushes (one litmustest comment per PR, found by a hidden marker), not posted again.
- [x] Each skip is appended to `evals/ci/skips.jsonl` (`pr`, `commit`, `files`, `at`), schema in `schemas/ci_skip.json`, append-only. In CI it is kept in the same artifact as the runs (P0-S2); Epic 4 reads it.

### P1-S3 Run evals on any PR by hand

As a developer, I want to run the evals on a PR the filter skipped so that I can check a change I suspect, whatever files it touches.

Acceptance:

- [x] `litmustest ci --force [--suite s]... [--by name]` runs whatever the filter says; the run summary records `trigger: { kind: "request", by, via }`.
- [x] The workflow from `ci --write-workflow` starts a run three ways (the CLI reads the event and forces the run; checked against recorded event shapes, not in GitHub Actions):
  - the label `evals:run` (gated suites) or `evals:full` (every suite) added to a PR;
  - a PR comment `/litmustest run [suite...]` from someone with write access (checked through the API; others get a reply saying they cannot);
  - `workflow_dispatch` with a `pr` input.
- [x] A forced run has the same gates and comment as an automatic one, with the line "Run by request of <name> via <label | comment | button>".
- [x] A forced run on a PR that touches no AI path is still a real gate: if a gate fails, the check fails.

### P1-S4 Run every suite nightly on main

As a maintainer, I want the full suites to run on `main` every night so that capability and quality are measured even when no PR ran them, and so that Epic 4 can find what the filter missed.

Acceptance:

- [x] The workflow gains a `schedule` job (default 03:00 UTC, configurable as `ci.nightly`; `false` turns it off) that runs every suite on `main` and keeps the summary as in P0-S2.
- [x] Its summary records `trigger: { kind: "nightly" }`.

## Epic 2: The PR comment and Ship

### P2-S1 The decision first

As a reviewer, I want the comment to open with what to do so that I don't have to read a table to know whether to merge.

Acceptance:

- [x] Line one is one of: **Safe to merge**, **Hold** (with the failing gate), **Skipped** (with why). The sentence comes from the glossary, not from code.
- [x] Line two says what triggered it: the AI paths touched (first three, then "and N more"), or who asked and how.
- [x] The rest is today's comparison: suites with interval and gate, flipped tasks with transcript links, failure-mode deltas, cost, tokens and latency.

### P2-S2 Ship shows the trigger

As a reviewer on the dashboard, I want Ship to show the same decision and trigger as the comment so that the two never disagree.

Acceptance:

- [x] Ship's header shows the decision and the trigger line for the selected run pair, from the run summary's `trigger`.
- [x] A run pair whose newer run was skipped cannot exist; a PR that was skipped shows on Ship's run picker as "Skipped" with its files, and a **Run anyway** button that explains the comment or label to use (the dashboard does not start CI itself).

## Epic 3: Calibrating the gate (noise floor)

### P3-S1 Measure how much a suite moves by chance

As a maintainer, I want to know how big a drop has to be before it is real so that the gate fails on regressions, not on noise.

Acceptance:

- [x] `litmustest ci calibrate [--suite s]... [--repeats 3]` runs each gated suite `repeats` times on the current commit, unchanged, and writes `evals/ci/calibration.json` (schema `schemas/ci_calibration.json`): per suite, the pass rates, the spread, the smallest drop detectable at the current trials and task count (from the bootstrap in `stats.ts`), the cost and time of one run, the agent's model and the commit.
- [x] Tasks that passed and failed across the repeats with nothing changed are listed as flaky.
- [x] It prints the estimate of what a PR run will cost and how long it will take.
- [x] It is the only writer of that file; `litmustest set` and the API refuse direct writes, as for judges' `calibration.json`.

### P3-S2 Propose gate settings from the noise floor

As a maintainer, I want suggested gate settings from the measurement so that I set them knowingly.

Acceptance:

- [x] (Only suites that already have a drop gate get a new `max_drop_pts`; for the others the detectable drop is reported, since adding a way to fail is a person's call. The trials needed are reported in the proposal, not applied.) After measuring, `ci calibrate` proposes, as one pending change: `max_drop_pts` per suite at or above its smallest detectable drop; flaky tasks moved to a `quarantine` list on the suite (reported, not gated); and, where the detectable drop is above the team's `max_drop_pts`, the trials needed to reach it.
- [x] Nothing is applied without `--apply`; with it, the change lands in Pending changes for a person to commit.

### P3-S3 Warn when a gate is set below the noise floor

As a reviewer, I want to be told when a gate is tighter than the suite can measure so that I don't trust a result that could be chance.

Acceptance:

- [x] `evaluateGates` in `compare.ts` reads `evals/ci/calibration.json`; a `max_drop_pts` below the suite's detectable drop adds a warning to the comment and to Ship: "This gate is tighter than the suite can measure; a drop under N points may be chance."
- [x] A suite with no noise-floor measurement shows "Noise floor not measured" with the command, not a warning.

### P3-S4 Mark the noise floor stale

As a maintainer, I want the measurement marked out of date when the suite or model changes so that old numbers are not trusted.

Acceptance:

- [x] (Age is read at read time; the server writes `stale` for the other three.) The calibration is `stale` when the agent's model or `agent.command` changes, when a suite's task count changes by more than 20%, or when it is older than 60 days. The server marks it, the way it marks a judge's calibration.
- [x] Stale shows a pill on Ship and an alert on Home. A stale noise floor does not turn gates off; it turns the P3-S3 warnings into "measurement out of date".

## Epic 4: Calibrating the trigger (AI paths)

### P4-S1 Propose the AI paths from the code

As a maintainer, I want litmustest to find the files that can change the AI's behaviour so that I don't have to list them from memory.

Acceptance:

- [x] `litmustest ci detect [--depth 2] [--apply]` lists, each with the reason it was picked: files importing an LLM SDK (`@anthropic-ai/sdk`, `anthropic`, `openai`, `@ai-sdk/*`, `langchain*`, `llama_index`); files containing a model id; prompt files those files read; and files that import them, up to `--depth` levels. Routes and tools that reach them are taken from the coverage surface map.
- [x] Without `--apply` it prints the proposed `ci.triggers.ai_paths` as a diff. With it, the change lands in Pending changes.
- [x] On the sample repo it finds the agent, its prompts and its tools, and not the dashboard or tests.
- [x] Cover shows the list with each path's reason and the proposal waiting in Pending changes.

### P4-S2 Find the PRs the filter missed

As a maintainer, I want to know when a PR changed behaviour but was skipped so that the path list gets better instead of silently drifting.

Acceptance:

- [x] When a nightly run shows a significant drop against the previous nightly, `litmustest doctor` lists the PRs merged in between from `skips.jsonl` and the git log. If one of them was skipped, it is a **filter miss** candidate with its changed files.
- [ ] `litmustest ci bisect <good run> <bad run>` (optional, model-free; not built, see open question 3) runs the regression suite on each merge commit in between, the skipped ones first, and names the first commit where the drop appears.
- [x] A confirmed miss proposes adding the narrowest path that covers it (the file, not its folder) as a pending change.
- [x] Home shows an alert for an unreviewed filter miss, linking to Cover.

### P4-S3 Report the filter's miss and waste rates

As a maintainer, I want to see how well the trigger performs so that I can trust it the way I trust a calibrated judge.

Acceptance:

- [x] Cover shows, over the last 90 days: PRs run automatically, skipped, and run by request; the **miss rate** (skipped PRs later found to change behaviour, over skipped PRs) and the **waste rate** (automatic runs where no suite changed significantly, over automatic runs). Each rate carries its interval and its count.
- [x] Targets, shown beside them: miss rate under 5% before the filter is called trusted; waste rate is reported, not targeted.
- [x] The same numbers are in `litmustest doctor --json`.

## Not in scope

- Running the AI app's own deployment in CI (preview environments). The contract stays `agent.command` in a fresh directory.
- Choosing suites per path (path A runs suite X). One list, one set of suites, until the miss and waste rates show it is needed.
- Hosts other than GitHub. The trigger logic is in the CLI; only the workflow template is GitHub-specific.
- Starting CI from the dashboard. The dashboard explains how; GitHub runs it.

## Open questions (decided 2026-12-18, as the stories assumed)

1. **Where CI history lives:** a build artifact, `litmustest-history`, kept 90 days. Each job downloads the newest one, adds what it did, and uploads it again. `ci.history: commit` also commits the push and nightly run summaries. Two jobs finishing at once can each upload a copy without the other's lines; the next job's copy has only one of them.
2. **A forced run blocks the merge when it fails.** Someone asked for it, so it is a real gate.
3. **No `ci bisect`.** `litmustest doctor` and Cover list the skipped pull requests merged between two nightly runs, with their files, and a person decides. Revisit if the miss rate shows people cannot tell from the list.

## Not verified

- The generated workflow has not run in GitHub Actions: the event handling is tested against recorded event shapes and a fake `gh`.
- `ci calibrate` has run only against the fake agent; its numbers on a real agent are untested.

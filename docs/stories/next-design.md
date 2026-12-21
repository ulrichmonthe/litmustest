# Design pass: the next features

As of 2026-12-21. Screens: the "litmustest: Next features design pass" canvas (claude.ai), copied to `design/mockups/next/`. This file holds the decisions the screens depend on: the data model, what counts, and where each feature lives. Nothing here is built.

Each section ends with the open question a person still has to answer before the build starts.

## 1. Step-level scoring

Today every check result is pinned to the last step of the trial. A check about one tool call ("was the refund amount right?") cannot say which call it judged.

**Decisions**

- A check may name where it applies with `at`. Omitted, it applies to the whole trial, as today.
  - `at: { tool: process_refund }`: every call of that tool. `nth: 1` narrows it to the first.
  - `at: { turn: agent, nth: 2 }`: the agent's second reply.
  - `at: { each: tool_call }` or `{ each: agent_turn }`: every one of them.
- A check stays binary. It runs once per matched step and passes only if every matched step passes. The trial's strict pass and weighted score do not change shape.
- A selector that matches nothing fails with "never happened", unless the check says `optional: true`. That is how a missing `verify_identity` call shows up, already drawn as a hollow red step.
- A judge on a step sees the conversation up to and including that step, never what came after, so it cannot judge with hindsight. One judge call per matched step: the cost line on Ship counts them.
- `grades.json` gains `steps: [{ step, pass, reason }]` per check. The run summary keeps `failed_checks` as now and adds the step index of the first failure.

**Screens**: the trial timeline with each result under its step; the task editor's "Where it applies" field.

**Open**: should a step check that runs on every tool call count each call toward the weighted score, or count once? Recommended: once.

## 2. Production monitoring

**Decisions**

- What is committed is a **daily summary**, not one file per trace: `evals/monitor/<date>.json`, holding counts and rates per check and judge, with intervals, the sample size and the cost. Git stays the source of every number a person reads, and a day is one small file. Each trace's verdict goes to the transcript store, like a trial's.
- Only checks that can run on a trace with no end state: trusted judges, transcript checks, and code checks that read the transcript. Outcome checks need a trial, so they do not run here.
- Sampling and cost: `monitor.sample` (a share of traces, or a number a day) and `monitor.budget_usd` a day. The sampler's clusters keep the sample spread across kinds of conversation.
- Judge-error correction applies, as in runs: a judge's rate is corrected by its true positive and negative rates, with the interval to match.
- An alert fires when a rate rises significantly above its last 28 days, using the interval, or crosses a fixed `max_fail_rate`. It appears in Home's Up next. Slack or a webhook comes later.
- Placement: a **Production** page in the Library, beside Runs and trials, and one line on Home. Not a fifth place: the four places answer what a person does next, and monitoring feeds them (failures go to Teach, gaps to Cover).
- Failing traces join the review queue's priority lane (section 3).

**Screens**: Library → Production, with trends, alerts and the day's sample.

**Open**: where the daily job runs. Recommended: the scheduled GitHub workflow that already runs the sampler, committing the summary to a branch like any other pending change.

## 3. Choosing what people review

The risk: if people only read traces a judge already failed, their labels skew toward failures, and a judge calibrated on them looks better than it is.

**Decisions**

- A review batch has two lanes, and every label records which one it came from (`lane: random | priority`).
  - **Random**: a fixed share drawn as today (one per cluster, then random). This lane is the only source of a judge's **test** split, so its true positive and negative rates describe real traffic.
  - **Priority**: traces a judge failed or answered Unknown, code-check failures, production alerts, ordered by how unsure the judges were. Labels here can go to the train and dev splits.
- Default mix: 30% random, 70% priority. Set in `sources.sampler.random_share`.
- The queue says why each trace is there, in a word: Random, Judge failed, Judge unsure, Alert.
- No confidence model is needed to start: Fail and Unknown order the lane. A probability judge (section 4) orders it better later.

**Screens**: Teach → Label, with the lane and the reason on each trace.

**Open**: the default random share. 30% keeps a test split of about 60 labels after a few batches; lower needs more reviewing to get there.

## 4. Probability judges

**Decisions**

- A new judge kind, `kind: score`, returns a probability of the failure (a model such as Jev). The existing kind is `kind: text`: critique first, then Pass, Fail or Unknown. That rule stays for text judges.
- A score judge has a `cutoff` and a `band`: at or above the cutoff it is Fail, within the band around it Unknown, below it Pass. A person picks both on the dev set, seeing the true positive and negative rates at each cutoff.
- Calibration locks the cutoff and band with the prompt and model: changing any of them marks the judge stale. The test set still runs once.
- A score judge gives no critique, so a failure it finds is explained by Claude on request, as trials are today. The explanation is advice, never a verdict.

**Screens**: the judge page's cutoff chooser.

**Open**: whether to allow a score judge in the quality suite before it has been compared against a text judge on the same labels. Recommended: allow it; its trust rule is the same.

## 5. Agreement between reviewers

**Decisions**

- A share of labelled traces (default 10%, `labels.second_read`) is put in front of a **different** reviewer, who does not see the first label. Reviewers are told apart by git user name locally and by sign-in when hosted.
- Per failure mode: percent agreement and Cohen's kappa, each with its interval and count. Kappa under 0.6 warns that the definition is unclear and suggests rewriting it before trusting a judge built on it.
- Disagreements are shown side by side. A third person (or the two together) records the resolution, which is a new label line; earlier lines are never edited.
- A judge's agreement with people can then be read against people's agreement with each other: a judge cannot be expected to beat the humans.

**Screens**: Teach → a failure mode's agreement panel, and the "second read" item in the queue.

**Open**: whether a project with one reviewer sees this at all. Recommended: hidden until a second annotator labels something.

## 6. Worst slices

**Decisions**

- Slices come from fields that already exist: a trace's metadata (persona, scenario, customer tier), a task's tags and suite, and failure modes. No new files.
- Each slice shows its pass rate, interval, count and change since the base run. Slices under 10 trials are greyed "too few to tell" and never sorted to the top.
- Ship shows the slices that moved most between the two runs; Cover shows the worst slices right now.
- Many slices means some look bad by chance. The list says how many slices were compared, and a slice is only marked "real" after correction for that number (Holm).

**Screens**: Ship → Slices tab.

**Open**: which metadata keys become slices by default. Recommended: every key with 2 to 12 values; a key with more is a list, not a slice.

## 7. Multi-turn conversations into tests

Today, turning a trace into a test keeps only the first customer message.

**Decisions**

- A task's input may hold the whole conversation's customer side: `input.turns: [...]`. The agent's script receives them in `LITMUSTEST_INPUT` and plays them in order, one per agent reply. This is a change to the runner's contract, so the example agent and `docs/SCHEMAS.md` change with it.
- Alternative per task: `input.user: simulated` with a goal, drafted from the trace, for when the agent's replies may differ enough that the recorded words no longer fit.
- Promote offers both, recommending **replay** for regression (repeatable) and **simulate** for capability.
- A replayed conversation where the agent's reply no longer fits the next scripted turn is still graded, and the trial is marked "diverged at turn N" so a person can tell.

**Screens**: the promote dialog.

**Open**: how "diverged" is detected without a model. Recommended: start with a person's mark on the trial, and add a cheap judge later.

## 8. Redesigns of screens built without mockups

Cover → AI paths and Ship's verdict, trigger, noise-floor and skipped sections (docs/stories/pr-evals.md) were built without mockups. The canvas redraws them in the v2 style: the verdict sentence and trigger in the page heading, the noise floor in the gate rows instead of a separate list, and the skipped pull requests in the run picker, as the stories first asked.

## Not designed

- Dashboards per environment (local, dev, prod): wait until a team asks. Runs now record what triggered them, which covers most of the need.

## Built (2026-12-21)

All eight are built, each with the recommended answer to its open question. Tests: `tests/{steps,monitor,lanes,score_judge,agreement,slices,promote_turns}.test.ts`, plus new rows in `tests/parity.test.ts` and the smoke routes.

Where the build departs from the decisions above:

- **§2 Production monitoring.** The daily cap is `monitor.per_day` (one call per trusted judge per trace); there is no `budget_usd`, because the judges report no cost. Alerts reach Home and `litmustest doctor`; there is no Slack or webhook. `litmustest monitor --write-workflow` scaffolds the daily job, which opens a pull request with the day's summary. Code checks run on production only when listed under `monitor.code`.
- **§3 Review lanes.** The priority lane is filled from production verdicts (Fail or Unknown, from judges and from the code checks listed under `monitor.code`) and disputes, most unsure first: Unknown, then a score judge's Fail by how near its cutoff, then a text judge's Fail, then a code check's. Suite-run failures are reviewed on the trial page, not in the queue.
- **§4 Probability judges.** `provider: jev` calls TypeSafe's endpoint; checked once against the live API (jev-1.16.0 answers `{"type": "noul", "noul": p}`). `provider: anthropic` asks Claude for the probability. The judge form switches a judge between a verdict and a probability.
- **§6 Worst slices.** Ship → Slices for a run pair; Cover → Slices for the latest run alone, worst first.
- **§7 Multi-turn tests.** "Went off course at" sits in the trial page's triage strip for multi-turn tasks and is saved with the triage as `diverged_at` (`litmustest triage … --diverged-at N` from the CLI).
- **§8 Redesigns.** Ship's skipped pull requests sit in a "Skipped" popover beside the run picker, not inside the picker's own list, which is a native select.

# litmustest

A plugin for coding agents that takes a team from raw AI-product traces to a trusted, CI-gated eval suite, with a local dashboard that edits the eval files in git.

It reconciles two sources: the evals-skills course method (error analysis → binary judges → calibration) and Anthropic's agent-eval guidance (tasks, outcomes, trials, suites, error bars). Read `docs/SPEC.md` first. Everything else in `docs/` supports it.

## The three rules everything depends on

1. **`evals/` in git is the source of truth.** The dashboard, the CLI and the skills all read and write the same files. No separate database. Nothing changes a grader, label, task or gate without a reviewable diff.
2. **Agents propose; people decide.** Every edit a skill makes arrives as a diff on a branch. A person commits it. Reading traces and labeling calibration data are human-only and are never automated.
3. **No judge counts until it is calibrated.** A judge needs TPR and TNR ≥ 90% on a held-out test set, run once. Editing its prompt or model marks it stale, and stale verdicts are excluded from scores and gates.

## Reconciled method (one line each)

- The unit of work is a **task**: input, checks, reference solution, suite. Failure modes are tags on checks.
- Every **check is binary**. A task reports both strict pass (all checks) and a weighted score.
- **Code checks before judges.** Outcome checks (real end state) for agents that change things.
- **Judges**: one failure mode each, Pass/Fail/Unknown, few-shot from the train split only, critique before verdict.
- **Trials**: 5 per task by default; report pass@1 and pass^k; tag infra failures separately.
- **Every number carries error bars**: bootstrap over tasks and judge confusion together; paired comparisons between runs.
- **Suites**: regression (near 100%), capability (hill to climb), quality (trusted judges only). Saturated capability tasks graduate to regression.

## Repo layout

```
.claude-plugin/marketplace.json  # the marketplace: points at plugin/
.agents/plugins/marketplace.json # the same marketplace for Codex (untested; docs/CODEX.md)
plugin/                   # the plugin: .claude-plugin/plugin.json (name litmustest), skills/<name>/SKILL.md; .codex-plugin ships untested
                          # modified upstream skills carry the Apache 2.0 attribution comment
schemas/                  # JSON Schema 2020-12 for every file under evals/; $id versioned under /v1/
packages/cli/             # the CLI, published on npm as `@concertedlabs/litmustest` (command: `litmustest`; TypeScript, Node >= 22); schemas copied in at publish
examples/support-agent/   # the sample repo: agent, trace generator, seed evals, a Dockerfile for the container environments
tests/                    # vitest: schemas/examples/<schema>/{valid,invalid}.*, fixtures/{good,bad}/evals
scripts/gen-schema-docs.ts  # writes docs/SCHEMAS.md from the schema descriptions
scripts/gen-tokens-css.ts   # writes packages/cli/ui/tokens.css from brand/tokens.json
packages/cli/ui/          # the dashboard: static HTML, CSS and ES modules, no build step; served by `litmustest serve`. app.js boots; routes.js maps places (#/home, #/ship, #/teach/…, #/cover/…, #/library/…) to screens; shell.js, explainer.js, screens/*.js
packages/cli/src/server/  # app (routes and validated writes), pending (the tray), overview (read models), home (the verdict, gates, ranked Up next and run history), teach (the rail's counts, grouping notes by hand), judges, discover_route, promote (trace to task, expected flips, PR comment)
packages/cli/src/{stats,judge_run,calibrate,draft}.ts  # error bars and judge-error correction; running a judge; the calibration workflow; drafting graders
packages/cli/src/server/hosted.ts  # hosted mode: GitHub App auth, a server-side clone, HostedGit and HostedPending, sign-in, a commit and push per save; built, not deployed (docs/HOSTED.md)
packages/cli/src/write_cli.ts  # the dashboard's writes as commands (label, triage, dispute, mode, set, pending, prefs, promote, flip), each a call into the App method its route uses; tests/parity.test.ts maps every write route to its command
packages/cli/src/{run,compare,ci}.ts  # the runner (agent.command per trial, grading, summaries); paired comparison and gates; the CI entry
packages/cli/src/ci_{trigger,history,report,calibrate,detect}.ts, server/ci_route.ts  # evals on the PRs that change behaviour (docs/stories/pr-evals.md): the AI-path filter and the GitHub event; the history artifact and the one PR comment; Safe to merge / Hold / Skipped from the glossary; the noise floor; AI-path detection, filter misses, miss and waste rates
packages/cli/src/{steps,monitor,agreement,slices}.ts, server/{production,agreement}_route.ts  # docs/stories/next-design.md: checks on one step of a trial (`at`); daily production monitoring (evals/monitor/); agreement between reviewers and blind second reads; worst slices with Holm's correction
packages/cli/src/{environments,outcome}.ts  # where a trial's command runs (inprocess, docker, harbor; the last two tested against fakes only); how an outcome check reads the end state (trial.state, or the runner's own sql, fs and http readers)
packages/cli/src/storage/  # where raw transcripts live: TranscriptStore with local, s3, gcs (one SigV4 signer over fetch), braintrust and langfuse; remote backends are tested against fakes only. Readers go through a read-through cache under .litmustest/cache/
packages/cli/src/{coverage,coverage_cli}.ts, server/coverage_route.ts  # coverage: spec, surface, risk, traffic, code and frontend maps with depth; docs/COVERAGE.md says what it does not measure
packages/cli/src/{explain,explain_run}.ts  # why a trial failed: a template from the data (no model) and Claude's reading, stored as trials[n].explanation; advice only, never a verdict
packages/cli/src/{sample,graduate}.ts, adapters/platforms.ts  # the production sampler; graduation, saturation and doctor; Langfuse and Braintrust pull adapters
packages/cli/src/{glossary,glossary_facts,glossary_cli}.ts, explain/, server/glossary_route.ts  # the explainer: plugin/glossary/terms.yaml rendered from typed facts by explain(); docs/EXPLAINER.md is the contract, docs/stories/explainer.md the plan
scripts/lint-terms.ts       # npm run lint:terms: fails on printed jargon (plugin/glossary/jargon.yaml) with no glossary entry
docs/, brand/, design/    # spec, decisions, brand book, tokens, logos, mockups
```

A user's `evals/` directory (what the CLI, server and skills read and write):

```
evals/
  litmustest.yaml         # sources, runs, judges, gates, storage, ci
  failure_modes/*.yaml
  tasks/**/*.yaml
  refs/<task id>.json     # reference solution per task; must pass every check
  graders/code/*.py       # check(trial: dict, args: dict) -> bool
  graders/judges/<name>/{prompt.md,judge.yaml,calibration.json}
  labels/*.jsonl          # trace_id, label, note, annotator, timestamp; append-only
  datasets/{traces,synthetic}/
  batches/<name>.yaml      # review batches sampled by `litmustest ingest`
  suites/{regression,capability,quality}.yaml
  monitor/<date>.json     # one day of production monitoring, written by `litmustest monitor` only
  ci/                     # calibration.json (the noise floor; written by `litmustest ci calibrate` only), skips.jsonl and reviews.jsonl (append-only)
  runs/                   # summaries committed; raw transcripts in the store named by storage.transcripts (local and git-ignored by default)
```

`npm test` runs everything; `npm run build` compiles the CLI; `npm run docs:schemas` regenerates `docs/SCHEMAS.md` and `npm run docs:tokens` regenerates `packages/cli/ui/tokens.css` (never edit either by hand); `npm run validate -- <evals dir> [--deep]` runs the validator from source; `node packages/cli/dist/main.js serve --dir <evals dir>` starts the local server and dashboard on http://127.0.0.1:4242.

## Conventions

- Plain text files, JSON Schema for every file type (`docs/SCHEMAS.md`). Validate on every write. Add a valid and an invalid example under `tests/schemas/examples/` with every schema change.
- Trace shape: OpenTelemetry GenAI conventions internally; a JSONL adapter for plain logs; Langfuse and Braintrust pull adapters map to the JSONL shape first. Labels reference trace ids, never positions.
- A change that spans files (a graduation moves a task and edits two suite lists) goes through `App.putFiles`, which validates once and reverts all together.
- Every writer that leaves a file under `evals/` ends in `App.wrote(paths)`: locally it feeds the Pending tray, in hosted mode it commits to the pull-request branch. Never call `pending.track` anywhere else (`tests/hosted.test.ts` checks).
- Pin judge model ids to one exact id (`claude-opus-5-5`, or a dated snapshot where the provider issues them). Never a floating alias such as `-latest`; calibration records the id it measured and a change marks the judge stale.
- Identifiers are `snake_case` and are what the dashboard shows in mono.
- Words a person reads about evals come from `plugin/glossary/terms.yaml`. A new header, pill or metric needs a term (the smoke test's lint fails otherwise), and an explanation never types a number: it prints a fact.
- Target Claude Code first; keep the Codex manifest the fork ships, marked untested (DECISIONS.md #5).
- License: Apache 2.0. Modified upstream skills carry a "Modified from ai-evals-course/evals-skills (Apache 2.0)" header.

## Where things are

| Need | File |
| --- | --- |
| Full spec, architecture, build phases | `docs/SPEC.md` |
| The six decisions with recommendations | `docs/DECISIONS.md` |
| What each screen does and the write-back model | `docs/SCREENS.md`, `design/mockups/v2/*.dc.html` (the redesign; v1 in `design/mockups/`) |
| The redesign build plan: tracks, PRs, route map | `docs/stories/redesign.md` |
| Colours, type, spacing, voice, component rules | `docs/BRAND.md`, `brand/tokens.json`, `brand/logos/` |
| What "done" means per phase | `docs/ACCEPTANCE.md` |
| What coverage measures, and what it does not | `docs/COVERAGE.md` |
| Hosted mode: the GitHub App, environment, deploy notes, what is untested | `docs/HOSTED.md` |
| Codex: what ships, what was checked against its docs, the test checklist | `docs/CODEX.md` |
| The protocol for the open "50 traces in an hour" acceptance line | `docs/LABELLING-STUDY.md` |
| What happened when each skill was followed once by an agent, and what was fixed | `docs/SKILL-RUNS.md` |
| The explainer: glossary format, template rules, surfaces | `docs/EXPLAINER.md` |
| Phase 1 brief: schemas and sample repo | `docs/FIRST-BRIEF.md` |
| How we compare with the two sources | `docs/COMPARISON.md` |

## Working agreement for this repo

- One PR per phase milestone. Each PR is reviewed against `docs/ACCEPTANCE.md` before merge.
- A skill writes files under `evals/` and stops; the Pending changes tray shows every uncommitted change there, and a person commits. `litmustest discover` is the model-backed step of error discovery; it proposes and writes only with `--apply`.
- The runner's contract: `agent.command` runs once per trial in a fresh directory and must leave `trial.json` in the reference-solution shape, including the end state in `state` (the agent's own script snapshots it; an outcome check with `read` has the runner read the state itself from the trial directory or over HTTP). Only trusted judges count; infra failures are excluded and reported.
- Judges: one failure mode each, few-shot from the train split only, critique before verdict, Unknown allowed. `litmustest calibrate` is the only writer of `calibration.json`, with one exception below. A judge counts in gates only while `status: trusted`.
- Never hand-edit `calibration.json` or `ci/calibration.json`; they are written by `litmustest calibrate` and `litmustest ci calibrate` only. The one exception is the server marking a trusted calibration `stale` when the judge's prompt or model changes; the API refuses direct writes to it.
- The dashboard is a client of the CLI and the files. If something works in the dashboard but not the CLI, that is a bug. A new PUT or POST route in `serve.ts` needs a command and a row in `tests/parity.test.ts`.
- `litmustest label` and `litmustest dispute` are for a person at a terminal. No skill or agent runs them.
- Mockups in `design/mockups/v2/` are the UI reference for the redesign (`docs/stories/redesign.md`); the v1 mockups in `design/mockups/` describe screens not yet replaced. Replicate their values from inline styles and `brand/tokens.json`; do not copy the markup wholesale. In `packages/cli/ui/` every colour, radius and spacing is a `var(--token)` from the generated `tokens.css`; no hex values in `app.css`.

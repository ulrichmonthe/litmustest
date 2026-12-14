# litmustest

A plugin for coding agents that takes a team from raw AI-product traces to a trusted, CI-gated eval suite, with a local dashboard that edits the eval files in git.

It reconciles two sources: the evals-skills course method (error analysis, binary judges, calibration) and Anthropic's agent-eval guidance (tasks, outcomes, trials, suites, error bars). Every number carries its margin of error. Every edit an agent makes lands as a reviewable diff. No judge counts until it is calibrated.

Install name is `litmustest`, no hyphen. The `litmus-test` packages on npm and PyPI are unrelated projects.

**New to evals, or not a developer?** Start with the [user guide](docs/USER-GUIDE.md): plain English, with a screenshot of every screen.

## Status

Phases 1 to 3 are complete and Phase 4 is in progress (hosted mode is built and tested against a fake GitHub API, but not deployed: see `docs/HOSTED.md`). The CLI is published on npm as `@concertedlabs/litmustest`; see `CHANGELOG.md` for the current version.

## What is here

| Path | What |
| --- | --- |
| `docs/USER-GUIDE.md` | How to use the dashboard, for people new to evals |
| `CLAUDE.md` | Project rules and the map of this repo |
| `docs/SPEC.md` | What we are building, the reconciled method, architecture, phases |
| `docs/DECISIONS.md` | The six decisions and their outcomes |
| `docs/FIRST-BRIEF.md` | Phase 1 brief: schemas, validator, sample repo |
| `docs/ACCEPTANCE.md` | What "done" means per phase |
| `docs/SCREENS.md`, `design/mockups/` | The eight dashboard screens |
| `docs/BRAND.md`, `brand/` | Brand book, design tokens, logos |
| `schemas/` | JSON Schema (draft 2020-12) for every file under `evals/` |
| `packages/cli/` | The `litmustest` CLI, server and dashboard |
| `plugin/` | The Claude Code plugin: manifest and 14 skills. Start with `evals-start`, which routes to the rest. |

## Install the plugin

```bash
claude plugin marketplace add ulrichmonthe/litmustest
claude plugin install litmustest
```

The skills call the `litmustest` CLI, installed separately: `npm install -g @concertedlabs/litmustest` (the command it installs is `litmustest`). Codex manifests ship but are untested: they were checked against Codex's plugin documentation, not run (`docs/CODEX.md`).

## Commands

| Command | Does |
| --- | --- |
| `litmustest init` | Scaffolds `evals/`, detects a JSONL trace source |
| `litmustest ingest <file>` | Normalizes traces, clusters, samples a review batch |
| `litmustest serve` | The dashboard: review queue, failure modes, judges, overview, run compare, transcripts |
| `litmustest serve --hosted --repo owner/name` | The same dashboard for a team: GitHub sign-in, every save a commit on a pull-request branch. Built, not deployed (`docs/HOSTED.md`) |
| `litmustest discover` | Groups reviewers' notes into failure-mode files, as a diff |
| `litmustest draft-judge` / `draft-check` | Drafts a judge or a code check from labels |
| `litmustest calibrate <judge>` | Dev runs, then the held-out test once; TPR/TNR with intervals |
| `litmustest run` | k trials per task, graded, with error bars; infra failures excluded. Trials run in process, in a docker container or as a Harbor job (`runs.environment`; the two container environments are tested against fakes only, not yet run for real). Outcome checks can have the runner read the end state itself (SQLite, files, HTTP). `runs.budget_usd` stops the run when the recorded cost reaches it |
| `litmustest coverage` | How much of the application the evals cover: spec cases, API routes or tools, failure modes, production traffic, code lines and pages, each guarded, checked, planned or none (docs/COVERAGE.md) |
| `litmustest explain` | Plain-language reasons for failed trials: what was tested, which step went wrong, what kind of failure, what would make it pass; Claude's reading is saved in the run summary |
| `litmustest explain <term>` | What a term means, why it matters, what good looks like, and what it means in this repo with the next step; the dashboard's ? popovers and the PR comment use the same glossary (`docs/EXPLAINER.md`) |
| `litmustest compare A B` | Paired deltas, flips, failure-mode and cost deltas; `--comment` posts it on the pull request |
| `litmustest ci` | Gated suites, PR comment, non-zero on a crossed gate. `--write-workflow` scaffolds the GitHub Action; it uploads the transcripts as a build artifact unless `storage.transcripts` names a remote store |
| `litmustest sample` | The production sampler: new traces since the last batch, on a schedule |
| `litmustest graduate` | Capability tasks that passed every trial for 3 runs move to regression |
| `litmustest doctor` | Eval health and the next step |
| `litmustest validate` | Every file against its schema and the cross-file rules |
| `litmustest label` / `dispute` | A person's label on a trace, or a disagreement with a judge's verdict, from a terminal. Human-only: refused without a terminal unless `--annotator` names who decided |
| `litmustest triage` | Confirm or override why a trial failed |
| `litmustest promote <trace>` | A reviewed trace becomes a task, a drafted reference and a suite entry, as one pending change |
| `litmustest flip A B <task> --expected` | Mark a flip between two runs as expected; it explains the change, it never waives a gate |
| `litmustest mode new\|set\|merge\|retire` | Create, edit, merge or retire a failure mode |
| `litmustest set <path>` | The validated save behind every dashboard editor: `key=value` on a task, judge or config, or a whole file with `--from` |
| `litmustest pending` | The Pending changes tray: `status`, `commit`, `pr`, `discard` |

Every write the dashboard makes has a command that calls the same code, so a refused save is refused in both places and a judge goes stale either way. `tests/parity.test.ts` holds the table of routes to commands and fails when a route has none.

## Development

```bash
npm install
npm test
npm run build
node packages/cli/dist/main.js validate examples/support-agent/evals
```

## License

Apache 2.0. Built on the evals-skills course method (ai-evals-course/evals-skills, Apache 2.0) and Anthropic's agent-eval guidance. Modified upstream skills carry a "Modified from ai-evals-course/evals-skills (Apache 2.0)" header.

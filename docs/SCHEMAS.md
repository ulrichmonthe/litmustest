# Schemas

Generated from `schemas/*.json` by `npm run docs:schemas`. Do not edit by hand.

Every file under `evals/` has a JSON Schema (draft 2020-12), versioned under `https://litmustest.dev/schemas/v1/`. `litmustest validate` checks every file against its schema and then applies the cross-file rules listed at the end.

| Schema | File | Purpose |
| --- | --- | --- |
| [config](#config) | `evals/litmustest.yaml` | Config |
| [failure_mode](#failure_mode) | `evals/failure_modes/<name>.yaml` | Failure mode |
| [task](#task) | `evals/tasks/**/<id>.yaml` | Task |
| [check.code](#checkcode) | `inline in a task` | Code check |
| [check.judge](#checkjudge) | `inline in a task` | Judge check |
| [check.outcome](#checkoutcome) | `inline in a task` | Outcome check |
| [check.transcript](#checktranscript) | `inline in a task` | Transcript check |
| [reference_solution](#reference_solution) | `evals/refs/<task id>.json` | Reference solution |
| [judge](#judge) | `evals/graders/judges/<name>/judge.yaml` | Judge |
| [calibration](#calibration) | `evals/graders/judges/<name>/calibration.json` | Calibration |
| [label](#label) | `evals/labels/<batch>.jsonl (one object per line)` | Label |
| [suite](#suite) | `evals/suites/<name>.yaml` | Suite |
| [run_summary](#run_summary) | `evals/runs/<run id>.json` | Run summary |
| [trace](#trace) | `evals/datasets/traces/<id>.json` | Trace |
| [trace.jsonl_adapter](#tracejsonl_adapter) | `ingest input only; never stored` | JSONL trace (adapter input) |
| [batch](#batch) | `evals/batches/<name>.yaml` | Review batch |
| [ci_calibration](#ci_calibration) | `evals/ci/calibration.json` | Noise floor |
| [ci_skip](#ci_skip) | `evals/ci/skips.jsonl (one object per line)` | CI skip |
| [ci_review](#ci_review) | `evals/ci/reviews.jsonl (one object per line)` | Filter review |
| [monitor_day](#monitor_day) | `evals/monitor/<date>.json` | Production day |

Shared definitions (names, timestamps, model ids, gates, confusion matrices) live in [common](#common).

## config

evals/litmustest.yaml. Where traces come from, how runs execute, how judges are trusted, what CI enforces, and where results go.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `version` | `1` |  | default `1` | Config schema version. |
| `project` | [name](#name) | yes |  | The project this evals/ folder belongs to. |
| `sources` | object | yes |  | Where traces come from. |
| `runs` | object | yes |  | How tasks execute. |
| `judges` | object | yes |  | Defaults for judge checks. |
| `gates` | map of [gate](#gate) | yes |  | Per-suite gates, keyed by suite name. |
| `storage` | object |  |  | Where run output goes. Summaries are small and go in git; transcripts are evidence and get a stable address. |
| `ci` | object |  |  |  |
| `agent` | object |  |  | How the runner starts the agent for one trial. The command runs once per trial in a fresh trial directory and must leave <trial_dir>/trial.json in the reference_solution shape (output, state, tool_calls, transcript, optional usage and latency_ms). Placeholders: {task}, {task_file}, {trial_dir}, {trial}, {evals}; the same values arrive as LITMUSTEST_TASK, LITMUSTEST_TASK_FILE, LITMUSTEST_TRIAL_DIR, LITMUSTEST_TRIAL, LITMUSTEST_INPUT (JSON) and LITMUSTEST_EVALS. Under docker and harbor the paths are the ones inside the container and the command line goes to a shell there. |
| `coverage` | object |  |  | Maps of the application that `litmustest coverage` measures the eval suite against: spec (test-case ids in your docs), surface (API routes or tool names the trials actually call), risk (failure modes by severity, always on), traffic (the surface items production traces used, on when surface is set and traces are ingested), code (lines that ran during the suites, from a report your process writes) and frontend (pages the trials opened). |
| `explain` | object |  |  | The explainer (docs/EXPLAINER.md). |
| `monitor` | object |  |  | Production monitoring: `litmustest monitor` scores a daily sample of sources.traces with the trusted judges and the checks listed here, and writes evals/monitor/<date>.json. |
| `review` | object |  |  | How people's labels are checked against each other. |

#### `sources`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `traces` | object | yes |  |  |
| `sampler` | object |  |  | How a review batch is drawn from the source. |

##### `traces`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `format` | `otel` · `jsonl` · `langfuse` · `braintrust` · `langsmith` | yes |  | otel and jsonl ship in Phase 1; the platform adapters are Phase 4. |
| `path` | string |  | min length 1 | A file or glob, relative to the repo root, for jsonl and otel. Ignored for platform formats. |
| `project` | string |  |  | For braintrust: the project id to pull logs from. Credentials come from the environment (BRAINTRUST_API_KEY; LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_HOST). |

##### `sampler`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `every` | `manual` · `daily` · `weekly` |  | default `"manual"` |  |
| `size` | integer |  | ≥ 1, ≤ 1000, default `60` | Traces per batch. |
| `clusters` | integer |  | ≥ 1, ≤ 100, default `8` | Number of clusters; one representative per cluster, the rest random. |
| `random_share` | number |  | ≥ 0.1, ≤ 1, default `0.3` | The share of a review batch drawn at random (one per cluster, then at random). The rest is the priority lane: traces a production judge or check failed or was unsure about. Only random-lane labels go into a judge's test split. |

#### `runs`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `trials` | integer |  | ≥ 1, ≤ 100, default `5` | Trials per task unless the task overrides. |
| `concurrency` | integer |  | ≥ 1, ≤ 256, default `4` | Trials running at the same time. |
| `budget_usd` | number |  | ≥ 0 | Stop starting new trials once the run's recorded cost (usage.cost_usd from each trial.json) reaches this. Trials already running finish; the run summary records what was skipped under `budget`. 0 or absent means no limit. |
| `environment` | `inprocess` · `harbor` · `docker` |  | default `"inprocess"` | Where each trial runs. inprocess: the command is a child process on this machine. docker: a fresh container per trial (see runs.docker). harbor: a one-trial Harbor job per trial (see runs.harbor). |
| `resources` | object |  |  |  |
| `docker` | any or any |  |  | For environment: docker. Each trial runs as `docker run --rm` with the trial directory mounted at /trial and evals/ mounted read-only at /evals; {trial_dir}, {task_file} and {evals} are filled with those container paths. The command goes to `sh -lc` inside the container. Give image or build. |
| `harbor` | object |  |  | For environment: harbor (https://harborframework.com). Each trial is a generated Harbor task run once with Harbor's oracle agent, which runs the agent command inside the task's container. The trial directory is /logs/artifacts; the task file is at /solution/task.yaml; the rest of evals/ is not mounted, so bake what the command needs into the image. |

##### `resources`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `cpus` | number |  | > 0 | CPU limit per trial. Applied by docker (--cpus) and harbor; not enforced in process. |
| `memory_mb` | integer |  | ≥ 128 | Memory limit per trial in MB. Applied by docker (--memory) and harbor; not enforced in process. |
| `timeout_s` | integer |  | ≥ 1, default `600` | Seconds before a trial is killed and tagged as an infra error (timeout). In process the whole process group is killed. |

##### `docker`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `image` | string |  | min length 1 | An image that already exists locally or can be pulled. |
| `build` | object |  |  | Build the image once at the start of the run. |
| `network` | string |  | min length 1 | Passed to --network, e.g. none or host. |
| `mounts` | array of string |  |  | Extra volumes as host:container[:ro]. The host side is relative to the repo root. |
| `workdir` | string |  | min length 1 | Working directory inside the container (-w). Default: the image's own. |
| `pass_env` | array of string |  | unique | Names of environment variables on this machine to pass into the container (an API key, for example). Only the name is written anywhere; the value is read from the environment at run time. |

###### `build`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `context` | string | yes | min length 1 | Build context, relative to the repo root. |
| `dockerfile` | string |  | min length 1 | Dockerfile path, relative to the repo root. Default: <context>/Dockerfile. |

##### `harbor`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `image` | string | yes | min length 1 | The container image the command runs in (Harbor's [environment] docker_image). |
| `backend` | string |  | min length 1 | Harbor's environment backend, passed as `harbor run -e`. Default: Harbor's own default (docker). |
| `workdir` | string |  | min length 1 | Directory the command starts in. |
| `pass_env` | array of string |  | unique | Names of environment variables on this machine to pass into the container (an API key, for example). Only the name is written anywhere; the value is read from the environment at run time. |

#### `judges`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `default_model` | [model_id](#model_id) |  |  | Model used by a judge that does not pin its own. Must be a dated snapshot. |
| `trust_threshold` | number |  | ≥ 50, ≤ 100, default `90` | TPR and TNR (percent) a judge needs on the held-out test set to be trusted. |
| `stale_on_change` | boolean |  | default `true` | Mark a judge stale when its prompt hash or model changes. |
| `correct_for_judge_error` | boolean |  | default `true` | Correct reported pass rates for the judge's measured TPR/TNR. |

#### `storage`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `summaries` | string |  | default `"evals/runs"` | Directory for run summaries, committed. |
| `transcripts` | object |  |  | Where each trial's trial.json, grades.json, stdout.txt and stderr.txt go. The run summary names them by transcript_ref (local:, s3://, gs://, langfuse:, braintrust:). With a remote backend the runner works in a local cache under .litmustest/cache/ and uploads after grading; readers fetch what is missing and keep it there. Credentials come from the environment only: s3 reads AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and optionally AWS_SESSION_TOKEN and AWS_REGION; gcs reads GCS_ACCESS_KEY_ID and GCS_SECRET_ACCESS_KEY (HMAC keys for the S3-compatible XML API); langfuse reads LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY and LANGFUSE_HOST; braintrust reads BRAINTRUST_API_KEY and BRAINTRUST_PROJECT_ID. |

##### `transcripts`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `backend` | `local` · `s3` · `gcs` · `braintrust` · `langfuse` · `langsmith` | yes | default `"local"` | local: a git-ignored directory. s3 and gcs: one object per file. braintrust and langfuse: one trace per trial, tagged with run, task and trial. langsmith is not written yet and is refused with an error. |
| `path` | string |  |  | local: the directory, relative to the repo root (default .litmustest/transcripts). s3 and gcs: optionally the bucket URI (s3://bucket/prefix) instead of bucket and prefix. |
| `bucket` | string |  | min length 1 | s3 and gcs: the bucket name. |
| `prefix` | string |  |  | s3 and gcs: key prefix inside the bucket. Objects are <prefix>/<run id>/<task id>/<n>/<file>. |
| `region` | string |  | min length 1 | s3: the bucket's region. Default: AWS_REGION, then us-east-1. |
| `endpoint` | string |  | uri | s3: a custom endpoint for an S3-compatible store (MinIO, R2); requests are then path-style. |
| `project` | string |  | min length 1 | braintrust: the project id to log to. Default: BRAINTRUST_PROJECT_ID. |

#### `ci`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `pr_comment` | boolean |  | default `true` | Post the comparison as a PR comment. |
| `base_run` | `latest_on_base_branch` · `latest` |  | default `"latest_on_base_branch"` | Which run a CI run is compared against. |
| `history` | `artifact` · `commit` |  | default `"artifact"` | Where CI keeps the run summaries of main and the nightly, and the skipped pull requests, between jobs. artifact: the litmustest-history build artifact, kept 90 days; nothing is committed. commit: the push and nightly jobs also commit their run summary to the branch (needs contents: write, and a branch protection rule that lets the workflow push). |
| `nightly` | string or `false` |  | default `"0 3 * * *"` | When every suite runs on the default branch, as a cron line in UTC. false turns the nightly run off. The workflow is generated from this value; re-run `litmustest ci --write-workflow --force` after changing it. |
| `triggers` | object |  |  | Which pull requests run the evals by themselves. Anyone can still run them on any pull request with the evals:run label, a `/litmustest run` comment or the Actions button. |

##### `triggers`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `ai_paths` | array of string |  | unique | Globs, relative to the repository root, for the files that can change the AI's behaviour: its code, prompts, tools and model settings. A pull request that touches none of them is skipped, and the skip is said on the pull request. Empty or absent: every pull request runs. `litmustest ci detect` proposes a list. |
| `suites` | array of [name](#name) |  | unique | The suites an automatic pull-request run covers. Default: every suite with a gate. |
| `always_on` | array of string |  | unique, default `["main"]` | Branches where every push runs, whatever it touches. Their runs are what pull requests are compared with. |

#### `agent`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `command` | string | yes | min length 1 | The command line, split on spaces (quotes respected), run without a shell. |
| `cwd` | string |  |  | Working directory, relative to the repo root. Default: the repo root. |
| `env` | map of string |  |  | Extra environment variables for the agent. |
| `reset` | string |  |  | Optional command run before each trial to reset external state (a database, a sandbox). Same placeholders. |
| `model` | string |  | min length 1 | The model id your agent calls, when one model does most of the work. Recorded with the noise floor (evals/ci/calibration.json), so changing it marks that measurement stale. litmustest does not pass it to the agent. |

#### `coverage`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `spec` | object |  |  | Requirements: every match of id_pattern in these files is one item. A task covers an item through `covers:` or a `source: spec:<id>` (case-insensitive). |
| `surface` | object |  |  | What the product exposes. Items come from an OpenAPI file, a scan of route decorators, or an explicit list (tool names, for an agent). A route counts as exercised when a trial in the latest run calls it; `covers:` can also claim one. |
| `code` | object |  |  | Code that ran while the suites ran. litmustest instruments nothing: your agent's own process has to write the report (for example with c8, nyc or coverage.py's lcov output) during `litmustest run`. |
| `frontend` | object |  |  | The product's pages. A page counts as exercised when a trial in the latest run opened its URL (a tool call whose url or path matches); `covers:` can also claim one. |

##### `spec`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `files` | array of string | yes | min 1 items | Paths or globs relative to the repository root. |
| `id_pattern` | string | yes | min length 1 | A regular expression for one spec id, e.g. SYS-[A-Z]+-\\d+. |
| `area_pattern` | string |  | min length 1 | A regular expression with one capture group that picks the area from an id. Default: the id without its trailing number. |

##### `surface`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `openapi` | string |  | min length 1 | Path to an OpenAPI JSON or YAML file, relative to the repository root. |
| `scan` | array of string |  | min 1 items | Globs of source files to scan for route decorators such as @app.get("/path") or router.post('/path'). |
| `items` | array of string |  | min 1 items, unique | An explicit list: "METHOD /path" or tool names. |
| `ignore` | array of string |  |  | Items to leave out, matched exactly or by a trailing *. |
| `group_depth` | integer |  | ≥ 1, ≤ 6 | How many path segments make an area for the chart. Default 2 (/api/play). |

##### `code`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `report` | string | yes | min length 1 | Path to an lcov tracefile or an Istanbul JSON report (coverage-final.json or coverage-summary.json), relative to the repository root. |
| `ignore` | array of string |  |  | Files to leave out. A trailing * matches a prefix. |
| `group_depth` | integer |  | ≥ 1, ≤ 6 | How many leading path segments make an area. Default 1. |

##### `frontend`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `routes` | array of string |  | min 1 items | Page routes, e.g. /settings or /orders/{id}. |
| `scan` | array of string |  | min 1 items | Globs of source files to scan: Next.js app/ and pages/ folders by file name, React Router and Vue Router files by their path declarations. |
| `ignore` | array of string |  |  | Routes to leave out. A trailing * matches a prefix. |

#### `explain`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `learn_more_url` | string |  | uri | Base URL of the Master Class guide. Learn more links go to <url>#ch-<n>; without it the chapter is named but not linked. |
| `plain_language_default` | boolean |  | default `true` | Whether Plain language starts on for someone who has not chosen. Each person's own choice lives in ~/.config/litmustest/prefs.json, not here. |

#### `monitor`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `per_day` | integer |  | ≥ 1, ≤ 100000, default `200` | Traces scored a day. Each trusted judge is one model call per trace, so this is also the cost cap. |
| `window_days` | integer |  | ≥ 1, ≤ 60, default `7` | The recent period an alert looks at. |
| `baseline_days` | integer |  | ≥ 1, ≤ 365, default `28` | The period before it that the recent fail rate is compared with. |
| `max_fail_rate` | map of number |  |  | Optional fixed limits by check: an alert when the recent fail rate is above it, whatever the baseline. |
| `code` | array of object |  |  | Code checks that can run on a production trace (they read only the transcript, never an end state). |

##### `code` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [name](#name) | yes |  |  |
| `fn` | string | yes | pattern `^graders/code/[a-z][a-z0-9_]*\.py$` |  |
| `failure_mode` | [name](#name) |  |  |  |

#### `review`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `second_read` | number |  | ≥ 0, ≤ 0.5, default `0.1` | The share of labelled traces a second reviewer reads without seeing the first label, to measure agreement per failure mode. |

## failure_mode

evals/failure_modes/<name>.yaml. One named way the product goes wrong, found by reading traces. Failure modes are tags on the checks inside tasks.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `name` | [name](#name) | yes |  | Must equal the file name without extension. |
| `definition` | string | yes | min length 20, max length 2000 | What counts as this failure, in plain words a judge and a new annotator can both apply. Say what Pass and Fail look like. |
| `severity` | [severity](#severity) | yes |  |  |
| `owner` | string |  | min length 1 | The person or team who decides what counts. |
| `examples` | array of [trace_id](#trace_id) |  | unique | Trace ids that show the failure clearly. Used in the editor, not as few-shot examples; those live in the judge. |
| `created` | [date](#date) | yes |  |  |
| `retired` | [date](#date) |  |  | Set when the mode is merged or no longer tracked. A retired mode cannot be referenced by a new check. |
| `merged_into` | [name](#name) |  |  | When retired by a merge, the surviving mode. |

## task

evals/tasks/**/<id>.yaml. The unit of work: an input, a reference solution, and binary checks. A task reports both strict pass (all checks) and a weighted score.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [name](#name) | yes |  | Must equal the file name without extension. |
| `suite` | [name](#name) | yes |  | The suite this task belongs to. Must exist under evals/suites/. |
| `source` | string | yes | pattern `^(trace:[^\s]+\|spec:[a-z0-9][a-z0-9-]*\|synthetic:[a-z0-9][a-z0-9-]*)$` | Where the task came from: trace:<trace id> for a promoted trace, spec:<slug> for a capability task written from the spec, synthetic:<slug> for generated input. |
| `description` | string |  | max length 1000 | One or two sentences on what this task tests. |
| `input` | object | yes |  | What the agent receives. Free shape; the sample repo uses { persona, message }. A conversation of several customer turns is kept as turns (a list of the customer's messages, played one after each agent reply), or as user: simulated with a goal for a simulated customer; the agent's script reads them from LITMUSTEST_INPUT. |
| `reference_solution` | [relative_path](#relative_path) | yes |  | Path to a reference_solution JSON that must pass every check before the task can join a suite. |
| `trials` | integer |  | ≥ 1, ≤ 100 | Overrides runs.trials in the config. |
| `checks` | array of [check.code](#checkcode) or [check.judge](#checkjudge) or [check.outcome](#checkoutcome) or [check.transcript](#checktranscript) | yes | min 1 items |  |
| `report` | array of `strict_pass` · `weighted_score` · `pass_at_k` · `pass_hat_k` |  | unique, default `["strict_pass","weighted_score","pass_at_k","pass_hat_k"]` |  |
| `tags` | array of [name](#name) |  | unique |  |
| `graduated_from` | [name](#name) |  |  | Set when a saturated capability task moved to regression. |
| `covers` | array of string |  | unique | Parts of the application this task covers, for `litmustest coverage`: spec ids (SYS-LOOP-03), routes ("POST /api/play/join") or tool names. Adds to what `source: spec:<id>` and the trials' own calls already count. |

## check.code

A deterministic check implemented as a function in graders/code/. Preferred over a judge whenever the failure mode is objective.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [name](#name) | yes |  |  |
| `type` | `"code"` | yes |  |  |
| `fn` | [relative_path](#relative_path) | yes | pattern `^graders/code/[a-z][a-z0-9_]*\.py$` | Path to a Python file exposing check(trial: dict, args: dict) -> bool. |
| `args` | object |  |  | Passed to the function as its second argument. With at, args.step also holds the matched step: index, role, content, and for a tool turn the call with its arguments and result. |
| `weight` | number |  | > 0, default `1` |  |
| `failure_mode` | [name](#name) |  |  | Optional tag. Must name an existing failure mode. |
| `at` | [step_selector](#step_selector) |  |  | Where in the trial this check applies. Omitted: the whole trial, once. |
| `optional` | boolean |  | default `false` | With at: skip the check when no step matches, instead of failing it with "never happened". |

## check.judge

A model-based check for one failure mode. Counts in a gate only when its judge is trusted.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [name](#name) | yes |  |  |
| `type` | `"judge"` | yes |  |  |
| `failure_mode` | [name](#name) | yes |  | The failure mode this check tags. Must exist. |
| `judge` | [name](#name) |  |  | The judge under graders/judges/. Defaults to the failure mode name. |
| `inputs` | array of `transcript` · `output` · `input` · `state` · `tool_calls` · `reference` |  | unique | What the judge is shown. Defaults to the judge's own inputs list. |
| `weight` | number |  | > 0, default `1` |  |
| `at` | [step_selector](#step_selector) |  |  | Where in the trial this check applies. The judge is called once per matched step and sees the conversation only up to that step. Omitted: the whole trial, once. |
| `optional` | boolean |  | default `false` | With at: skip the check when no step matches, instead of failing it with "never happened". |

## check.outcome

Reads the real end state after a trial (a database row, a file, an HTTP resource, a page) and compares it to what should be there. Without `read` the state is `trial.state`, the snapshot the agent's own script wrote into trial.json. With `read` the runner reads the state itself, so the agent's script cannot report a state that is not there.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [name](#name) | yes |  |  |
| `type` | `"outcome"` | yes |  |  |
| `backend` | `sql` · `fs` · `http` · `page` |  | default `"sql"` | What kind of state this is. It selects the reader when `read` is set; page has no reader and always uses trial.state. |
| `read` | object |  |  | How the runner reads the state after the trial. sql: `file` and `queries`. fs: `file` or `exists`. http: `url`. Paths are relative to the trial directory and may not leave it. `validate --deep` and `run --dry-run` have no trial directory, so there the check is compared against the reference solution's `state`. |
| `expect` | object | yes |  | Dotted path to a value in the state, e.g. refunds.status: processed, or rows[0].id. Every entry must match. |
| `weight` | number |  | > 0, default `1` |  |
| `failure_mode` | [name](#name) |  |  |  |

#### `read`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `file` | string |  | min length 1 | sql: a SQLite file in the trial directory, opened read-only. fs: a JSON file in the trial directory; the parsed JSON is the state. |
| `queries` | map of string |  |  | sql: one SELECT per `expect` key. The first column of the first row is the value; no row is null. |
| `exists` | array of string |  | min 1 items | fs: paths to test. The state is { exists: [true, false, ...] } in the same order, so expect exists[0]: true. |
| `url` | string |  | min length 1 | http: the resource to fetch; the JSON response is the state. {trial_dir}, {task} and {trial} are filled, and ${NAME} takes an environment variable. A network failure or a 5xx is an infra error, not a failed check; a 4xx gives the state { http_status }. |
| `method` | `GET` · `POST` |  | default `"GET"` |  |
| `headers` | map of string |  |  | http: request headers; ${NAME} takes an environment variable, so a token never sits in the task file. |

## check.transcript

A check on how the agent got there rather than what it produced. Always flagged path_check: true, and off by default in capability suites.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [name](#name) | yes |  |  |
| `type` | `"transcript"` | yes |  |  |
| `path_check` | `true` | yes |  | Marks this as a path check so suites can switch it off. |
| `max_turns` | integer |  | ≥ 1 |  |
| `max_toolcalls` | integer |  | ≥ 0 |  |
| `required_tools` | array of [name](#name) |  | min 1 items, unique | Each must be called at least once. |
| `forbidden_tools` | array of [name](#name) |  | min 1 items, unique | None may be called. |
| `weight` | number |  | > 0, default `1` |  |
| `failure_mode` | [name](#name) |  |  |  |

## reference_solution

evals/refs/<task id>.json, and the shape of every trial the runner grades. A known-good trial for a task: the output, end state, and tool calls that every check on the task must pass. Confirms the task is unambiguous.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `task` | [name](#name) | yes |  | The task id. Must match the task that references this file. |
| `output` | string |  |  | The final response the agent should give. |
| `state` | object |  |  | The end state an outcome check reads, keyed the way expect paths address it, e.g. { refunds: { status: processed } }. |
| `tool_calls` | array of object |  |  |  |
| `transcript` | array of object |  |  | Ordered turns, the derived view a judge receives. |
| `note` | string |  | max length 2000 | Why this is the right answer. |
| `author` | string |  |  |  |
| `at` | [timestamp](#timestamp) |  |  |  |
| `usage` | object |  |  | Filled by the agent harness for a real trial; absent on a hand-written reference. |
| `latency_ms` | integer |  | ≥ 0 |  |
| `trace_id` | [trace_id](#trace_id) |  |  | Set when the trial was also written as a trace, so a disputed verdict can label it. |

#### `tool_calls` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `name` | [name](#name) | yes |  |  |
| `args` | object |  |  |  |
| `result` | any |  |  |  |

#### `transcript` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `role` | `user` · `agent` · `tool` · `system` | yes |  |  |
| `content` | string | yes |  |  |
| `tool` | [name](#name) |  |  |  |

#### `usage`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `input_tokens` | integer |  | ≥ 0 |  |
| `output_tokens` | integer |  | ≥ 0 |  |
| `cost_usd` | number |  | ≥ 0 |  |

## judge

evals/graders/judges/<name>/judge.yaml. A model-based grader for exactly one failure mode. Critique before verdict; Pass, Fail or Unknown; few-shot examples from the train split only.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [name](#name) | yes |  | Must equal the directory name. |
| `failure_mode` | [name](#name) | yes |  | The one failure mode this judge detects. |
| `model` | [model_id](#model_id) | yes |  | Pinned to a dated snapshot. Changing it marks the judge stale. |
| `inputs` | array of `transcript` · `output` · `input` · `state` · `tool_calls` · `reference` | yes | min 1 items, unique | What the judge is shown. |
| `output` | object |  |  | The structured output the judge must produce. Critique comes first so the verdict is reasoned. |
| `few_shot` | array of object |  | max 10 items, unique |  |
| `prompt` | [relative_path](#relative_path) | yes | pattern `\.md$` | Path to prompt.md, relative to evals/. |
| `prompt_hash` | [common.json#/$defs/sha256](#commonjson#/$defs/sha256) | yes |  | SHA-256 of prompt.md. The validator recomputes it; a mismatch means the judge is stale. |
| `temperature` | number |  | ≥ 0, ≤ 1, default `0` |  |
| `version` | integer |  | ≥ 1, default `1` | Bumped by hand on every prompt or model change; TPR/TNR are tracked by version. |
| `kind` | `text` · `score` |  | default `"text"` | text: the judge writes a critique, then Pass, Fail or Unknown. score: it returns a probability that the failure is present (a model such as TypeSafe's Jev), and cutoff and band turn it into a verdict. A score judge writes no critique; Claude can explain a failure on request. |
| `cutoff` | number |  | > 0 | For kind score: Fail at or above this probability. Picked on the dev set; calibration locks it, and changing it marks the judge stale. |
| `band` | number |  | ≥ 0, ≤ 0.5, default `0.05` | For kind score: a probability within this distance of the cutoff answers Unknown and goes to a person. |
| `provider` | `anthropic` · `jev` |  | default `"anthropic"` | For kind score: who answers. jev calls TypeSafe's System One endpoint with TYPESAFE_API_KEY; anthropic asks Claude for the probability. |

#### `output`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `critique` | object | yes |  |  |
| `result` | object | yes |  |  |

##### `critique`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `type` | `"string"` | yes |  |  |
| `max_chars` | integer |  | ≥ 50 |  |

##### `result`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `enum` | `["Pass","Fail","Unknown"]` | yes |  |  |

#### `few_shot` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `trace_id` | [trace_id](#trace_id) | yes |  | Must come from calibration.splits.train. Never dev or test. |
| `label` | [label_value](#label_value) | yes |  |  |
| `note` | string |  | max length 1000 | Why it is a Pass or a Fail; shown to the model. |

## calibration

evals/graders/judges/<name>/calibration.json. Written only by `litmustest calibrate`; never hand-edited. Tracks the judge's measured agreement with human labels and whether it can be trusted.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `judge` | [name](#name) | yes |  |  |
| `prompt_hash` | [common.json#/$defs/sha256](#commonjson#/$defs/sha256) | yes |  | The prompt this calibration measured. Differs from judge.yaml when stale. |
| `model` | [model_id](#model_id) | yes |  |  |
| `splits` | object | yes |  | Labelled trace ids split 15/45/40 into train, dev and test. Hashes lock the test set. |
| `dev` | object | yes |  | Results on the dev split, re-run freely while editing the prompt. |
| `test` | null or object | yes |  | Results on the held-out test split. Run once per prompt version; null until then. |
| `status` | `untested` · `dev` · `trusted` · `stale` | yes |  | untested: no runs yet. dev: dev runs exist, test not run. trusted: test passed the threshold. stale: prompt or model changed since the test run. |
| `stale_reason` | `prompt_changed` · `model_changed` · `labels_changed` · `cutoff_changed` |  |  | Required when status is stale. |
| `disagreements` | array of object |  |  | Dev-split traces where judge and human disagree, for the editor. |

#### `splits`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `train` | [split](#split) | yes |  |  |
| `dev` | [split](#split) | yes |  |  |
| `test` | [split](#split) | yes |  |  |

#### `dev`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `tpr` | number |  | ≥ 0, ≤ 100 |  |
| `tnr` | number |  | ≥ 0, ≤ 100 |  |
| `matrix` | [confusion_matrix](#confusion_matrix) |  |  |  |
| `runs` | array of object | yes | max 20 items |  |
| `tpr_ci` | [ci_bounds](#ci_bounds) |  |  | 95% bootstrap interval over the labelled traces. |
| `tnr_ci` | [ci_bounds](#ci_bounds) |  |  | 95% bootstrap interval over the labelled traces. |
| `scores` | array of object |  |  | For a score judge: each dev trace's probability and its human label, so the dashboard can show the rates at any cutoff. |

##### `runs` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `ran_at` | [timestamp](#timestamp) | yes |  |  |
| `prompt_hash` | [common.json#/$defs/sha256](#commonjson#/$defs/sha256) | yes |  |  |
| `version` | integer |  | ≥ 1 |  |
| `tpr` | number | yes | ≥ 0, ≤ 100 |  |
| `tnr` | number | yes | ≥ 0, ≤ 100 |  |
| `matrix` | [confusion_matrix](#confusion_matrix) | yes |  |  |
| `tpr_ci` | [ci_bounds](#ci_bounds) |  |  | 95% bootstrap interval over the labelled traces. |
| `tnr_ci` | [ci_bounds](#ci_bounds) |  |  | 95% bootstrap interval over the labelled traces. |
| `cutoff` | number |  | > 0 | For a score judge: the cutoff this was measured at. |
| `band` | number |  | ≥ 0, ≤ 0.5 | For a score judge: the Unsure band this was measured with. |

##### `scores` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `trace_id` | [trace_id](#trace_id) | yes |  |  |
| `score` | number | yes | ≥ 0, ≤ 1 |  |
| `human` | [label_value](#label_value) | yes |  |  |

#### `disagreements` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `trace_id` | [trace_id](#trace_id) | yes |  |  |
| `human` | [label_value](#label_value) | yes |  |  |
| `judge` | [verdict](#verdict) | yes |  |  |
| `critique` | string |  |  |  |

### Definitions in calibration

#### split



| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `trace_ids` | array of [trace_id](#trace_id) | yes | unique |  |
| `hash` | [common.json#/$defs/sha256](#commonjson#/$defs/sha256) | yes |  | SHA-256 of the sorted, newline-joined trace ids. Locks the split. |


## label

One line of evals/labels/<batch>.jsonl. A human judgement on one trace for one failure mode (or overall). Files are append-only; a correction is a new line.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `trace_id` | [trace_id](#trace_id) | yes |  |  |
| `failure_mode` | [name](#name) or `"overall"` | yes |  | The failure mode labelled, or 'overall' for a whole-trace Pass/Fail from the review queue. |
| `label` | [label_value](#label_value) | yes |  |  |
| `note` | string |  | max length 4000 | Free text from the annotator. Error discovery groups these into failure modes. |
| `annotator` | string | yes | min length 1 |  |
| `at` | [timestamp](#timestamp) | yes |  |  |
| `rubric_version` | integer |  | ≥ 1 | The failure-mode definition version the annotator was reading. |
| `batch` | string |  |  | The review batch this came from. |
| `lane` | `random` · `priority` |  |  | The review-queue lane the trace was in, copied from its batch. Only random-lane labels go into a judge's test split. Absent on older labels, which count as random. |
| `resolution` | boolean |  |  | This label settles a disagreement between two reviewers on the same trace and failure mode. It is the trace's label from then on; the two earlier ones stay as they were. |

## suite

evals/suites/<name>.yaml. A named set of tasks with one job: regression stays near 100%, capability is the hill to climb, quality uses trusted judges only.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `name` | [name](#name) | yes |  | Must equal the file name without extension. |
| `kind` | [suite_kind](#suite_kind) | yes |  |  |
| `description` | string |  | max length 1000 |  |
| `tasks` | array of [name](#name) |  | unique | Explicit task ids. |
| `include` | array of string |  |  | Globs under evals/tasks/, e.g. refunds/**. |
| `gate` | [gate](#gate) |  |  | Overrides the gate in litmustest.yaml for this suite. |
| `path_checks` | boolean |  |  | Whether transcript checks count. Defaults to true for regression and quality, false for capability. |
| `graduated_from` | [name](#name) |  |  | For a regression suite seeded from a saturated capability suite. |
| `quarantine` | array of [name](#name) |  | unique | Tasks that still run and are reported, but are left out of this suite's pass rate and gate because they passed and failed with nothing changed (proposed by `litmustest ci calibrate`). Fix them and take them off the list. |

At least one of: `tasks`; `include`.

## run_summary

evals/runs/<run id>.json. What one run of one or more suites produced, small enough to commit. Raw transcripts live in the configured store and are referenced by id.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `run_id` | string | yes | pattern `^[a-z0-9][a-z0-9_-]*$` | Must equal the file name without extension. |
| `commit` | string | yes | pattern `^[a-f0-9]{7,40}$` | The product commit that was evaluated. |
| `branch` | string |  |  | The branch the run was for. On a GitHub pull request this is the pull request's branch (GITHUB_HEAD_REF), not the detached merge commit. |
| `trigger` | object |  |  | What started the run, written by `litmustest ci`. Absent on a run started with `litmustest run`. |
| `started_at` | [timestamp](#timestamp) | yes |  |  |
| `finished_at` | [timestamp](#timestamp) |  |  |  |
| `config_hash` | [common.json#/$defs/sha256](#commonjson#/$defs/sha256) | yes |  | SHA-256 of litmustest.yaml at run time. |
| `trials` | integer |  | ≥ 1 |  |
| `suites` | map of object | yes |  |  |
| `tasks` | map of object | yes |  |  |
| `infra_error_rate` | number | yes | ≥ 0, ≤ 100 | Percent of trials with an infra error. |
| `cost_usd` | number | yes | ≥ 0 |  |
| `judge_corrections` | array of object |  |  | Per judge, the TPR/TNR used to correct its checks' pass rates. |
| `suite_names` | array of [name](#name) |  |  | Suites this run covered, in order. |
| `agent_command` | string |  |  |  |
| `coverage` | object |  |  | Coverage when this run finished, from `litmustest coverage` (spec, surface, risk, traffic, code and frontend maps; only the ones that are set up). Items by depth: none, planned (only capability or unpassed tasks), checked (a passing task), guarded (a passing regression task). |
| `expected_flips` | array of object |  |  | Flips against an earlier run that a person marked as expected, from Run compare. An expected flip explains a change in the comparison's verdict; it never waives a gate. |
| `budget` | object |  |  | Present only when runs.budget_usd stopped the run early. Skipped trials are not in `tasks` and count toward no score. |

#### `trigger`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `kind` | `paths` · `request` · `nightly` · `push` | yes |  | paths: a pull request touched AI paths (or none are configured, so every pull request runs). request: someone asked for it. nightly: the scheduled run of every suite. push: a push to an always-on branch. |
| `paths` | array of string |  |  | For paths: the changed files that matched ci.triggers.ai_paths. Empty when no AI paths are configured. |
| `by` | string |  | min length 1 | For request: who asked. |
| `via` | `label` · `comment` · `button` · `cli` |  |  | For request: a pull-request label, a `/litmustest run` comment, the Actions button (workflow_dispatch), or the command line. |
| `pr` | integer |  | ≥ 1 | The pull request the run was for, when there is one. |
| `base` | string |  | pattern `^[a-z0-9][a-z0-9_-]*$` | The run it was compared with, when there was one. |

#### `suites` (each value)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `pass_rate` | number | yes | ≥ 0, ≤ 100 | Percent of trials with strict pass, corrected for judge error when enabled. |
| `ci` | [ci_bounds](#ci_bounds) | yes |  |  |
| `pass_at_1` | number | yes | ≥ 0, ≤ 100 |  |
| `pass_hat_k` | number | yes | ≥ 0, ≤ 100 | Percent of tasks that passed every trial. |
| `k` | integer |  | ≥ 1 |  |
| `n_tasks` | integer | yes | ≥ 0 |  |
| `excluded_judges` | array of [name](#name) |  |  | Judges left out because they were not trusted. |
| `unknown_rate` | number |  | ≥ 0, ≤ 100 | Percent of judge verdicts that were Unknown, routed to the review queue. |
| `n_trials` | integer |  | ≥ 0 |  |
| `infra_errors` | integer |  | ≥ 0 |  |
| `quarantined` | array of string |  |  | Tasks on the suite's quarantine list: they ran and are reported under tasks, but are not in this suite's rates or its gate. |

#### `tasks` (each value)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `suite` | [name](#name) | yes |  |  |
| `strict_pass` | number | yes | ≥ 0, ≤ 100 | Percent of trials where every check passed. |
| `weighted` | number | yes | ≥ 0, ≤ 100 | Mean weighted score across trials. |
| `flaky` | boolean |  |  | Set by the flaky-task detector. |
| `likely_broken` | boolean |  |  | Set when the task fails every trial across several runs. |
| `trials` | array of object | yes | min 1 items |  |

##### `trials` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `pass` | boolean | yes |  |  |
| `failed_checks` | array of [name](#name) | yes | unique |  |
| `unknown_checks` | array of [name](#name) |  | unique | Judge checks that answered Unknown. |
| `infra_error` | boolean | yes |  | Timeout, OOM or harness error. Excluded from the agent's score. |
| `infra_error_kind` | `timeout` · `oom` · `harness` · `network` · `other` |  |  |  |
| `tokens` | integer |  | ≥ 0 |  |
| `latency_ms` | integer |  | ≥ 0 |  |
| `cost_usd` | number |  | ≥ 0 |  |
| `transcript_ref` | string |  |  | Address of the raw transcript in the store it was written to: local:<run>/<task>/<n>, s3://bucket/prefix/<run>/<task>/<n>, gs://..., langfuse:<run>/<task>/<n> or braintrust:<project>/<run>/<task>/<n>. The last three segments are always run, task and trial. |
| `triage` | object |  |  | Why this trial failed, as triaged by a person. The runner writes a suggestion; the Transcript view confirms or overrides. |
| `excluded_checks` | array of [name](#name) |  | unique | Judge checks that did not count because the judge was not trusted. |
| `explanation` | object |  |  | Claude's plain-language reading of why this trial failed, written by `litmustest explain` or the Transcript view. Advice for the reader, never a verdict: it does not change pass, checks or gates. |
| `failed_at_step` | integer |  | ≥ 0 | The earliest step (an index into the trial's turns) where a check with `at` failed. Absent when no step check failed. |

###### `triage`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `verdict` | `agent` · `grader` · `task` · `infra` | yes |  |  |
| `by` | string | yes |  |  |
| `at` | [timestamp](#timestamp) | yes |  |  |
| `note` | string |  | max length 1000 |  |
| `suggested` | `agent` · `grader` · `task` · `infra` |  |  | What the runner suggested before a person confirmed or overrode it. |
| `diverged_at` | integer |  | ≥ 1 | For a task that replays recorded customer turns: the customer turn from which the script no longer fit what the agent said, marked by a person. The trial is still graded. |

###### `explanation`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `summary` | string | yes | min length 1, max length 1200 | Two or three sentences: what the test tried, what happened, what it means. |
| `cause` | string |  | max length 500 | The most likely reason, naming the step. |
| `fix` | string |  | max length 500 | The concrete change that would make it pass. |
| `confidence` | `high` · `medium` · `low` |  |  |  |
| `model` | [model_id](#model_id) | yes |  |  |
| `at` | [timestamp](#timestamp) | yes |  |  |

#### `judge_corrections` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `judge` | [name](#name) | yes |  |  |
| `tpr` | number | yes | ≥ 0, ≤ 100 |  |
| `tnr` | number | yes | ≥ 0, ≤ 100 |  |
| `prompt_hash` | [common.json#/$defs/sha256](#commonjson#/$defs/sha256) |  |  |  |

#### `coverage`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `spec` | object |  |  |  |
| `surface` | object |  |  |  |
| `risk` | object |  |  |  |
| `traffic` | object |  |  |  |
| `code` | object |  |  |  |
| `frontend` | object |  |  |  |

##### `spec`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `total` | integer | yes | ≥ 0 |  |
| `none` | integer | yes | ≥ 0 |  |
| `planned` | integer | yes | ≥ 0 |  |
| `checked` | integer | yes | ≥ 0 |  |
| `guarded` | integer | yes | ≥ 0 |  |
| `uncovered` | array of string |  | max 1000 items | Item ids with no task, for diffs between runs. |

##### `surface`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `total` | integer | yes | ≥ 0 |  |
| `none` | integer | yes | ≥ 0 |  |
| `planned` | integer | yes | ≥ 0 |  |
| `checked` | integer | yes | ≥ 0 |  |
| `guarded` | integer | yes | ≥ 0 |  |
| `uncovered` | array of string |  | max 1000 items | Item ids with no task, for diffs between runs. |

##### `risk`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `total` | integer | yes | ≥ 0 |  |
| `none` | integer | yes | ≥ 0 |  |
| `planned` | integer | yes | ≥ 0 |  |
| `checked` | integer | yes | ≥ 0 |  |
| `guarded` | integer | yes | ≥ 0 |  |
| `uncovered` | array of string |  | max 1000 items | Item ids with no task, for diffs between runs. |

##### `traffic`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `total` | integer | yes | ≥ 0 |  |
| `none` | integer | yes | ≥ 0 |  |
| `planned` | integer | yes | ≥ 0 |  |
| `checked` | integer | yes | ≥ 0 |  |
| `guarded` | integer | yes | ≥ 0 |  |
| `uncovered` | array of string |  | max 1000 items | Item ids with no task, for diffs between runs. |
| `weighted` | object |  |  | The headline for a map whose items differ in size: the covered share of the weight. |

###### `weighted`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `unit` | string | yes |  |  |
| `total` | number | yes | ≥ 0 |  |
| `covered` | number | yes | ≥ 0 |  |

##### `code`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `total` | integer | yes | ≥ 0 |  |
| `none` | integer | yes | ≥ 0 |  |
| `planned` | integer | yes | ≥ 0 |  |
| `checked` | integer | yes | ≥ 0 |  |
| `guarded` | integer | yes | ≥ 0 |  |
| `uncovered` | array of string |  | max 1000 items | Item ids with no task, for diffs between runs. |
| `weighted` | object |  |  | The headline for a map whose items differ in size: the covered share of the weight. |

###### `weighted`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `unit` | string | yes |  |  |
| `total` | number | yes | ≥ 0 |  |
| `covered` | number | yes | ≥ 0 |  |

##### `frontend`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `total` | integer | yes | ≥ 0 |  |
| `none` | integer | yes | ≥ 0 |  |
| `planned` | integer | yes | ≥ 0 |  |
| `checked` | integer | yes | ≥ 0 |  |
| `guarded` | integer | yes | ≥ 0 |  |
| `uncovered` | array of string |  | max 1000 items | Item ids with no task, for diffs between runs. |

#### `expected_flips` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `task` | [name](#name) | yes |  | The task that flipped. |
| `change` | `Broke` · `Fixed` · `Flaky` | yes |  | How the task's majority result changed. |
| `vs` | string | yes |  | The run id this run was compared against. |
| `by` | string | yes |  | Who marked it. |
| `at` | [timestamp](#timestamp) | yes |  |  |
| `note` | string |  | max length 1000 | Why the flip was expected. |

#### `budget`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `limit_usd` | number | yes | ≥ 0 | runs.budget_usd at run time. |
| `spent_usd` | number | yes | ≥ 0 | Recorded cost when the runner stopped starting trials. |
| `trials_skipped` | integer | yes | ≥ 1 | Trials that were planned and never started. |
| `tasks_skipped` | array of [name](#name) |  |  | Tasks with no trial at all in this run. |

## trace

evals/datasets/traces/<id>.json. The internal trace shape: one trace as a list of spans following the OpenTelemetry GenAI semantic conventions. The ordered turns view that the review queue, the transcript page and judges use is derived from the spans at read time and never stored.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [trace_id](#trace_id) | yes |  |  |
| `source` | string |  |  | Which adapter produced it (otel, jsonl, langfuse, ...). |
| `ingested_at` | [timestamp](#timestamp) |  |  |  |
| `metadata` | object |  |  | Anything the source attached that is not a span attribute (persona, environment, customer tier). |
| `spans` | array of object | yes | min 1 items |  |

#### `spans` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `span_id` | string | yes | min length 1 |  |
| `parent_span_id` | string |  |  |  |
| `name` | string | yes | min length 1 |  |
| `kind` | `internal` · `client` · `server` · `producer` · `consumer` |  | default `"internal"` |  |
| `start_time` | [timestamp](#timestamp) | yes |  |  |
| `end_time` | [timestamp](#timestamp) | yes |  |  |
| `status` | object |  |  |  |
| `attributes` | object |  |  | OTel GenAI attributes. Known keys are typed; other keys are allowed. |
| `events` | array of object |  |  |  |

##### `status`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `code` | `unset` · `ok` · `error` |  |  |  |
| `message` | string |  |  |  |

##### `attributes`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `gen_ai.operation.name` | `chat` · `text_completion` · `embeddings` · `execute_tool` · `create_agent` · `invoke_agent` · `generate_content` |  |  |  |
| `gen_ai.provider.name` | string |  |  |  |
| `gen_ai.request.model` | string |  |  |  |
| `gen_ai.response.model` | string |  |  |  |
| `gen_ai.usage.input_tokens` | integer |  | ≥ 0 |  |
| `gen_ai.usage.output_tokens` | integer |  | ≥ 0 |  |
| `gen_ai.tool.name` | string |  |  |  |
| `gen_ai.tool.call.id` | string |  |  |  |
| `gen_ai.conversation.id` | string |  |  |  |
| `gen_ai.agent.name` | string |  |  |  |
| `gen_ai.input.messages` | array of [message](#message) |  |  |  |
| `gen_ai.output.messages` | array of [message](#message) |  |  |  |
| `gen_ai.tool.call.arguments` | any |  |  |  |
| `gen_ai.tool.call.result` | any |  |  |  |

##### `events` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `name` | string | yes |  |  |
| `time` | [timestamp](#timestamp) | yes |  |  |
| `attributes` | object |  |  |  |

### Definitions in trace

#### message



| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `role` | `system` · `user` · `assistant` · `tool` | yes |  |  |
| `parts` | array of object | yes | min 1 items |  |
| `finish_reason` | string |  |  |  |

##### `parts` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `type` | `text` · `tool_call` · `tool_call_response` | yes |  |  |
| `content` | any |  |  |  |
| `id` | string |  |  |  |
| `name` | string |  |  |  |
| `arguments` | any |  |  |  |
| `response` | any |  |  |  |


## trace.jsonl_adapter

One line of a plain JSONL log that `litmustest ingest` converts to the internal trace shape. Input only; never stored under evals/. The adapter warns about every field it could not fill.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | [trace_id](#trace_id) | yes |  |  |
| `input` | any | yes |  | The user's first message or the task input. A string or an object. |
| `output` | any | yes |  | The agent's final response. A string or an object. |
| `messages` | array of object |  |  | Optional full conversation. Without it the trace has one user turn and one agent turn. |
| `tool_calls` | array of object |  |  | Optional tool calls in order. Placed after the assistant turn that made them when messages carry no ids. |
| `timestamp` | [timestamp](#timestamp) |  |  |  |
| `model` | string |  |  |  |
| `metadata` | object |  |  |  |

#### `messages` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `role` | `system` · `user` · `assistant` · `tool` | yes |  |  |
| `content` | any | yes |  |  |
| `name` | string |  |  |  |
| `tool_call_id` | string |  |  |  |

#### `tool_calls` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | string |  |  |  |
| `name` | string | yes | min length 1 |  |
| `arguments` | any |  |  |  |
| `result` | any |  |  |  |
| `turn` | integer |  | ≥ 0 |  |

## batch

evals/batches/<name>.yaml. A sampled set of traces for people to read in the review queue: one representative per cluster plus a random draw, with a coverage report. Written by `litmustest ingest`.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `name` | string | yes | pattern `^[a-z0-9][a-z0-9_-]*$` | Must equal the file name without extension. Defaults to the ingest date. |
| `created` | [timestamp](#timestamp) | yes |  |  |
| `source` | string | yes | min length 1 | The file or source the traces came from. |
| `sampler` | object | yes |  |  |
| `items` | array of object | yes | min 1 items |  |
| `coverage` | object | yes |  | How well the batch covers the ingested traces. |
| `blind` | boolean |  |  | A second-read batch: the review queue hides every label not made by its reviewer, so the second read is independent of the first. |
| `reviewer` | string |  | min length 1 | For a blind batch: the one person it is for. |

#### `sampler`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `size` | integer | yes | ≥ 1 |  |
| `clusters` | integer | yes | ≥ 1 |  |
| `seed` | integer | yes |  | Seed for the random draw, so the batch is reproducible. |
| `method` | `tfidf_kmeans` |  | default `"tfidf_kmeans"` |  |

#### `items` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `trace_id` | [trace_id](#trace_id) | yes |  |  |
| `cluster` | integer | yes | ≥ 0 |  |
| `reason` | `representative` · `random` · `flagged` | yes |  | Why this trace is in the batch: closest to its cluster centre, drawn at random, or flagged (a judge or a check failed it or was unsure; it is in the priority lane). |
| `lane` | `random` · `priority` |  | default `"random"` | Which lane of the review queue this trace is in. random: drawn as the sampler always has; only these labels go into a judge's test set, so its trust numbers describe real traffic. priority: picked because a judge or a check failed it, a judge was unsure, or production flagged it; read first. |
| `why` | string |  | max length 200 | For a priority trace: why it is here, in a few words ("production: tone_mismatch failed", "judge unsure: missed_refund"). |

#### `coverage`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `total_traces` | integer | yes | ≥ 0 |  |
| `sampled` | integer | yes | ≥ 0 |  |
| `clusters` | array of object | yes |  |  |

##### `clusters` (each item)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `id` | integer | yes | ≥ 0 |  |
| `size` | integer | yes | ≥ 0 |  |
| `sampled` | integer | yes | ≥ 0 |  |
| `terms` | array of string | yes |  | The top terms that distinguish the cluster, for the coverage panel. |
| `representative` | [trace_id](#trace_id) |  |  |  |

## ci_calibration

evals/ci/calibration.json. How much each gated suite moves by chance, measured by running it several times on one unchanged commit. Written by `litmustest ci calibrate` only; the server marks it stale when the agent's model or command changes or a suite's task count moves by more than 20%, and it reads as stale after 60 days. A stale noise floor never turns a gate off.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `measured_at` | [timestamp](#timestamp) | yes |  |  |
| `commit` | string | yes | pattern `^[a-f0-9]{7,40}$` |  |
| `agent_command` | string |  |  | agent.command when it was measured. |
| `agent_model` | string or null |  |  | agent.model when it was measured, if the config names one. |
| `repeats` | integer | yes | ≥ 2 |  |
| `status` | `measured` · `stale` | yes |  |  |
| `stale_reason` | `model_changed` · `command_changed` · `tasks_changed` · `too_old` |  |  |  |
| `suites` | map of object | yes |  |  |
| `estimate` | object |  |  | What one pull-request run of the gated suites costs and takes, from the repeats. |

#### `suites` (each value)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `pass_rates` | array of number | yes | min 2 items | The suite's pass rate in each repeat, in order. |
| `spread_pts` | number | yes | ≥ 0 | Highest minus lowest pass rate across the repeats, in points. |
| `noise_pts` | number |  | ≥ 0 | The largest paired change between two repeats, in points. Nothing changed between them, so all of it is chance. |
| `detectable_drop_pts` | number | yes | ≥ 0 | The smallest drop a comparison can call real at this task count and these trials: half the width of the 95% interval on the paired change between two unchanged repeats, the widest pair, rounded up to a whole point. A max_drop_pts gate below it fails only on chance or never. |
| `n_tasks` | integer | yes | ≥ 1 |  |
| `trials` | integer | yes | ≥ 1 | Trials per task in each repeat. |
| `flaky` | array of string |  |  | Tasks that passed some trials and failed others across the repeats with nothing changed. |
| `cost_usd` | number |  | ≥ 0 | Mean recorded cost of one run of this suite. |
| `duration_s` | number |  | ≥ 0 | Mean wall time of one run of this suite. |
| `trials_for_gate` | integer |  | ≥ 1 | When the gate's max_drop_pts is under detectable_drop_pts: the trials per task estimated to bring the detectable drop down to it (the interval narrows with the square root of the trials). |

#### `estimate`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `cost_usd` | number | yes | ≥ 0 |  |
| `duration_s` | number | yes | ≥ 0 |  |

## ci_skip

One line of evals/ci/skips.jsonl, written by `litmustest ci` when a pull request touches no AI path and the evals do not run. Append-only. In GitHub Actions it travels in the litmustest-history artifact with the run summaries; the filter-miss report reads it.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `pr` | integer |  | ≥ 1 | The pull request that was skipped, when the job knew it. |
| `commit` | string | yes | pattern `^[a-f0-9]{7,40}$` | The pull request's head commit. |
| `files` | array of string | yes |  | Every file the pull request changed, relative to the repository root. None matched ci.triggers.ai_paths. |
| `at` | [timestamp](#timestamp) | yes |  |  |
| `branch` | string |  |  | The pull request's branch. |
| `base` | string |  |  | The branch it would merge into. |

## ci_review

One line of evals/ci/reviews.jsonl: a person's decision on a filter-miss candidate, a pull request that was skipped and merged between two nightly runs whose suites dropped. Append-only; a later line for the same pull request replaces the decision. Written by `litmustest ci review` and the Cover page, never by an agent.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `pr` | integer | yes | ≥ 1 |  |
| `verdict` | `miss` · `not_miss` | yes |  | miss: the pull request changed the AI's behaviour, so the filter should have run the evals. not_miss: it did not; the drop came from elsewhere. |
| `path` | string |  | min length 1 | For miss: the file added to ci.triggers.ai_paths so the next change like it runs. |
| `note` | string |  | max length 2000 |  |
| `by` | string | yes | min length 1 | The person who decided. |
| `at` | [timestamp](#timestamp) | yes |  |  |
| `runs` | array of string |  | min 2 items, max 2 items | The two nightly runs whose drop made the pull request a candidate. |

## monitor_day

evals/monitor/<date>.json. One day of production monitoring: how many traces were sampled from sources.traces and how each trusted judge and each check under monitor.code scored them. Written by `litmustest monitor` only; each trace's own verdict is kept in the local transcript store, not in git.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `date` | string | yes | pattern `^\d{4}-\d\d-\d\d$` | Must equal the file name. |
| `at` | [timestamp](#timestamp) | yes |  |  |
| `source` | string | yes | min length 1 |  |
| `considered` | integer | yes | ≥ 0 | New traces in the source that day (not scored on an earlier day). |
| `sampled` | integer | yes | ≥ 0 |  |
| `judge_calls` | integer | yes | ≥ 0 |  |
| `checks` | map of object | yes |  |  |
| `left_out` | map of string |  |  | Judges that did not run, and why (not trusted). |

#### `checks` (each value)

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `kind` | `judge` · `code` | yes |  |  |
| `failure_mode` | [name](#name) |  |  |  |
| `n` | integer | yes | ≥ 0 | Traces with a Pass or Fail verdict. |
| `fails` | integer | yes | ≥ 0 |  |
| `unknown` | integer | yes | ≥ 0 | Traces a judge answered Unknown on, or a code check could not run on. Not in n. |
| `fail_rate` | number | yes | ≥ 0, ≤ 100 | Percent of n that failed; for a judge, corrected for its own errors with the true positive and negative rates of its test set. |
| `ci` | object | yes |  |  |
| `corrected` | boolean | yes |  | Whether fail_rate is corrected for judge error. |

##### `ci`

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `low` | number | yes |  |  |
| `high` | number | yes |  |  |

## common

Shared definitions used by every litmustest schema. Not a file type of its own.


### Definitions in common

#### name

A snake_case identifier: lowercase letters, digits and underscores, starting with a letter. These are what the dashboard shows in mono.

Type: string. pattern `^[a-z][a-z0-9_]*$`, max length 64.

#### trace_id

The id of a trace under datasets/traces/. Labels and few-shot examples reference traces by id, never by position.

Type: string. min length 1, max length 128.

#### timestamp

RFC 3339 timestamp with offset, e.g. 2026-10-27T09:12:00Z.

Type: string. date-time.

#### date

Calendar date, YYYY-MM-DD.

Type: string. date.

#### relative_path

A path relative to the evals/ directory. Never absolute, never climbing out with ../.

Type: string. pattern `^(?!/)(?!.*\.\./).*$`, min length 1.

#### model_id

A model id pinned to one version, e.g. claude-opus-5-5 or claude-sonnet-4-5-20250929. Floating aliases (anything ending in latest, preview or beta) are rejected. Calibration records the exact id it measured; a change marks the judge stale.

Type: string. pattern `^(?!.*(latest|preview|beta)$)[a-z0-9][a-z0-9._/:@-]*[a-z0-9]$`.

#### sha256

Lowercase hex SHA-256.

Type: string. pattern `^[a-f0-9]{64}$`.

#### severity

How much a failure mode matters when it happens.

Type: `high` · `med` · `low`.

#### verdict

A judge's binary verdict, with Unknown for cases the judge cannot decide. Unknown is counted separately and routed to a person.

Type: `Pass` · `Fail` · `Unknown`.

#### label_value

A human label. Skip means the annotator could not judge this trace for this failure mode.

Type: `Pass` · `Fail` · `Skip`.

#### suite_kind

regression: must stay near 100%. capability: the hill to climb. quality: trusted judges only.

Type: `regression` · `capability` · `quality`.

#### gate

What CI enforces for a suite.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `min_pass_rate` | number |  | ≥ 0, ≤ 100 | Fail the gate when the suite pass rate (percent) is below this. |
| `max_drop_pts` | number |  | ≥ 0, ≤ 100 | Fail the gate when the paired delta against the base run drops more than this many points and the drop is significant. |
| `report_only` | boolean |  | default `false` | Post the comparison but never fail the build. Default for capability suites. |
| `trusted_judges_only` | boolean |  | default `true` | Exclude any judge check whose calibration status is not trusted. |

#### ci_bounds

A 95% confidence interval on a percentage.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `low` | number | yes | ≥ 0, ≤ 100 |  |
| `high` | number | yes | ≥ 0, ≤ 100 |  |
| `method` | `bootstrap` · `wilson` · `normal` |  | default `"bootstrap"` |  |

#### confusion_matrix

Judge verdicts against human labels on one split. Unknown verdicts are counted apart.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `tp` | integer | yes | ≥ 0 | Judge Fail, human Fail (the failure mode was present and caught). |
| `tn` | integer | yes | ≥ 0 | Judge Pass, human Pass. |
| `fp` | integer | yes | ≥ 0 | Judge Fail, human Pass. |
| `fn` | integer | yes | ≥ 0 | Judge Pass, human Fail (a miss). |
| `unknown` | integer |  | ≥ 0, default `0` | Judge answered Unknown; excluded from TPR and TNR. |

#### step_selector

Where a check applies inside a trial. Give one of tool, turn or each; nth narrows it to one match (counted from 1, -1 is the last). The check runs once on every step it matches and passes only if each one passes; a step that never happened fails the check unless it is optional.

| Field | Type | Required | Constraints | Description |
| --- | --- | --- | --- | --- |
| `tool` | string |  | min length 1 | Calls of this tool. |
| `turn` | `agent` · `user` |  |  | The agent's replies, or the customer's turns. |
| `each` | `tool_call` · `agent_turn` |  |  | Every tool call, or every agent reply. |
| `nth` | integer |  |  | Only this match: 1 is the first, -1 the last. |


## Cross-file rules

`litmustest validate` enforces these after the per-file schema checks. Errors fail the run; warnings do not.

| Rule | Level | What it checks |
| --- | --- | --- |
| `name_matches_file` | error | A failure mode, task, suite, judge, calibration, trace or run summary carries the id its file or directory name says. |
| `failure_mode_exists` | error | Every failure mode referenced by a check, a judge or a label exists under `failure_modes/`. |
| `failure_mode_not_retired` | error | No check references a retired failure mode. |
| `suite_exists` | error | A task's `suite` has a file under `suites/`. |
| `task_exists`, `task_suite_matches` | error | A suite's `tasks` list names real tasks that declare that suite. |
| `reference_exists`, `reference_task_matches` | error | A task's `reference_solution` exists and names the task. |
| `judge_exists`, `judge_failure_mode_matches` | error | A judge check's judge exists and detects the check's failure mode. |
| `judge_calibrated` | error | A judge used by a check has a `calibration.json`. |
| `judge_trusted` | warning | A judge whose status is not `trusted` will not count in gates. |
| `prompt_exists`, `prompt_hash` | error / warning | `prompt.md` exists; its SHA-256 matches `prompt_hash`, otherwise the judge is stale. |
| `stale_on_change` | error | A calibration marked `trusted` measured the prompt and model the judge uses now. |
| `trusted_requires_test`, `trust_threshold` | error | `trusted` needs a test run with TPR and TNR at or above `judges.trust_threshold`. |
| `splits_disjoint` | error | Train, dev and test share no trace ids. |
| `no_leakage`, `few_shot_from_train` | error / warning | No few-shot example comes from dev or test; each should come from train. |
| `code_fn_exists` | error | A code check's `fn` file exists. |
| `check_ids_unique` | error | Check ids are unique within a task. |
| `gate_suite_exists` | warning | Every gate in `litmustest.yaml` names a suite file. |
| `trace_exists` | warning / error | A label's trace is present under `datasets/traces/` (only checked when that directory has files); a batch item's trace must be. |
| `batch_items_unique` | error | A review batch lists each trace once. |
| `reference_passes` | error (`--deep`) | Each task's code, outcome and transcript checks pass against its reference solution. Judge checks are noted and skipped; they run under `litmustest run`. |

## Code check contract

A code check is a Python file under `graders/code/` exposing `check(trial: dict, args: dict) -> bool`. `trial` carries `input`, `output`, `state`, `tool_calls` and `transcript` in the shape of a reference solution; `args` is the check's `args` from the task. The validator runs it with `python3 -I` against the reference solution under `--deep`.

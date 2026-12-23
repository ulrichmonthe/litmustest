// litmustest ci: decide whether this pull request runs the evals, run the gated suites, compare with the base run,
// post one comment on the PR (edited in place on later pushes), and fail on a crossed gate. docs/stories/pr-evals.md.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { localRoot, openStore, parseRef, storageConfig, type OpenStore } from "./storage/index.ts";
import { run, type RunOptions } from "./run.ts";
import { meaningBlock } from "./glossary_cli.ts";
import { compareRuns, comparisonMarkdown, evaluateGates, type Comparison } from "./compare.ts";
import { loadFiles, type Files } from "./server/overview.ts";
import { explain } from "./explain/index.ts";
import { factsFor, type Ctx } from "./glossary_facts.ts";
import { loadGlossary } from "./glossary.ts";
import { decisionTerm, triggerTerm, verdictFor, type AbsoluteGate, type Decision } from "./ci_report.ts";
import { appendSkip, COMMENT_MARKER, HISTORY_ARTIFACT, pullHistory, repoName, upsertComment, WORKFLOW_FILE } from "./ci_history.ts";
import { canRequest, changedFiles, diffBase, ghCli, LABEL_FULL, LABEL_RUN, matchPaths, planFromEvent, readEvent, triggersOf, type Env, type Gh, type Plan, type Via } from "./ci_trigger.ts";
import { gatedSuites } from "./ci_calibrate.ts";

type Obj = Record<string, unknown>;
export interface CiOptions extends Omit<RunOptions, "suites" | "trigger"> {
  base?: string; baseBranch?: string; comment?: boolean; prNumber?: string; repo?: string; suites?: string[]; onlyCompare?: [string, string];
  /** Run whatever the AI-path filter says: a run by request. */ force?: boolean; by?: string; via?: Via; allSuites?: boolean;
  /** The scheduled run of every suite on the default branch. */ nightly?: boolean;
  /** The changed files, instead of asking git (tests). */ changedFiles?: string[];
  /** Download the litmustest-history artifact first. On by default inside GitHub Actions. */ pullHistory?: boolean;
  gh?: Gh; env?: Env;
}
export interface CiResult { run_id?: string; base?: string; comparison?: Comparison; passed: boolean; markdown: string; posted?: boolean; updated?: boolean; reason?: string; skipped?: boolean; decision?: Decision; trigger?: Obj; matched?: string[]; history?: string }

/** The run to compare against: --base, else the latest run on the base branch, else the latest run at all. */
export function pickBase(evalsDir: string, opts: { base?: string; baseBranch?: string; exclude?: string; nightly?: boolean }): string | undefined {
  if (opts.base) return opts.base;
  const runs = loadFiles(evalsDir).runs.filter((r) => r.run_id !== opts.exclude);
  if (opts.nightly) { const n = runs.filter((r) => (r.trigger as Obj | undefined)?.kind === "nightly").slice(-1)[0]; if (n) return String(n.run_id); }
  const onBase = opts.baseBranch ? runs.filter((r) => r.branch === opts.baseBranch) : [];
  const pick = (onBase.length ? onBase : runs).slice(-1)[0];
  return pick ? String(pick.run_id) : undefined;
}

const repoRootOf = (evalsDir: string): string => { const d = dirname(resolve(evalsDir)); try { return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return d; } };
const headSha = (root: string): string => { try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return "0000000"; } };
const gitUser = (root: string): string | undefined => { try { return execFileSync("git", ["config", "user.name"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined; } catch { return undefined; } };
function prFromEnv(env: Env): number | undefined {
  const m = /refs\/pull\/(\d+)\//.exec(env.GITHUB_REF ?? ""); if (m) return Number(m[1]);
  return env.PR_NUMBER && /^\d+$/.test(env.PR_NUMBER) ? Number(env.PR_NUMBER) : undefined;
}

/** The two lines a reader sees first, from the glossary: the decision and what triggered the run. Ship prints the same. */
export function prHeader(evalsDir: string, ctx: Ctx, f: Files = loadFiles(evalsDir)): { decision: Decision; title: string; line1: string; line2?: string } | null {
  const facts = factsFor(evalsDir, "pr", ctx, f); if (!facts) return null;
  const entries = loadGlossary(evalsDir); const decision = facts.decision as Decision;
  const d = explain(decisionTerm(decision), { evalsDir, source: "pr", ctx, entries, files: f }); if (!d?.here) return null;
  const tt = triggerTerm(facts.trigger); const t = tt ? explain(tt, { evalsDir, source: "pr", ctx, entries, files: f }) : null;
  return { decision, title: d.term, line1: d.here, ...(t?.here ? { line2: t.here } : {}) };
}
/** One sentence per gated suite on its noise floor (docs/stories/pr-evals.md P3-S3), from the glossary. */
export function noiseLines(evalsDir: string, suites: string[], f: Files = loadFiles(evalsDir)): { suite: string; text: string; state: string }[] {
  const entries = loadGlossary(evalsDir); const out: { suite: string; text: string; state: string }[] = [];
  for (const suite of suites) { const x = explain("noise_floor", { evalsDir, source: "noise", ctx: { suite }, entries, files: f }); const facts = factsFor(evalsDir, "noise", { suite }, f); if (x?.here) out.push({ suite, text: x.here, state: String(facts?.state) }); }
  return out;
}

function firstRunMarkdown(runId: string, rows: AbsoluteGate[]): string {
  const lines = [`### litmustest: ${runId}`, "", "Nothing to compare against yet: only the gates a single run can check were checked.", "", "| Suite | Pass rate (95% CI) | Gate |", "| --- | ---: | --- |"];
  for (const s of rows) {
    const ci = s.ci ? ` (${Math.round(s.ci.low)}…${Math.round(s.ci.high)})` : "";
    const gate = !s.gate ? "none" : s.gate.report_only ? "report only" : !s.passed ? `❌ ${s.reasons.join("; ")}` : `✅${s.drop_unchecked ? " · drop: nothing to compare yet" : ""}`;
    lines.push(`| ${s.name} | ${s.rate}%${ci} | ${gate} |`);
  }
  return lines.join("\n");
}

function header(evalsDir: string, ctx: Ctx, f: Files): string {
  const h = prHeader(evalsDir, ctx, f); if (!h) return "";
  return `**${h.title}**: ${h.line1}${h.line2 ? `\n\n${h.line2}` : ""}`;
}

export async function ci(o: CiOptions): Promise<CiResult> {
  const env = o.env ?? process.env; const evalsDir = resolve(o.evalsDir); const root = repoRootOf(evalsDir);
  const gh = o.gh ?? ghCli(root);
  let f = loadFiles(evalsDir); const triggers = triggersOf(f.config);
  if (o.onlyCompare) return compareOnly(evalsDir, o, f);

  // 1. What this job is for: flags first, else the GitHub event.
  const event = readEvent(env);
  const plan: Plan = o.force ? { mode: "request", by: o.by ?? env.GITHUB_ACTOR ?? gitUser(root) ?? "someone", via: o.via ?? "cli", pr: o.prNumber ? Number(o.prNumber) : undefined, all_suites: o.allSuites }
    : o.nightly ? { mode: "nightly", all_suites: true }
    : planFromEvent(event, env, triggers.always_on);
  const pr = plan.pr ?? (o.prNumber ? Number(o.prNumber) : undefined) ?? prFromEnv(env);

  // 2. What CI remembers between jobs: runs from main and the nightly, and the skips.
  let history: string | undefined;
  if (o.pullHistory ?? Boolean(env.GITHUB_ACTIONS)) { const h = pullHistory(evalsDir, { gh, env }); history = h.from ? `history from workflow run ${h.from}: ${h.runs.length} run summaries, ${h.skips} skips` : h.reason; f = loadFiles(evalsDir); }

  // 3. Which suites.
  const all = f.suites.map((s) => String(s.name)); const gated = gatedSuites(f);
  let suites: string[];
  if (plan.all_suites) suites = all;
  else if (plan.suites?.length || o.suites?.length) suites = [...new Set([...(plan.suites ?? []), ...(o.suites ?? [])])];
  else suites = plan.mode === "paths" && triggers.suites?.length ? triggers.suites : gated;
  for (const s of suites) if (!all.includes(s)) throw new Error(`no suite '${s}' under suites/`);
  if (!suites.length) return { passed: true, markdown: "", reason: "no gated suites in litmustest.yaml", history };

  // 4. The filter: an automatic pull-request run needs a changed file on an AI path.
  let matched: string[] = [];
  if (plan.mode === "paths" && triggers.ai_paths.length) {
    const base = o.baseBranch ?? env.GITHUB_BASE_REF ?? triggers.always_on[0] ?? "main";
    const files = o.changedFiles ?? changedFiles(root, diffBase(root, base, event));
    matched = matchPaths(files, triggers.ai_paths);
    if (!matched.length) {
      const commit = plan.head_sha ?? headSha(root);
      appendSkip(evalsDir, { ...(pr ? { pr } : {}), commit: /^[a-f0-9]{7,40}$/.test(commit) ? commit : "0000000", files, at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), ...(env.GITHUB_HEAD_REF ? { branch: env.GITHUB_HEAD_REF } : {}), base });
      const markdown = `${COMMENT_MARKER}\n${header(evalsDir, { skip: commit }, loadFiles(evalsDir))}\n\n<sub>${files.length} changed file${files.length === 1 ? "" : "s"}, none on the ${triggers.ai_paths.length} AI paths in litmustest.yaml. Add the label ${LABEL_RUN}, comment \`/litmustest run\`, or use the Actions button to run anyway. litmustest</sub>`;
      const post = o.comment && pr ? postComment(gh, o.repo, env, pr, markdown) : undefined;
      return { passed: true, skipped: true, decision: "skipped", markdown, reason: "skipped: no AI paths touched", matched: [], history, ...(post ?? {}) };
    }
  }

  // 5. The base, before the run, so the summary can name it.
  const branch = plan.branch ?? env.GITHUB_REF_NAME;
  const baseBranch = o.baseBranch ?? env.GITHUB_BASE_REF ?? (plan.mode === "push" || plan.mode === "nightly" ? branch : triggers.always_on[0]);
  const base = pickBase(evalsDir, { base: o.base, baseBranch, nightly: plan.mode === "nightly" });
  const trigger: Obj = plan.mode === "request" ? { kind: "request", by: plan.by, via: plan.via } : plan.mode === "paths" ? { kind: "paths", paths: matched } : { kind: plan.mode };
  if (pr) trigger.pr = pr; if (base) trigger.base = base;

  // 6. Run, judge, write.
  const r = await run({ ...o, evalsDir, suites, trigger, env });
  f = loadFiles(evalsDir);
  const v = verdictFor(evalsDir, f, r.run_id, base, suites);
  const head = header(evalsDir, { run: r.run_id, ...(base ? { base } : {}) }, f);
  const noise = noiseLines(evalsDir, v.comparison ? v.comparison.suites.filter((s) => s.noise).map((s) => s.name) : gated.filter((s) => suites.includes(s)), f);
  let body: string;
  if (v.comparison) {
    const meaning = meaningBlock(evalsDir, v.comparison); const links = transcriptLinks(evalsDir, v.comparison, env);
    body = comparisonMarkdown(v.comparison, { title: "litmustest" }) + (links ? `\n${links}` : "") + (meaning ? `\n${meaning}` : "");
  } else body = firstRunMarkdown(r.run_id, v.absolute!);
  const noiseMd = noise.length ? `\n\n**Noise floor**\n\n${noise.map((n) => `- **${n.suite}**: ${n.text}`).join("\n")}` : "";
  const fromArtifact = Boolean(base && history?.startsWith("history from") && !isCommitted(root, evalsDir, base));
  const source = base ? `\n\n<sub>Compared with ${base}${fromArtifact ? `, kept in the ${HISTORY_ARTIFACT} artifact` : ""}.</sub>` : "";
  const markdown = `${COMMENT_MARKER}\n${head}\n\n${body}${noiseMd}${source}`;
  const post = o.comment && pr ? postComment(gh, o.repo, env, pr, markdown) : undefined;
  return { run_id: r.run_id, base, comparison: v.comparison, passed: v.decision === "safe", decision: v.decision, markdown, trigger, matched, history, ...(post ?? {}) };
}

function isCommitted(root: string, evalsDir: string, runId: string): boolean {
  try { execFileSync("git", ["ls-files", "--error-unmatch", join(evalsDir, "runs", `${runId}.json`)], { cwd: root, stdio: "ignore" }); return true; } catch { return false; }
}
function postComment(gh: Gh, repo: string | undefined, env: Env, pr: number, markdown: string): { posted: boolean; updated?: boolean; reason?: string } {
  const name = repoName(gh, repo, env); if (!name) return { posted: false, reason: "could not post: no repository (pass --repo owner/name)" };
  return upsertComment(gh, name, pr, markdown);
}

function compareOnly(evalsDir: string, o: CiOptions, f: Files): CiResult {
  const [base, runId] = o.onlyCompare!;
  const c = compareRuns(evalsDir, base, runId); const g = evaluateGates(c);
  const meaning = meaningBlock(evalsDir, c); const links = transcriptLinks(evalsDir, c, o.env ?? process.env);
  const head = header(evalsDir, { run: runId, base }, f);
  const markdown = `${COMMENT_MARKER}\n${head}\n\n` + comparisonMarkdown(c, { title: "litmustest" }) + (links ? `\n${links}` : "") + (meaning ? `\n${meaning}` : "");
  let posted = false; let reason: string | undefined;
  if (o.comment) { const env = o.env ?? process.env; const pr = o.prNumber ? Number(o.prNumber) : prFromEnv(env); if (pr) { const r = postComment(o.gh ?? ghCli(), o.repo, env, pr, markdown); posted = r.posted; reason = r.reason; } }
  return { run_id: runId, base, comparison: c, passed: g.passed, decision: g.passed ? "safe" : "hold", markdown, posted, reason };
}

/** Post markdown as a new comment on a pull request with the gh CLI (compare --comment, the Ship button). Never throws. */
export function postPrComment(markdown: string, o: { pr: string; repo?: string; cwd?: string }): { posted: boolean; reason?: string } {
  try { execFileSync("gh", ["pr", "comment", o.pr, ...(o.repo ? ["--repo", o.repo] : []), "--body", markdown], { stdio: ["ignore", "pipe", "pipe"], ...(o.cwd ? { cwd: o.cwd } : {}) }); return { posted: true }; }
  catch (e) { return { posted: false, reason: `could not post: ${(e as Error).message.split("\n")[0]}` }; }
}
/** The number of the pull request open for the current branch, if gh knows one. */
export function currentPr(cwd: string): string | undefined {
  try { const n = execFileSync("gh", ["pr", "view", "--json", "number", "-q", ".number"], { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim(); return /^\d+$/.test(n) ? n : undefined; } catch { return undefined; }
}

/**
 * `ci authorize`: may the person who commented `/litmustest run` start the evals? Write access is required, checked
 * through the API before any of the pull request's code is checked out. Others get a reply. Writes allowed=true|false
 * (and the suites asked for) to $GITHUB_OUTPUT for the workflow's next steps.
 */
export function authorize(o: { by: string; pr: number; repo?: string; gh?: Gh; env?: Env }): { allowed: boolean; replied?: boolean; reason?: string } {
  const env = o.env ?? process.env; const gh = o.gh ?? ghCli();
  const repo = repoName(gh, o.repo, env); if (!repo) return { allowed: false, reason: "no repository (pass --repo owner/name)" };
  const allowed = canRequest(gh, repo, o.by);
  let replied = false;
  if (!allowed) { try { gh(["api", "-X", "POST", `repos/${repo}/issues/${o.pr}/comments`, "--input", "-"], JSON.stringify({ body: `${o.by} cannot start the evals from a comment: \`/litmustest run\` needs write access to this repository. Someone with write access can comment it, or add the ${LABEL_RUN} label.` })); replied = true; } catch { /* the reply is a courtesy; the refusal stands */ } }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `allowed=${allowed}\n`);
  return { allowed, replied };
}

/** The name of the build artifact the scaffolded workflow uploads when transcripts are stored locally. */
export const TRANSCRIPTS_ARTIFACT = "litmustest-transcripts";

/**
 * Where a reader of the PR comment can open the transcripts of the tasks that broke or turned flaky.
 * A remote store: a link to the object or trace. The local store inside GitHub Actions: the build artifact the scaffolded
 * workflow uploads. The local store anywhere else: nothing, because the files are only on the machine that ran them.
 */
export function transcriptLinks(evalsDir: string, c: Comparison, env: Record<string, string | undefined> = process.env): string {
  const flips = c.flips.filter((f) => f.change !== "Fixed" && f.transcript_ref); if (!flips.length) return "";
  let store: OpenStore | undefined; try { store = openStore(evalsDir, { env }); } catch { /* an unreadable storage config: fall back to the refs */ }
  const artifacts = env.GITHUB_ACTIONS && env.GITHUB_RUN_ID && env.GITHUB_REPOSITORY ? `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}#artifacts` : undefined;
  const lines: string[] = [];
  for (const f of flips) {
    const ref = String(f.transcript_ref); const p = parseRef(ref); if (!p) continue;
    if (p.scheme === "local") { if (artifacts) lines.push(`- \`${f.task}\` (${f.change.toLowerCase()}): \`${p.run}/${p.task}/${p.n}/\` in the [${TRANSCRIPTS_ARTIFACT} artifact](${artifacts})`); continue; }
    let url: string | undefined; try { url = store && store.backend !== "local" ? store.url(p.run, p.task, p.n) : undefined; } catch { /* no credentials here: the ref still says where it is */ }
    lines.push(`- \`${f.task}\` (${f.change.toLowerCase()}): ${url ? `[transcript](${url})` : `\`${ref}\``}`);
  }
  return lines.length ? `**Transcripts**\n\n${lines.join("\n")}\n` : "";
}

const SECRETS: Record<string, string[]> = { s3: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"], gcs: ["GCS_ACCESS_KEY_ID", "GCS_SECRET_ACCESS_KEY"], langfuse: ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "LANGFUSE_HOST"], braintrust: ["BRAINTRUST_API_KEY", "BRAINTRUST_PROJECT_ID"] };
const VERSION: string = (() => { for (const p of [join(dirname(new URL(import.meta.url).pathname), "..", "package.json")]) { try { return String((JSON.parse(readFileSync(p, "utf8")) as Obj).version); } catch { /* fall through */ } } return "latest"; })();

export interface WorkflowOptions { backend?: string; transcriptsPath?: string; evalsRel?: string; nightly?: string | false; history?: "artifact" | "commit"; defaultBranch?: string }
/**
 * The GitHub Action for `litmustest ci`. One job, started five ways: a pull request (automatic, filtered by the AI
 * paths; or forced by the evals:run / evals:full label), a `/litmustest run` comment from someone with write access,
 * the Actions button, a push to the default branch, and the nightly schedule. The CLI reads the event and decides;
 * the workflow only checks out the right code and keeps the history artifact. Transcripts written on the runner vanish
 * with it, so with the local backend they are uploaded as their own artifact; with a remote backend the store's
 * credentials are passed and the comment links to the store.
 */
export function workflow(o: WorkflowOptions = {}): string {
  const backend = o.backend ?? "local"; const secrets = SECRETS[backend] ?? [];
  const evals = o.evalsRel && o.evalsRel !== "evals" ? o.evalsRel : "evals"; const dirFlag = evals === "evals" ? "" : ` --dir ${evals}`;
  const main = o.defaultBranch ?? "main"; const nightly = o.nightly === undefined ? "0 3 * * *" : o.nightly; const commit = o.history === "commit";
  const lines = [
    "name: litmustest",
    "on:",
    "  pull_request:",
    "    types: [opened, synchronize, reopened, labeled]",
    "  push:",
    `    branches: [${main}]`,
    ...(nightly ? ["  schedule:", `    - cron: "${nightly}"   # the nightly run of every suite (ci.nightly in litmustest.yaml)`] : []),
    "  issue_comment:",
    "    types: [created]",
    "  workflow_dispatch:",
    "    inputs:",
    "      pr:",
    "        description: Pull request number to run the evals on",
    "        required: true",
    "      suites:",
    "        description: Suites to run, space-separated; empty runs the gated suites, all runs every suite",
    "        required: false",
    "        default: \"\"",
    "permissions:",
    `  contents: ${commit ? "write" : "read"}`,
    "  pull-requests: write",
    "  issues: write",
    "  actions: read",
    "jobs:",
    "  evals:",
    "    # A comment only counts when it is on a pull request and starts with /litmustest run; another label does nothing.",
    "    if: >-",
    `      (github.event_name != 'issue_comment' || (github.event.issue.pull_request && startsWith(github.event.comment.body, '/litmustest run'))) &&`,
    `      (github.event.action != 'labeled' || github.event.label.name == '${LABEL_RUN}' || github.event.label.name == '${LABEL_FULL}')`,
    "    runs-on: ubuntu-latest",
    "    env:",
    "      GH_TOKEN: ${{ github.token }}",
    "      PR: ${{ github.event.issue.number || github.event.inputs.pr || github.event.pull_request.number }}",
    "    steps:",
    "      # Before any of the pull request's code is checked out: does the commenter have write access?",
    "      - name: Check who asked",
    "        id: who",
    "        if: github.event_name == 'issue_comment'",
    "        env:",
    "          ACTOR: ${{ github.event.comment.user.login }}",
    `        run: npx -y @concertedlabs/litmustest@${VERSION} ci authorize --by "$ACTOR" --pr "$PR" --repo "$GITHUB_REPOSITORY"`,
    "      - uses: actions/checkout@v4",
    "        if: steps.who.outputs.allowed != 'false'",
    "        with:",
    "          fetch-depth: 0",
    "      - name: Check out the pull request",
    "        if: steps.who.outputs.allowed != 'false' && (github.event_name == 'issue_comment' || github.event_name == 'workflow_dispatch')",
    "        run: gh pr checkout \"$PR\"",
    "      - uses: actions/setup-node@v4",
    "        if: steps.who.outputs.allowed != 'false'",
    "        with:",
    "          node-version: 22",
    "      - uses: actions/setup-python@v5",
    "        if: steps.who.outputs.allowed != 'false'",
    "        with:",
    "          python-version: \"3.12\"",
    "      - run: npm ci",
    "        if: steps.who.outputs.allowed != 'false'",
    "      # Reads the event: a filtered pull request, a label, a comment, the button, a push or the nightly. A pull request",
    "      # that touches no AI path is skipped and the comment says so. A failing gate fails this step on any of them.",
    "      - name: Run the evals and post the result",
    "        if: steps.who.outputs.allowed != 'false'",
    "        env:",
    "          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}",
    "          TYPESAFE_API_KEY: ${{ secrets.TYPESAFE_API_KEY }}",
    ...secrets.map((k) => `          ${k}: \${{ secrets.${k} }}`),
    `        run: npx @concertedlabs/litmustest ci --comment${dirFlag}`,
    "      # Runs from main and the nightly, and every skip, for the next job: kept 90 days, nothing committed.",
    "      - name: Keep the history",
    "        if: always() && steps.who.outputs.allowed != 'false'",
    "        uses: actions/upload-artifact@v4",
    "        with:",
    `          name: ${HISTORY_ARTIFACT}`,
    "          path: |",
    `            ${evals}/runs`,
    `            ${evals}/ci`,
    "          if-no-files-found: ignore",
    "          retention-days: 90",
    ...(commit ? [
      "      - name: Commit the run summary (ci.history is commit)",
      `        if: success() && github.event_name != 'pull_request' && github.event_name != 'issue_comment' && github.event_name != 'workflow_dispatch'`,
      "        run: |",
      "          git config user.name litmustest && git config user.email litmustest@users.noreply.github.com",
      `          git add ${evals}/runs && git commit -m "evals: keep the run summary" && git push || echo "nothing to commit"`,
    ] : []),
  ];
  if (backend === "local") lines.push(
    "      - name: Keep the transcripts (they are stored locally, and this runner is thrown away)",
    "        if: always() && steps.who.outputs.allowed != 'false'",
    "        uses: actions/upload-artifact@v4",
    "        with:",
    `          name: ${TRANSCRIPTS_ARTIFACT}`,
    `          path: ${o.transcriptsPath ?? ".litmustest/transcripts"}`,
    "          include-hidden-files: true",
    "          if-no-files-found: ignore",
    "          retention-days: 14");
  return lines.join("\n") + "\n";
}
/** The workflow for the default setup: local transcripts, uploaded as a build artifact. */
export const WORKFLOW = workflow();
export function writeWorkflow(repoRoot: string, path = `.github/workflows/${WORKFLOW_FILE}`, evalsDir = join(repoRoot, "evals"), opts: { force?: boolean } = {}): string {
  const abs = join(repoRoot, path); mkdirSync(join(repoRoot, ".github", "workflows"), { recursive: true });
  if (existsSync(abs) && !opts.force) throw new Error(`${path} already exists (pass --force to replace it)`);
  const backend = String(storageConfig(evalsDir).backend ?? "local");
  const rel = relative(resolve(repoRoot), localRoot(evalsDir)).split("\\").join("/");
  const config = existsSync(evalsDir) ? loadFiles(evalsDir).config : {}; const ciCfg = (config.ci as Obj | undefined) ?? {};
  const evalsRel = relative(resolve(repoRoot), resolve(evalsDir)).split("\\").join("/") || "evals";
  writeFileSync(abs, workflow({ backend, transcriptsPath: rel && !rel.startsWith("..") ? rel : ".litmustest/transcripts", evalsRel, nightly: ciCfg.nightly as string | false | undefined, history: ciCfg.history as "artifact" | "commit" | undefined, defaultBranch: triggersOf(config).always_on[0] }));
  return abs;
}

// When evals run on a pull request (docs/stories/pr-evals.md, Epic 1): which files changed, whether any is an AI path,
// and what the GitHub event asked for (a label, a `/litmustest run` comment, the Actions button, the nightly schedule).
// The decision lives here, in the CLI, so the workflow template stays a thin caller and every rule has a test.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

type Obj = Record<string, unknown>;
export type Env = Record<string, string | undefined>;
/** Runs the GitHub CLI: returns stdout, throws on a non-zero exit. Injected in tests. */
export type Gh = (args: string[], input?: string) => string;
export const ghCli = (cwd?: string): Gh => (args, input) => execFileSync("gh", args, { cwd, encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });

export interface Triggers { ai_paths: string[]; suites?: string[]; always_on: string[] }
/** ci.triggers from litmustest.yaml, with its defaults. */
export function triggersOf(config: Obj): Triggers {
  const t = (((config.ci as Obj | undefined)?.triggers as Obj | undefined) ?? {});
  return { ai_paths: ((t.ai_paths as string[] | undefined) ?? []).map(String), suites: t.suites as string[] | undefined, always_on: ((t.always_on as string[] | undefined) ?? ["main"]).map(String) };
}

/** A glob as a regular expression over a repo-relative path: `**` crosses folders, `*` and `?` do not, a trailing `/` is a folder. */
export function globRegex(glob: string): RegExp {
  let g = glob.trim().replace(/^\.\//, "").replace(/^\/+/, "");
  if (g.endsWith("/")) g += "**";
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*" && g[i + 1] === "*") { const slash = g[i + 2] === "/"; re += slash ? "(?:.*/)?" : ".*"; i += slash ? 2 : 1; }
    else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
export function matchPaths(files: string[], globs: string[]): string[] {
  const res = globs.map(globRegex);
  return files.filter((f) => res.some((r) => r.test(f.replace(/^\.\//, ""))));
}

/** The files a pull request changes, relative to the repository root: `git diff --name-only <base>...HEAD`. */
export function changedFiles(repoRoot: string, base: string): string[] {
  const out = execFileSync("git", ["diff", "--name-only", `${base}...HEAD`], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.split("\n").map((l) => l.trim()).filter(Boolean);
}
/** The ref to diff against: the event's base commit, else origin/<base branch> when it exists, else the branch itself. */
export function diffBase(repoRoot: string, baseBranch: string, event?: GithubEvent): string {
  const sha = ((event?.payload.pull_request as Obj | undefined)?.base as Obj | undefined)?.sha;
  if (typeof sha === "string") return sha;
  try { execFileSync("git", ["rev-parse", "--verify", "--quiet", `origin/${baseBranch}`], { cwd: repoRoot, stdio: "ignore" }); return `origin/${baseBranch}`; } catch { return baseBranch; }
}

export interface GithubEvent { name: string; payload: Obj }
/** The event GitHub Actions started this job for, from GITHUB_EVENT_NAME and the JSON at GITHUB_EVENT_PATH. */
export function readEvent(env: Env): GithubEvent | undefined {
  if (!env.GITHUB_EVENT_NAME) return undefined;
  let payload: Obj = {};
  if (env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH)) { try { payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")) as Obj; } catch { /* an unreadable payload: treat as empty */ } }
  return { name: env.GITHUB_EVENT_NAME, payload };
}

export const LABEL_RUN = "evals:run";
export const LABEL_FULL = "evals:full";
export type Via = "label" | "comment" | "button" | "cli";
/** What this job should do, before any file is read: run by the AI paths, run because someone asked, or the nightly. */
export interface Plan { mode: "paths" | "request" | "nightly" | "push"; by?: string; via?: Via; pr?: number; suites?: string[]; all_suites?: boolean; branch?: string; head_sha?: string }

/** `/litmustest run [suite...]` -> the suites named, or [] for the gated ones; undefined when the comment is not a request. */
export function parseRunComment(body: string): string[] | undefined {
  const line = body.trim().split("\n")[0]!.trim();
  const m = /^\/litmustest\s+run\b(.*)$/i.exec(line); if (!m) return undefined;
  return m[1]!.trim().split(/[\s,]+/).filter(Boolean).filter((s) => /^[a-z0-9_-]+$/i.test(s));
}

/** Turn the GitHub event into a plan. Explicit flags (--force, --nightly) win over the event. */
export function planFromEvent(event: GithubEvent | undefined, env: Env, alwaysOn: string[]): Plan {
  const p = event?.payload ?? {};
  const pr = p.pull_request as Obj | undefined;
  const prNumber = (n: unknown) => (typeof n === "number" ? n : Number.isInteger(Number(n)) && Number(n) > 0 ? Number(n) : undefined);
  switch (event?.name) {
    case "schedule": return { mode: "nightly", all_suites: true, branch: env.GITHUB_REF_NAME };
    case "push": {
      const branch = env.GITHUB_REF_NAME ?? String(p.ref ?? "").replace(/^refs\/heads\//, "");
      return alwaysOn.includes(branch) ? { mode: "push", branch } : { mode: "paths", branch };
    }
    case "workflow_dispatch": {
      const inputs = (p.inputs as Obj | undefined) ?? {};
      const suites = String(inputs.suites ?? "").split(/[\s,]+/).filter(Boolean);
      return { mode: "request", via: "button", by: env.GITHUB_ACTOR ?? String((p.sender as Obj | undefined)?.login ?? "someone"), pr: prNumber(inputs.pr), suites, all_suites: suites.length === 1 && suites[0] === "all" };
    }
    case "issue_comment": {
      const c = (p.comment as Obj | undefined) ?? {}; const suites = parseRunComment(String(c.body ?? "")) ?? [];
      return { mode: "request", via: "comment", by: String((c.user as Obj | undefined)?.login ?? env.GITHUB_ACTOR ?? "someone"), pr: prNumber((p.issue as Obj | undefined)?.number), suites: suites.filter((s) => s !== "all"), all_suites: suites.includes("all") };
    }
    case "pull_request": case "pull_request_target": {
      const labels = (((pr?.labels as Obj[] | undefined) ?? []).map((l) => String(l.name)));
      const number = prNumber(pr?.number); const head = String((pr?.head as Obj | undefined)?.sha ?? "") || undefined;
      const added = p.action === "labeled" ? String((p.label as Obj | undefined)?.name ?? "") : undefined;
      const by = added ? String((p.sender as Obj | undefined)?.login ?? env.GITHUB_ACTOR ?? "someone") : env.GITHUB_ACTOR ?? String((p.sender as Obj | undefined)?.login ?? "someone");
      if (labels.includes(LABEL_FULL) || added === LABEL_FULL) return { mode: "request", via: "label", by, pr: number, all_suites: true, head_sha: head };
      if (labels.includes(LABEL_RUN) || added === LABEL_RUN) return { mode: "request", via: "label", by, pr: number, head_sha: head };
      return { mode: "paths", pr: number, head_sha: head };
    }
    default: return { mode: "paths" };
  }
}

/** Write access is what a `/litmustest run` comment needs: admin, maintain or write on the repository. */
export function canRequest(gh: Gh, repo: string, login: string): boolean {
  try { const p = gh(["api", `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, "--jq", ".permission"]).trim(); return ["admin", "maintain", "write"].includes(p); }
  catch { return false; }
}

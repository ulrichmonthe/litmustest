// What CI remembers between jobs (docs/stories/pr-evals.md P0-S2, P1-S2): run summaries from main and the nightly, and
// every skipped pull request. On GitHub they live in a build artifact, litmustest-history, kept 90 days: each job
// downloads the newest one, adds what it did, and uploads it again. Nothing is committed unless ci.history is commit.
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SchemaSet } from "./schemas.ts";
import type { Env, Gh } from "./ci_trigger.ts";

type Obj = Record<string, unknown>;
export const HISTORY_ARTIFACT = "litmustest-history";
export const WORKFLOW_FILE = "litmustest.yml";
/** The hidden line that marks litmustest's own comment, so a later push edits it instead of posting another. */
export const COMMENT_MARKER = "<!-- litmustest -->";

export interface Skip { pr?: number; commit: string; files: string[]; at: string; branch?: string; base?: string }
export const skipsPath = (evalsDir: string) => join(evalsDir, "ci", "skips.jsonl");
export function readSkips(evalsDir: string): Skip[] {
  const p = skipsPath(evalsDir); if (!existsSync(p)) return [];
  const out: Skip[] = [];
  for (const l of readFileSync(p, "utf8").split("\n")) { if (!l.trim()) continue; try { out.push(JSON.parse(l) as Skip); } catch { /* reported by validate */ } }
  return out;
}
/** Append one skip. Append-only: a later line never edits an earlier one. Refused if it does not validate. */
export function appendSkip(evalsDir: string, skip: Skip, schemas = new SchemaSet()): string {
  const errs = schemas.check("ci_skip", skip); if (errs.length) throw new Error(`skip does not validate: ${errs.join("; ")}`);
  const p = skipsPath(evalsDir); mkdirSync(join(evalsDir, "ci"), { recursive: true });
  appendFileSync(p, JSON.stringify(skip) + "\n"); return p;
}

export interface Pulled { from?: string; runs: string[]; skips: number; reason?: string }
/**
 * Download the newest litmustest-history artifact this workflow uploaded and merge it in: run summaries that are not
 * already under runs/ are added (a committed file always wins), and skip lines not already in skips.jsonl are appended.
 */
export function pullHistory(evalsDir: string, o: { gh: Gh; env?: Env; workflow?: string; limit?: number }): Pulled {
  const env = o.env ?? process.env;
  let list: Obj[];
  try { list = JSON.parse(o.gh(["run", "list", "--workflow", o.workflow ?? WORKFLOW_FILE, "--limit", String(o.limit ?? 30), "--json", "databaseId,status"])) as Obj[]; }
  catch (e) { return { runs: [], skips: 0, reason: `could not list workflow runs: ${(e as Error).message.split("\n")[0]}` }; }
  for (const r of list) {
    const id = String(r.databaseId); if (id === env.GITHUB_RUN_ID) continue;
    const dir = mkdtempSync(join(tmpdir(), "litmustest-history-"));
    try { o.gh(["run", "download", id, "--name", HISTORY_ARTIFACT, "--dir", dir]); }
    catch { rmSync(dir, { recursive: true, force: true }); continue; }
    const added: string[] = []; let skips = 0;
    const runsIn = join(dir, "runs"); mkdirSync(join(evalsDir, "runs"), { recursive: true });
    if (existsSync(runsIn)) for (const f of readdirSync(runsIn).filter((x) => x.endsWith(".json"))) { const to = join(evalsDir, "runs", f); if (!existsSync(to)) { copyFileSync(join(runsIn, f), to); added.push(f.replace(/\.json$/, "")); } }
    const skipsIn = join(dir, "ci", "skips.jsonl");
    if (existsSync(skipsIn)) {
      const have = new Set(existsSync(skipsPath(evalsDir)) ? readFileSync(skipsPath(evalsDir), "utf8").split("\n").filter(Boolean) : []);
      const lines = readFileSync(skipsIn, "utf8").split("\n").filter(Boolean).filter((l) => !have.has(l));
      if (lines.length) { mkdirSync(join(evalsDir, "ci"), { recursive: true }); appendFileSync(skipsPath(evalsDir), lines.map((l) => l + "\n").join("")); skips = lines.length; }
    }
    rmSync(dir, { recursive: true, force: true });
    return { from: id, runs: added, skips };
  }
  return { runs: [], skips: 0, reason: `no ${HISTORY_ARTIFACT} artifact in the last ${list.length} runs of ${o.workflow ?? WORKFLOW_FILE}` };
}

/** owner/name: --repo, else GITHUB_REPOSITORY, else what gh says about the checkout. */
export function repoName(gh: Gh, repo?: string, env: Env = process.env): string | undefined {
  if (repo) return repo; if (env.GITHUB_REPOSITORY) return env.GITHUB_REPOSITORY;
  try { return gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]).trim() || undefined; } catch { return undefined; }
}

/** Post litmustest's comment on a pull request, or edit the one it posted before (found by the hidden marker). Never throws. */
export function upsertComment(gh: Gh, repo: string, pr: number | string, markdown: string): { posted: boolean; updated?: boolean; reason?: string } {
  const body = markdown.includes(COMMENT_MARKER) ? markdown : `${COMMENT_MARKER}\n${markdown}`;
  try {
    const ids = gh(["api", "--paginate", `repos/${repo}/issues/${pr}/comments`, "--jq", `.[] | select(.body | contains("${COMMENT_MARKER}")) | .id`]).split("\n").map((s) => s.trim()).filter(Boolean);
    const id = ids[ids.length - 1];
    if (id) { gh(["api", "-X", "PATCH", `repos/${repo}/issues/comments/${id}`, "--input", "-"], JSON.stringify({ body })); return { posted: true, updated: true }; }
    gh(["api", "-X", "POST", `repos/${repo}/issues/${pr}/comments`, "--input", "-"], JSON.stringify({ body }));
    return { posted: true, updated: false };
  } catch (e) { return { posted: false, reason: `could not post: ${(e as Error).message.split("\n")[0]}` }; }
}

// Calibrating the trigger (docs/stories/pr-evals.md, Epic 4): propose the AI paths from the code, find the pull
// requests the filter skipped that changed behaviour (a drop between two nightly runs), and report how often the
// filter misses and how often it runs for nothing. Detection proposes; a person commits. Reviews are people's decisions.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { computeCoverage } from "./coverage.ts";
import { compareRuns } from "./compare.ts";
import { readSkips, type Skip } from "./ci_history.ts";
import { triggersOf } from "./ci_trigger.ts";
import { SchemaSet } from "./schemas.ts";
import { wilson } from "./stats.ts";
import { loadFiles, type Files } from "./server/overview.ts";
import type { App, Reply } from "./server/app.ts";

type Obj = Record<string, unknown>;
const CODE = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py"]);
const CONFIG = new Set([".json", ".yaml", ".yml", ".toml"]);
const PROMPT = new Set([".md", ".txt", ".prompt", ".j2", ".jinja", ".hbs", ".mustache"]);
const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|coverage|\.git|\.github|\.litmustest|\.venv|venv|__pycache__|tests?|__tests__|spec|e2e|fixtures)(\/|$)/;
const SKIP_FILE = /\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|(^|\/)[^/]+_test\.py$|(^|\/)(package(-lock)?\.json|tsconfig[^/]*\.json|pnpm-lock\.yaml|yarn\.lock)$/;
const SDK_JS = /(?:^|\n)\s*(?:import\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?|(?:const|let|var)\s+[^=]+=\s*require\s*\(\s*|[^\w.]import\s*\(\s*)["'](@anthropic-ai\/sdk|@anthropic-ai\/claude-agent-sdk|openai|@ai-sdk\/[^"']+|ai|langchain|@langchain\/[^"']+|llamaindex|cohere-ai|@google\/generative-ai|@google\/genai|@mistralai\/[^"']+|groq-sdk)["']/;
const SDK_PY = /^\s*(?:from|import)\s+(anthropic|claude_agent_sdk|openai|langchain\w*|llama_index|cohere|google\.generativeai|google\.genai|mistralai|groq|litellm)\b/m;
const MODEL_ID = /["'`](claude-[a-z0-9][a-z0-9.-]*|gpt-[0-9][a-z0-9.-]*|o[134](?:-mini|-pro)?|gemini-[0-9][a-z0-9.-]*|mistral-[a-z0-9.-]+|llama-?[0-9][a-z0-9.-]*)["'`]/i;
const IMPORT_JS = /(?:^|\n)\s*import\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["'](\.{1,2}\/[^"']+)["']|require\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)|[^\w.]import\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
const IMPORT_PY = /^\s*from\s+(\.+[\w.]*|[\w.]+)\s+import\s|^\s*import\s+([\w.]+)/gm;
const STRING_FILE = /["'`]([^"'`\n]*?\.(?:md|txt|prompt|j2|jinja|hbs|mustache))["'`]/g;

export interface AiPath { path: string; reasons: string[] }
export interface Detection { scanned: string; files: number; paths: AiPath[]; current: string[]; proposed: string[]; added: string[]; removed: string[]; diff: string }

const gitRoot = (dir: string): string => { try { return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return dir; } };
/** Files under `dir`, relative to it: tracked and untracked-but-not-ignored when it is a git checkout, else a walk. */
function listFiles(dir: string): string[] {
  try { return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }).split("\n").filter(Boolean); }
  catch {
    const out: string[] = [];
    const walk = (d: string, rel: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) { if (!SKIP_DIR.test(r + "/")) walk(join(d, e.name), r); } else out.push(r); } };
    walk(dir, ""); return out;
  }
}

/**
 * Propose ci.triggers.ai_paths: files that import an LLM SDK; files that name a model id (code only when it is tied to
 * an SDK file by an import, so a trace generator that mentions a model is not picked); prompt files those files read;
 * files, reached by their imports, that define a tool or route from the coverage surface map; and the files that import
 * the SDK and model files, up to `depth` levels. Tests, build output and evals/ are never picked.
 */
export function detectAiPaths(evalsDir: string, o: { depth?: number } = {}): Detection {
  evalsDir = resolve(evalsDir); const depth = o.depth ?? 2;
  const scan = dirname(evalsDir); const root = gitRoot(scan); const evalsRel = relative(scan, evalsDir).split(sep).join("/");
  const all = listFiles(scan).filter((f) => !f.startsWith(`${evalsRel}/`) && !SKIP_DIR.test(f) && !SKIP_FILE.test(f));
  const code = all.filter((f) => CODE.has(extname(f))); const fileSet = new Set(all);
  const text = new Map<string, string>(); const read = (f: string) => { if (!text.has(f)) { try { const p = join(scan, f); text.set(f, statSync(p).size < 2_000_000 ? readFileSync(p, "utf8") : ""); } catch { text.set(f, ""); } } return text.get(f)!; };
  const reasons = new Map<string, string[]>(); const add = (f: string, why: string) => { const r = reasons.get(f) ?? []; if (!r.includes(why)) r.push(why); reasons.set(f, r); };

  // the import graph between local files (value imports only)
  const resolveJs = (from: string, spec: string): string | undefined => {
    const base = join(dirname(from), spec).split(sep).join("/");
    const stems = [base, base.replace(/\.(js|mjs|cjs|jsx)$/, "")];
    for (const s of stems) for (const ext of ["", ".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", "/index.ts", "/index.js"]) if (fileSet.has(s + ext)) return s + ext;
    return undefined;
  };
  const resolvePy = (from: string, mod: string): string | undefined => {
    let dir = dirname(from); let m = mod;
    if (m.startsWith(".")) { const dots = /^\.+/.exec(m)![0].length; for (let i = 1; i < dots; i++) dir = dirname(dir); m = m.slice(dots); }
    else dir = ".";
    const p = join(dir, ...m.split(".").filter(Boolean)).split(sep).join("/");
    for (const c of [`${p}.py`, `${p}/__init__.py`]) if (fileSet.has(c.replace(/^\.\//, ""))) return c.replace(/^\.\//, "");
    return undefined;
  };
  const imports = new Map<string, Set<string>>();
  for (const f of code) {
    const t = read(f); const out = new Set<string>();
    if (extname(f) === ".py") { for (const m of t.matchAll(IMPORT_PY)) { const r = resolvePy(f, m[1] ?? m[2]!); if (r) out.add(r); } }
    else for (const m of t.matchAll(IMPORT_JS)) { const r = resolveJs(f, m[1] ?? m[2] ?? m[3]!); if (r) out.add(r); }
    imports.set(f, out);
  }
  const importers = new Map<string, Set<string>>(); for (const [f, xs] of imports) for (const x of xs) importers.set(x, new Set([...(importers.get(x) ?? []), f]));

  // 1. SDK imports
  const sdk = new Set<string>();
  for (const f of code) { const t = read(f); const m = extname(f) === ".py" ? SDK_PY.exec(t) : SDK_JS.exec(t); if (m) { sdk.add(f); add(f, `imports ${m[1]}`); } }
  // 2. model ids: config files always; code only when tied to an SDK file by an import
  for (const f of all) {
    const ext = extname(f); if (!CODE.has(ext) && !CONFIG.has(ext)) continue;
    const m = MODEL_ID.exec(read(f)); if (!m) continue;
    const tied = sdk.has(f) || [...(imports.get(f) ?? [])].some((x) => sdk.has(x)) || [...(importers.get(f) ?? [])].some((x) => sdk.has(x));
    if (CONFIG.has(ext) || tied) add(f, `names the model ${m[1]}`);
  }
  const core = new Set(reasons.keys());
  // 3. prompt files the AI files read
  for (const f of core) for (const m of read(f).matchAll(STRING_FILE)) {
    const name = m[1]!.split("/").pop()!;
    const cands = [join(dirname(f), m[1]!), join(dirname(f), "..", m[1]!), m[1]!].map((p) => p.split(sep).join("/").replace(/^\.\//, "")).filter((p) => fileSet.has(p));
    const hit = cands[0] ?? (() => { const by = all.filter((x) => basename(x) === name && PROMPT.has(extname(x))); return by.length === 1 ? by[0] : undefined; })();
    if (hit && PROMPT.has(extname(hit))) add(hit, `prompt read by ${f}`);
  }
  // 4. tools and routes from the coverage surface map, in files the AI files import
  let surface: string[] = [];
  try { surface = computeCoverage(evalsDir).maps.surface.items.map((i) => i.id); } catch { /* no coverage config */ }
  if (surface.length) {
    const tokens = surface.map((id) => ({ id, token: id.includes(" ") ? id.split(" ").slice(1).join(" ") : id }));
    let frontier = [...core]; const seen = new Set(frontier);
    for (let d = 0; d < depth && frontier.length; d++) {
      const next: string[] = [];
      for (const f of frontier) for (const x of imports.get(f) ?? []) {
        if (seen.has(x)) continue; seen.add(x); next.push(x);
        const t = read(x); const named = tokens.filter((k) => t.includes(`"${k.token}"`) || t.includes(`'${k.token}'`) || t.includes(`\`${k.token}\``));
        if (named.length) add(x, `defines ${named.length === 1 ? `the tool ${named[0]!.id}` : `${named.length} tools or routes (${named.slice(0, 3).map((k) => k.id).join(", ")}${named.length > 3 ? ", …" : ""})`} from coverage.surface, imported by ${f}`);
      }
      frontier = next;
    }
  }
  // 5. files that import them, up to depth
  // only from the files that call a model: a tool or prompt file is imported by data scripts that do not change behaviour
  let frontier = [...core].filter((f) => CODE.has(extname(f)));
  const picked = new Set(reasons.keys());
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next: string[] = [];
    for (const f of frontier) for (const x of importers.get(f) ?? []) { if (picked.has(x)) continue; picked.add(x); next.push(x); add(x, `imports ${f}${d > 1 ? ` (${d} levels up)` : ""}`); }
    frontier = next;
  }

  const toRoot = (f: string) => relative(root, join(scan, f)).split(sep).join("/");
  const paths = [...reasons.entries()].map(([f, r]) => ({ path: toRoot(f), reasons: r })).sort((a, b) => a.path.localeCompare(b.path));
  const current = triggersOf(loadFiles(evalsDir).config).ai_paths;
  const proposed = [...new Set([...current, ...paths.map((p) => p.path)])];
  const added = proposed.filter((p) => !current.includes(p));
  const diff = added.length ? ["  ci:", "    triggers:", "      ai_paths:", ...current.map((p) => `        - ${p}`), ...added.map((p) => `+       - ${p}`)].join("\n") : "  (no change to ci.triggers.ai_paths)";
  return { scanned: relative(root, scan).split(sep).join("/") || ".", files: all.length, paths, current, proposed, added, removed: [], diff };
}

/** Save the proposal: every path a person already listed stays, the detected ones are added. A pending change. */
export function applyAiPaths(app: App, paths: string[]): { status: number; message?: string; added: string[] } {
  const f = loadFiles(app.evalsDir); const config = structuredClone(f.config) as Obj;
  const ci = (config.ci as Obj | undefined) ?? {}; const t = (ci.triggers as Obj | undefined) ?? {};
  const have = ((t.ai_paths as string[] | undefined) ?? []).map(String); const added = paths.filter((p) => !have.includes(p));
  if (!added.length) return { status: 200, added };
  config.ci = { ...ci, triggers: { ...t, ai_paths: [...have, ...added] } };
  const r = app.putFiles([{ path: "litmustest.yaml", data: config }]);
  return { status: r.status, added, ...(r.status !== 200 ? { message: String(((r.body as Obj).problems as Obj[] | undefined)?.[0]?.message ?? (r.body as Obj).message) } : {}) };
}

// ---- filter misses
export interface Review { pr: number; verdict: "miss" | "not_miss"; path?: string; note?: string; by: string; at: string; runs?: string[] }
export const reviewsPath = (evalsDir: string) => join(evalsDir, "ci", "reviews.jsonl");
export function readReviews(evalsDir: string): Review[] {
  const p = reviewsPath(evalsDir); if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as Review]; } catch { return []; } });
}
/** The latest decision per pull request: a later line replaces an earlier one. */
const latestReviews = (rs: Review[]) => { const m = new Map<number, Review>(); for (const r of rs) m.set(r.pr, r); return m; };

export interface MissCandidate { pr: number; commit?: string; files: string[]; runs: [string, string]; suites: { name: string; delta: number; ci: { low: number; high: number } }[]; review?: Review }
const nightlies = (f: Files) => f.runs.filter((r) => (r.trigger as Obj | undefined)?.kind === "nightly");
/** Pull requests merged between two nightly runs whose suites dropped significantly, that the filter had skipped. */
export function filterMisses(evalsDir: string, f: Files = loadFiles(evalsDir)): MissCandidate[] {
  const n = nightlies(f); if (n.length < 2) return [];
  const skips = readSkips(evalsDir); const reviews = latestReviews(readReviews(evalsDir)); const root = gitRoot(dirname(resolve(evalsDir)));
  const out: MissCandidate[] = []; const seen = new Set<number>();
  for (let i = 1; i < n.length; i++) {
    const a = n[i - 1]!, b = n[i]!;
    let c; try { c = compareRuns(evalsDir, String(a.run_id), String(b.run_id)); } catch { continue; }
    const dropped = c.suites.filter((s) => s.significant && s.delta < 0); if (!dropped.length) continue;
    let log: string; try { log = execFileSync("git", ["log", "--first-parent", "--format=%H%x09%s", `${a.commit}..${b.commit}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { continue; }
    for (const line of log.split("\n").filter(Boolean)) {
      const [sha, subject = ""] = line.split("\t");
      const m = /\(#(\d+)\)\s*$|Merge pull request #(\d+)/.exec(subject); const pr = m ? Number(m[1] ?? m[2]) : undefined;
      const skip: Skip | undefined = [...skips].reverse().find((s) => (pr !== undefined && s.pr === pr) || (sha && s.commit && (sha.startsWith(s.commit) || s.commit.startsWith(sha))));
      if (!skip || skip.pr === undefined || seen.has(skip.pr)) continue;
      seen.add(skip.pr);
      out.push({ pr: skip.pr, commit: sha, files: skip.files, runs: [String(a.run_id), String(b.run_id)], suites: dropped.map((s) => ({ name: s.name, delta: s.delta, ci: s.ci })), ...(reviews.get(skip.pr) ? { review: reviews.get(skip.pr) } : {}) });
    }
  }
  return out;
}

/**
 * A person decides a candidate: miss (the filter should have run) or not_miss. A miss proposes its path, the file and
 * not its folder, for ci.triggers.ai_paths as a pending change. The decision is appended to ci/reviews.jsonl.
 */
export function reviewMiss(app: App, o: { pr: number; verdict: "miss" | "not_miss"; path?: string; note?: string; by: string }): Reply {
  const cand = filterMisses(app.evalsDir).find((c) => c.pr === o.pr);
  const skip = [...readSkips(app.evalsDir)].reverse().find((s) => s.pr === o.pr);
  if (!cand && !skip) return { status: 404, body: { error: "not_found", message: `pull request #${o.pr} was never skipped` } };
  const files = cand?.files ?? skip!.files;
  let path = o.path;
  if (o.verdict === "miss" && !path) { const code = files.filter((x) => !/\.(md|txt|lock)$/i.test(x) || /prompt/i.test(x)); if (code.length === 1) path = code[0]; }
  if (o.verdict === "miss" && !path) return { status: 422, body: { error: "invalid", message: `say which file changed the behaviour with --path; it changed ${files.length} files: ${files.slice(0, 8).join(", ")}${files.length > 8 ? ", …" : ""}` } };
  if (o.verdict === "miss" && path && !files.includes(path)) return { status: 422, body: { error: "invalid", message: `${path} is not one of the files #${o.pr} changed` } };
  const line: Review = { pr: o.pr, verdict: o.verdict, ...(path && o.verdict === "miss" ? { path } : {}), ...(o.note ? { note: o.note } : {}), by: o.by, at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), ...(cand ? { runs: cand.runs } : {}) };
  const errs = new SchemaSet().check("ci_review", line); if (errs.length) return { status: 422, body: { error: "invalid", message: errs[0] } };
  let proposed: string | undefined;
  if (o.verdict === "miss" && path) { const r = applyAiPaths(app, [path]); if (r.status !== 200) return { status: r.status, body: { error: "invalid", message: r.message } }; if (r.added.length) proposed = path; }
  const p = reviewsPath(app.evalsDir); mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, JSON.stringify(line) + "\n");
  app.wrote([p]); app.invalidate(); app.emit({ type: "saved", path: "ci/reviews.jsonl" });
  return { status: 200, body: { review: line, ...(proposed ? { proposed } : {}) } };
}

// ---- how well the trigger performs
export interface TriggerReport {
  window_days: number; ai_paths: number; auto: number; skipped: number; requested: number;
  misses: number; unreviewed: number; miss_rate: number | null; miss_rate_ci: { low: number; high: number } | null;
  waste: number; compared: number; waste_rate: number | null; waste_rate_ci: { low: number; high: number } | null;
  target_miss_rate: number; trusted: boolean; candidates: MissCandidate[]; skips: Skip[];
}
/** Over the last 90 days: pull requests run automatically, skipped, and run by request; the miss and waste rates. */
export function triggerReport(evalsDir: string, f: Files = loadFiles(evalsDir), now = new Date(), windowDays = 90): TriggerReport {
  const since = now.getTime() - windowDays * 86_400_000; const inWindow = (at: unknown) => Date.parse(String(at)) >= since;
  const runs = f.runs.filter((r) => inWindow(r.started_at) && r.trigger); const kindOf = (r: Obj) => String((r.trigger as Obj).kind);
  const prs = (xs: Obj[]) => new Set(xs.map((r) => (r.trigger as Obj).pr).filter((x) => x !== undefined).map(Number));
  const autoRuns = runs.filter((r) => kindOf(r) === "paths"); const auto = prs(autoRuns); const requested = prs(runs.filter((r) => kindOf(r) === "request"));
  const skips = readSkips(evalsDir).filter((s) => inWindow(s.at)); const skipped = new Set(skips.map((s) => s.pr ?? s.commit));
  const reviews = latestReviews(readReviews(evalsDir)); const candidates = filterMisses(evalsDir, f);
  const misses = [...skipped].filter((p) => typeof p === "number" && reviews.get(p)?.verdict === "miss").length;
  const unreviewed = candidates.filter((c) => !c.review).length;
  let waste = 0, compared = 0;
  for (const r of autoRuns) { const base = (r.trigger as Obj).base; if (!base || !f.runs.some((x) => x.run_id === base)) continue; try { const c = compareRuns(evalsDir, String(base), String(r.run_id)); compared++; if (!c.suites.some((s) => s.significant)) waste++; } catch { /* a run that no longer compares */ } }
  const rate = (k: number, n: number) => (n ? +((100 * k) / n).toFixed(1) : null); const ci = (k: number, n: number) => { if (!n) return null; const w = wilson(k, n); return { low: w.low, high: w.high }; };
  const missRate = rate(misses, skipped.size);
  return { window_days: windowDays, ai_paths: triggersOf(f.config).ai_paths.length, auto: auto.size, skipped: skipped.size, requested: requested.size, misses, unreviewed,
    miss_rate: missRate, miss_rate_ci: ci(misses, skipped.size), waste, compared, waste_rate: rate(waste, compared), waste_rate_ci: ci(waste, compared),
    target_miss_rate: 5, trusted: skipped.size >= 20 && unreviewed === 0 && missRate !== null && missRate < 5, candidates, skips };
}

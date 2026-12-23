// Run a judge over traces: assemble its prompt from prompt.md, the few-shot examples and the inputs it asks for,
// call the model, and parse the structured verdict. The model is injectable so tests run without a key.
import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { traceView, type TraceView } from "./trace_view.ts";
import { parseJson } from "./discover.ts";

type Obj = Record<string, unknown>;
export type JudgeAsk = (system: string, user: string, model: string) => Promise<string>;
export interface Verdict { trace_id: string; result: "Pass" | "Fail" | "Unknown"; critique: string; raw?: string; /** a score judge's probability of the failure */ score?: number }
/** A score judge's call: the state it judges and its instructions in, the probability that the failure is present out (0–1). */
export type JudgeScore = (state: string, instructions: string, model: string, provider: string) => Promise<number>;
export interface JudgeFiles { name: string; judge: Obj; prompt: string; dir: string }

export function loadJudge(evalsDir: string, name: string): JudgeFiles {
  const dir = join(evalsDir, "graders", "judges", name);
  const jf = join(dir, "judge.yaml");
  if (!existsSync(jf)) throw new Error(`no judge '${name}': ${jf} not found`);
  const judge = parseYaml(readFileSync(jf, "utf8")) as Obj;
  const pf = join(evalsDir, String(judge.prompt));
  if (!existsSync(pf)) throw new Error(`judge '${name}': prompt ${judge.prompt} not found`);
  return { name, judge, prompt: readFileSync(pf, "utf8"), dir };
}

export function loadTraceView(evalsDir: string, id: string): TraceView | undefined {
  const p = join(evalsDir, "datasets", "traces", `${id}.json`);
  if (!existsSync(p)) return undefined;
  try { return traceView(JSON.parse(readFileSync(p, "utf8"))); } catch { return undefined; }
}

/** Render what the judge is allowed to see, per judge.inputs. */
export function renderInputs(v: TraceView, inputs: string[], extra: { state?: unknown; reference?: unknown } = {}): string {
  const parts: string[] = [];
  const cut = (s: string, n = 4000) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  for (const i of inputs) {
    if (i === "input") parts.push(`## Customer's first message\n${v.turns.find((t) => t.role === "user")?.content ?? ""}`);
    else if (i === "output") parts.push(`## Agent's final reply\n${[...v.turns].reverse().find((t) => t.role === "agent")?.content ?? ""}`);
    else if (i === "transcript") parts.push(`## Transcript\n${v.turns.map((t) => (t.role === "tool" ? `[tool ${t.tool}] ${cut(t.content, 600)}` : `${t.role.toUpperCase()}: ${t.content}`)).join("\n\n")}`);
    else if (i === "tool_calls") parts.push(`## Tool calls\n${v.calls.length ? v.calls.map((c) => `${c.name}(${JSON.stringify(c.args ?? {})}) -> ${cut(JSON.stringify(c.result ?? null), 400)}${c.ok ? "" : " [error]"}`).join("\n") : "none"}`);
    else if (i === "state") parts.push(`## End state\n${extra.state ? JSON.stringify(extra.state, null, 1) : "not available for a trace"}`);
    else if (i === "reference") parts.push(`## Reference\n${extra.reference ? JSON.stringify(extra.reference, null, 1) : "not available"}`);
  }
  return cut(parts.join("\n\n"), 12000);
}

export function buildMessages(j: JudgeFiles, evalsDir: string, v: TraceView, labelsByTrace: Map<string, { label: string; note?: string }>): { system: string; user: string } {
  const inputs = (j.judge.inputs as string[]) ?? ["transcript"];
  const shots = ((j.judge.few_shot as { trace_id: string; label: string; note?: string }[]) ?? []).map((s) => {
    const sv = loadTraceView(evalsDir, s.trace_id);
    const label = labelsByTrace.get(s.trace_id)?.label ?? s.label;
    return sv ? `### Example · trace ${s.trace_id} · ${label}${s.note ? `\nWhy: ${s.note}` : ""}\n${renderInputs(sv, inputs)}` : "";
  }).filter(Boolean);
  const system = `${j.prompt.trim()}\n\nAnswer with JSON only: {"critique": "<your reasoning, two to five sentences>", "result": "Pass" | "Fail" | "Unknown"}. Write the critique first, then decide. Fail means the failure mode is present. Unknown only when what you were shown cannot settle it.`;
  const user = `${shots.length ? `${shots.join("\n\n")}\n\n---\n\n` : ""}### Trace to judge · ${v.id}\n${renderInputs(v, inputs)}`;
  return { system, user };
}

export function parseVerdict(raw: string): { result: "Pass" | "Fail" | "Unknown"; critique: string } {
  try {
    const o = parseJson(raw) as Obj;
    const r = String(o.result ?? "").trim();
    const result = /^fail/i.test(r) ? "Fail" : /^pass/i.test(r) ? "Pass" : "Unknown";
    return { result, critique: String(o.critique ?? "") };
  } catch { return { result: "Unknown", critique: `unparseable verdict: ${raw.slice(0, 200)}` }; }
}

export async function defaultJudgeAsk(system: string, user: string, model: string): Promise<string> {
  const client = new Anthropic();
  const res = await client.messages.create({ model, max_tokens: 1200, system, messages: [{ role: "user", content: user }] });
  if (res.stop_reason === "refusal") return JSON.stringify({ critique: "the model declined", result: "Unknown" });
  return res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("");
}

/** A score judge (docs/stories/next-design.md §4): kind score in judge.yaml. Its cutoff and band turn a probability into a verdict. */
export const isScoreJudge = (j: JudgeFiles) => j.judge.kind === "score";
export function scoreVerdict(p: number, cutoff: number, band: number): "Pass" | "Fail" | "Unknown" {
  if (Math.abs(p - cutoff) < band) return "Unknown";
  return p >= cutoff ? "Fail" : "Pass";
}

/** One judge on one conversation, whatever its kind. A text judge reads and writes a critique; a score judge returns a probability. */
export async function judgeView(j: JudgeFiles, evalsDir: string, v: TraceView, labels: Map<string, { label: string; note?: string }>, o: { ask?: JudgeAsk; score?: JudgeScore } = {}): Promise<{ result: "Pass" | "Fail" | "Unknown"; critique: string; raw: string; score?: number }> {
  const model = String(j.judge.model);
  if (isScoreJudge(j)) {
    const cutoff = Number(j.judge.cutoff ?? 0.5), band = Number(j.judge.band ?? 0.05);
    const state = renderInputs(v, (j.judge.inputs as string[]) ?? ["transcript"]);
    try { const p = await (o.score ?? defaultJudgeScore)(state, j.prompt.trim(), model, String(j.judge.provider ?? "anthropic")); if (!(p >= 0 && p <= 1)) throw new Error(`score ${p} is not a probability`); const r = scoreVerdict(p, cutoff, band); return { result: r, critique: `probability ${p.toFixed(2)}; Fail at ${cutoff.toFixed(2)} or above, Unsure within ${band.toFixed(2)} of it`, raw: String(p), score: +p.toFixed(4) }; }
    catch (e) { return { result: "Unknown", critique: `model error: ${(e as Error).message}`, raw: "" }; }
  }
  const { system, user } = buildMessages(j, evalsDir, v, labels);
  let raw = ""; try { raw = await (o.ask ?? defaultJudgeAsk)(system, user, model); } catch (e) { raw = JSON.stringify({ critique: `model error: ${(e as Error).message}`, result: "Unknown" }); }
  return { ...parseVerdict(raw), raw };
}

/**
 * The default score call. provider jev: TypeSafe's System One endpoint, one yes/no question (TYPESAFE_API_KEY). Anything
 * else: Claude, asked for the probability as JSON. Both are tested against fakes only.
 */
export async function defaultJudgeScore(state: string, instructions: string, model: string, provider: string): Promise<number> {
  if (provider === "jev") {
    const key = process.env.TYPESAFE_API_KEY; if (!key) throw new Error("TYPESAFE_API_KEY is not set");
    const res = await fetch("https://api.typesafe.ai/v1/systemone", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ model, state, questions: { failure: { type: "noul", instructions } } }) });
    if (!res.ok) throw new Error(`TypeSafe answered ${res.status}`);
    const body = (await res.json()) as Obj;
    try { return probabilityFrom(body.answers); }
    catch (e) { throw new Error(`${(e as Error).message}; TypeSafe answered ${JSON.stringify(body).slice(0, 600)}`); }
  }
  const client = new Anthropic();
  const r = await client.messages.create({ model, max_tokens: 200, system: `${instructions}\n\nAnswer with JSON only: {"probability": <a number from 0 to 1 that the failure is present>}.`, messages: [{ role: "user", content: state }] });
  const text = r.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("");
  return Number((parseJson(text) as Obj).probability);
}
/** The probability in a System One answer: the number itself, an object whose `type` names the field holding it (what Jev sends), or an object with `probability`. */
export function probabilityFrom(answers: unknown): number {
  const a = (answers as Obj | undefined)?.failure;
  if (typeof a === "number") return a;
  const o = (a ?? {}) as Obj;
  // Jev names the field that holds its number: {"type": "noul", "noul": 0.97}.
  if (typeof o.type === "string" && typeof o[o.type] === "number") return o[o.type] as number;
  const p = o.probability ?? o.p ?? o.value ?? (o.probabilities as Obj | undefined)?.yes;
  if (typeof p !== "number") throw new Error("no probability in the answer");
  return p;
}

export async function judgeTraces(opts: { evalsDir: string; judge: JudgeFiles; traceIds: string[]; labelsByTrace: Map<string, { label: string; note?: string }>; ask?: JudgeAsk; score?: JudgeScore; concurrency?: number; onVerdict?: (v: Verdict, done: number, total: number) => void }): Promise<Verdict[]> {
  const ask = opts.ask ?? defaultJudgeAsk;
  const out: Verdict[] = new Array(opts.traceIds.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < opts.traceIds.length) {
      const i = next++; const id = opts.traceIds[i]!;
      const v = loadTraceView(opts.evalsDir, id);
      if (!v) { out[i] = { trace_id: id, result: "Unknown", critique: "trace not found under datasets/traces/" }; }
      else {
        out[i] = { trace_id: id, ...(await judgeView(opts.judge, opts.evalsDir, v, opts.labelsByTrace, { ask, score: opts.score })) };
      }
      done++; opts.onVerdict?.(out[i]!, done, opts.traceIds.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 4, opts.traceIds.length)) }, worker));
  return out;
}

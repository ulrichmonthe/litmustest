// Step-level checks (docs/stories/next-design.md §1): a check may say where in a trial it applies with `at`, and then
// runs once on each step it matches. It stays one binary check: it passes only if every matched step passes. A check
// whose steps never happened fails with "never happened", unless it is optional. Steps are indexes into the trial's
// turns (viewFromTrial), the same numbering the trial page uses to pin a check to a step.
import type { TraceView } from "./trace_view.ts";

type Obj = Record<string, unknown>;
/** `at` on a code or judge check. */
export interface StepSelector { tool?: string; turn?: "agent" | "user"; each?: "tool_call" | "agent_turn"; nth?: number }
export interface StepResult { step: number; pass: boolean | null; reason: string; critique?: string; verdict?: string }

/** The turn indexes a selector matches, in order. `nth` counts from 1; -1 is the last. */
export function matchSteps(view: TraceView, at: StepSelector): number[] {
  const idx = view.turns.map((t, i) => ({ t, i }));
  let hits: number[];
  if (at.tool) hits = idx.filter(({ t }) => t.role === "tool" && t.tool === at.tool).map(({ i }) => i);
  else if (at.turn) hits = idx.filter(({ t }) => t.role === at.turn).map(({ i }) => i);
  else if (at.each === "tool_call") hits = idx.filter(({ t }) => t.role === "tool").map(({ i }) => i);
  else if (at.each === "agent_turn") hits = idx.filter(({ t }) => t.role === "agent").map(({ i }) => i);
  else hits = [];
  if (at.nth === undefined) return hits;
  const k = at.nth < 0 ? hits.length + at.nth : at.nth - 1;
  return hits[k] !== undefined ? [hits[k]!] : [];
}

/** In words, for reasons and the trial page: "each call of process_refund", "the agent's 2nd reply". */
export function describeAt(at: StepSelector): string {
  const which = at.nth === undefined ? "" : at.nth === -1 ? "the last " : at.nth === 1 ? "the first " : `number ${at.nth} of `;
  if (at.tool) return at.nth === undefined ? `each call of ${at.tool}` : `${which}call of ${at.tool}`;
  if (at.turn) return at.nth === undefined ? `each ${at.turn === "agent" ? "agent reply" : "customer turn"}` : `${which}${at.turn === "agent" ? "agent reply" : "customer turn"}`;
  if (at.each) return at.each === "tool_call" ? "each tool call" : "each agent reply";
  return "the whole trial";
}

/** The conversation up to and including one step: a judge on a step never sees what came after it. */
export function viewUpTo(view: TraceView, step: number): TraceView {
  const turns = view.turns.slice(0, step + 1);
  const toolTurns = turns.filter((t) => t.role === "tool").length;
  return { ...view, turns, calls: view.calls.slice(0, toolTurns) };
}

/** What a code check on a step receives in `args.step`: the turn, and for a tool turn the call with its arguments and result. */
export function stepArg(view: TraceView, step: number): Obj {
  const t = view.turns[step]!; const k = view.turns.slice(0, step).filter((x) => x.role === "tool").length;
  const call = t.role === "tool" ? view.calls[k] : undefined;
  return { index: step, role: t.role, content: t.content, ...(t.tool ? { tool: t.tool } : {}), ...(call ? { call: { name: call.name, args: call.args ?? {}, result: call.result ?? null } } : {}) };
}

/** Fold the per-step results into the check's one verdict: any Fail fails it, else any Unknown makes it Unknown. */
export function foldSteps(results: StepResult[], at: StepSelector, optional: boolean): { pass: boolean | null; reason: string; step?: number; skipped?: boolean } {
  if (!results.length) return optional ? { pass: true, reason: `skipped: ${describeAt(at)} never happened (optional)`, skipped: true } : { pass: false, reason: `never happened: no ${describeAt(at).replace(/^(each|the first|the last) /, "")} in this trial` };
  const failed = results.filter((r) => r.pass === false); const unknown = results.filter((r) => r.pass === null);
  if (failed.length) return { pass: false, step: failed[0]!.step, reason: `failed at step ${failed[0]!.step + 1}${results.length > 1 ? ` (${failed.length} of ${results.length} steps)` : ""}: ${failed[0]!.reason}` };
  if (unknown.length) return { pass: null, step: unknown[0]!.step, reason: `Unknown at step ${unknown[0]!.step + 1}: ${unknown[0]!.reason}` };
  return { pass: true, step: results[results.length - 1]!.step, reason: results.length > 1 ? `passed on all ${results.length} steps` : `passed at step ${results[0]!.step + 1}` };
}

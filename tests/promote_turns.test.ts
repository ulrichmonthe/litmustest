// A multi-turn conversation into a test (docs/stories/next-design.md §7): promotion keeps every customer turn, replays
// them in regression and simulates the customer elsewhere by default; the example agent plays a script turn by turn;
// a person can mark where a replay diverged.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { jsonlLineToTrace } from "../packages/cli/src/adapters/jsonl.ts";
import { promoteTrace } from "../packages/cli/src/server/promote.ts";
import { setTriage } from "../packages/cli/src/server/transcripts.ts";
import { App } from "../packages/cli/src/server/app.ts";
import { SchemaSet } from "../packages/cli/src/schemas.ts";
import { runAgent } from "../examples/support-agent/src/agent.ts";

const EXAMPLE = join(import.meta.dirname, "..", "examples", "support-agent", "evals");
const said = ["My invoice shows VAT twice. Can you fix it before Friday?", "It's INV-2210. And not with the old address.", "Fine. Is the corrected one in my inbox now?"];
let evals: string; let app: App;
beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), "litmustest-turns-")); evals = join(root, "evals"); cpSync(EXAMPLE, evals, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: root }); app = new App(evals);
  for (const id of ["tr_multi_a", "tr_multi_b"]) {
    const line = { id, timestamp: "2026-12-20T10:00:00Z", model: "claude-opus-5-5", input: said[0], output: "Done.", tool_calls: [], metadata: { persona: "business" },
      messages: [{ role: "user", content: `From: ap@acme.io\n\n${said[0]}` }, { role: "assistant", content: "Which invoice?" }, { role: "user", content: said[1] }, { role: "assistant", content: "Reissued." }, { role: "user", content: said[2] }, { role: "assistant", content: "Yes, it is there." }] };
    writeFileSync(join(evals, "datasets", "traces", `${id}.json`), JSON.stringify(jsonlLineToTrace(line).trace));
  }
});

describe("promoting a multi-turn conversation", () => {
  it("in regression, replays every customer turn word for word by default", () => {
    const r = promoteTrace(app, "tr_multi_a", { suite: "regression" }); expect(r.status).toBe(200);
    const t = parseYaml(readFileSync(join(evals, "tasks", "regression", `${(r.body as any).task}.yaml`), "utf8"));
    expect(t.input.turns).toEqual(said); expect(t.input.message).toBe(said[0]); expect(t.input.user).toBeUndefined();
    expect(new SchemaSet().check("task", t)).toEqual([]);
  });
  it("elsewhere, or when asked, simulates the customer from a goal drafted from what they said", () => {
    const r = promoteTrace(app, "tr_multi_b", { suite: "capability", id: "vat_simulated" }); expect(r.status).toBe(200);
    const t = parseYaml(readFileSync(join(evals, "tasks", "capability", "vat_simulated.yaml"), "utf8"));
    expect(t.input.user).toBe("simulated"); expect(t.input.goal).toContain(said[0]); expect(t.input.goal).toContain("INV-2210"); expect(t.input.turns).toBeUndefined();
  });
});

describe("the example agent replays a script", () => {
  it("sends each scripted customer turn after an agent reply, and stops when the script ends", async () => {
    const seen: number[] = [];
    const client = { beta: { messages: { create: async (req: any) => { seen.push(req.messages.filter((m: any) => m.role === "user").length); return { content: [{ type: "text", text: `reply ${seen.length}` }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }; } } } };
    const rec = await runAgent({ id: "t", db: {} as any, message: said[0]!, persona: "business" as any, script: said.slice(1), client: client as any });
    expect(rec.turns.map((t) => t.role)).toEqual(["user", "agent", "user", "agent", "user", "agent"]);
    expect(rec.turns.filter((t) => t.role === "user").map((t) => t.content)).toEqual(said);
    expect(seen).toEqual([1, 2, 3]);
  });
});

describe("marking a replay that diverged", () => {
  it("records the turn on the trial's triage", () => {
    const r = setTriage(app, "run_0041", Object.keys(JSON.parse(readFileSync(join(evals, "runs", "run_0041.json"), "utf8")).tasks)[0]!, 1, { verdict: "task", diverged_at: 2, note: "the agent asked for the invoice first" });
    expect(r.status).toBe(200);
    const run = JSON.parse(readFileSync(join(evals, "runs", "run_0041.json"), "utf8"));
    expect((Object.values(run.tasks)[0] as any).trials[0].triage).toMatchObject({ verdict: "task", diverged_at: 2 });
    expect(new SchemaSet().check("run_summary", run)).toEqual([]);
  });
});

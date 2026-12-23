// Agreement between reviewers (docs/stories/next-design.md §5): the read model for a failure mode's Agreement panel and the
// second-read batch, the same function as `litmustest agreement second-read`.
import { agreement, secondReadBatch } from "../agreement.ts";
import { HttpError, type App, type Reply } from "./app.ts";

type Obj = Record<string, unknown>;
export const agreementRoute = (app: App): Reply => ({ status: 200, body: agreement(app.evalsDir) });
export function secondReadRoute(app: App, body: Obj): Reply {
  const by = String(body.by ?? "").trim(); if (!by) throw new HttpError(400, "by is required: whose second reads these are");
  try { const r = secondReadBatch(app.evalsDir, by); app.wrote([r.path]); app.invalidate(); app.emit({ type: "saved", path: `batches/${r.batch}.yaml` }); return { status: 200, body: r }; }
  catch (e) { throw new HttpError(422, (e as Error).message); }
}

// Library → Production (docs/stories/next-design.md §2): the trends and alerts from evals/monitor/, and "send to review",
// the same function as `litmustest monitor review`.
import { monitorConfig, productionReport, sendToReview } from "../monitor.ts";
import { loadFiles } from "./overview.ts";
import { HttpError, type App, type Reply } from "./app.ts";

type Obj = Record<string, unknown>;
export function productionRoute(app: App): Reply {
  const f = loadFiles(app.evalsDir);
  return { status: 200, body: { ...productionReport(app.evalsDir, f), config: monitorConfig(f.config) } };
}
export async function productionReviewRoute(app: App, body: Obj): Promise<Reply> {
  const check = String(body.check ?? ""); if (!check) throw new HttpError(400, "check is required");
  try { const r = await sendToReview(app.evalsDir, check, { count: body.count ? Number(body.count) : undefined }); app.wrote(r.files); app.invalidate(); app.emit({ type: "saved", path: `batches/${r.batch}.yaml` }); return { status: 200, body: r }; }
  catch (e) { throw new HttpError(422, (e as Error).message); }
}

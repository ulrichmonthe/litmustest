// litmustest dashboard: screens/production.js. Library → Production (docs/stories/next-design.md §2,
// design/mockups/next/Production.dc.html): each check's fail rate on the daily production sample, the last days against
// the weeks before, and the alerts. "Send to the review queue" is the same call as `litmustest monitor review`.
import { statusWord } from "../components.js";
import { term } from "../explainer.js";
import { $, api, h } from "../lib/dom.js";
import { stale, state } from "../lib/state.js";
import { refreshHealth } from "../shell.js";

const STATUS = { rising: ["warn", "Rising"], over_limit: ["bad", "Over its limit"], falling: ["good", "Falling"], steady: ["good", "Steady"], too_few: ["none", "Too few to tell"] };
const range = (ci) => `${Math.round(ci.low)}–${Math.round(ci.high)}`;

/** One check's daily fail rates as a small line; colour only confirms the status word beside it. */
function spark(series, tone) {
  if (series.length < 2) return h("span", { class: "muted caption" }, series.length ? "one day so far" : "");
  const max = Math.max(5, ...series.map((x) => x.rate)); const w = 140, hh = 28;
  const pts = series.map((x, i) => `${((i / (series.length - 1)) * w).toFixed(1)},${(hh - 2 - (x.rate / max) * (hh - 4)).toFixed(1)}`).join(" ");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("viewBox", `0 0 ${w} ${hh}`); svg.setAttribute("class", `spark ${tone}`); svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline"); line.setAttribute("points", pts); svg.append(line); return svg;
}

export async function renderProduction() {
  const seq = state.seq; const page = $("#page");
  const d = await api("/api/production"); if (stale(seq)) return;
  const status = h("span", { class: "status", "aria-live": "polite" });
  if (!d.days) {
    page.replaceChildren(h("div", { class: "column" },
      h("header", { class: "page-header" }, h("div", { class: "titles" }, h("h1", { class: "t-page-title" }, term("production", "Production")), h("p", { class: "subtitle" }, "Nothing scored yet. litmustest monitor scores a daily sample of your production traces with the trusted judges."))),
      h("p", { class: "empty" }, "Run litmustest monitor once, or add the daily workflow with litmustest monitor --write-workflow.")));
    return;
  }
  const alerts = d.alerts; const lead = alerts[0];
  async function review(check, btn) {
    btn.disabled = true; status.className = "status"; status.textContent = "Adding them to the review queue…";
    try { const r = await api("/api/production/review", { method: "POST", body: JSON.stringify({ check, count: 20 }) }); status.textContent = `Batch ${r.batch}: ${r.traces} failing conversations are in the review queue, first in line.`; status.className = "status good"; await refreshHealth(); }
    catch (e) { status.textContent = `Not added · ${e.body?.error ?? e.message}`; status.className = "status bad"; btn.disabled = false; }
  }
  const row = (c) => { const [lvl, word] = STATUS[c.status] ?? ["none", c.status];
    return h("div", { class: `prod-grid prod-row${c.status === "rising" || c.status === "over_limit" ? " flagged" : ""}`, role: "row" },
      h("span", { role: "cell", class: "prod-name" }, h("span", { class: "mono" }, c.id), h("span", { class: "caption muted" }, c.kind === "judge" ? "judge" : "code check")),
      h("span", { role: "cell" }, h("b", {}, `${c.recent.rate}%`), " ", h("span", { class: "caption muted" }, range(c.recent.ci)), h("span", { class: "caption muted" }, ` · ${c.recent.n}`)),
      h("span", { role: "cell" }, c.before ? [`${c.before.rate}% `, h("span", { class: "caption muted" }, range(c.before.ci))] : h("span", { class: "muted" }, "no earlier days")),
      h("span", { role: "cell" }, c.change ? `${c.change.pts > 0 ? "+" : ""}${c.change.pts} pts (${c.change.ci.low} to ${c.change.ci.high})` : ""),
      h("span", { role: "cell" }, spark(c.series, lvl)),
      h("span", { role: "cell" }, term("production_trend", statusWord(lvl, word)))); };
  page.replaceChildren(h("div", { class: "column" },
    h("header", { class: "page-header" }, h("div", { class: "titles" },
      h("p", { class: "eyebrow-status" }, alerts.length ? statusWord("warn", `${alerts.length} alert${alerts.length === 1 ? "" : "s"}`) : statusWord("good", "No alerts"), h("span", { "aria-hidden": "true" }, " · "), `${d.latest.sampled} of ${d.latest.considered} new conversations scored on ${d.latest.date} · ${d.days} day${d.days === 1 ? "" : "s"} so far`),
      h("h1", { class: "home-heading" }, lead ? `${lead.id} is failing more often in production` : "Production is steady on every check"))),
    lead ? h("section", { class: "prod-alert", "aria-label": "Alert" },
      h("div", { class: "prod-alert-main" },
        h("div", {}, h("span", { class: "mono", style: "font-weight:500" }, lead.id), h("span", { class: "muted" }, ` · ${lead.kind === "judge" ? "trusted judge, corrected for its own errors" : "code check"}`)),
        h("div", { class: "prod-stats" },
          h("span", {}, h("span", { class: "caption muted" }, `Last ${d.config.window_days} days`), h("b", {}, `${lead.recent.rate}%`), h("span", { class: "muted" }, ` could be ${range(lead.recent.ci)}%`)),
          lead.before ? h("span", {}, h("span", { class: "caption muted" }, `The ${d.config.baseline_days} days before`), h("b", {}, `${lead.before.rate}%`), h("span", { class: "muted" }, ` could be ${range(lead.before.ci)}%`)) : null,
          lead.change ? h("span", {}, h("span", { class: "caption muted" }, "Change"), h("b", { class: "bad" }, `${lead.change.pts > 0 ? "+" : ""}${lead.change.pts} pts · real`)) : null)),
      h("div", { class: "prod-alert-side" }, h("p", {}, "Read some of the failures. Real ones become tasks; ones the judge got wrong go into its calibration."),
        h("button", { type: "button", class: "btn primary", onclick: (e) => review(lead.id, e.currentTarget) }, "Send 20 to the review queue"), status)) : status,
    h("section", { "aria-label": "Every check", role: "table" },
      h("div", { class: "section-head" }, h("h2", {}, "Every check that runs on production"), h("span", { class: "caption muted" }, `Fail rate, last ${d.config.window_days} days against the ${d.config.baseline_days} before`)),
      h("div", { class: "prod-grid prod-head", role: "row" }, ...["Check", `Last ${d.config.window_days} days`, "Before", "Change", "Trend", "Status"].map((x) => h("span", { role: "columnheader" }, x))),
      ...d.checks.map(row),
      ...Object.entries(d.left_out).map(([j, why]) => h("div", { class: "prod-grid prod-row muted", role: "row" }, h("span", { role: "cell", class: "mono" }, j), h("span", { role: "cell" }, "not scored"), h("span", { role: "cell" }), h("span", { role: "cell" }), h("span", { role: "cell" }), h("span", { role: "cell" }, statusWord("none", why.startsWith("judge is stale") ? "Stale, left out" : "Left out")))),
      h("p", { class: "caption muted" }, "Outcome checks need a trial's end state, so they run in suites only. A judge counts here only while it is trusted, as in gates.")),
    h("p", { class: "caption muted prod-foot" }, `One summary a day in evals/monitor/, committed · each conversation's verdicts in the local transcript store · ${d.config.per_day} conversations a day, set by monitor.per_day`)));
}

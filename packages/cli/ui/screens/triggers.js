// litmustest dashboard: screens/triggers.js. Cover → AI paths (docs/stories/pr-evals.md, Epic 4): which files run the
// evals on a pull request and why, the proposal waiting in Pending changes, how often the filter misses and wastes,
// and the skipped pull requests a nightly drop points at, for a person to decide. Writes: POST /api/ci/detect and
// /api/ci/review, the same functions as `litmustest ci detect --apply` and `litmustest ci review`.
import { coverTabs, statusWord } from "../components.js";
import { num, term } from "../explainer.js";
import { $, api, h } from "../lib/dom.js";
import { stale, state } from "../lib/state.js";
import { refreshHealth } from "../shell.js";



export async function renderTriggers() {
  const seq = state.seq; const page = $("#page");
  const d = await api("/api/ci?detect=1"); if (stale(seq)) return;
  const status = h("span", { class: "status", "aria-live": "polite" });
  const rerender = () => renderTriggers();
  const t = d.triggers; const r = d.report; const det = d.detection ?? { paths: [], added: [] };
  const reasons = new Map((det.paths ?? []).map((p) => [p.path, p.reasons]));
  const listed = t.ai_paths.length ? t.ai_paths : [];
  const pendingCfg = (state.health?.pending ?? 0) > 0;

  async function propose(btn) {
    btn.disabled = true; status.className = "status"; status.textContent = "Saving the proposal…";
    try { const x = await api("/api/ci/detect", { method: "POST", body: JSON.stringify({ apply: true }) }); status.textContent = x.applied?.length ? `Added ${x.applied.length} path${x.applied.length === 1 ? "" : "s"} to litmustest.yaml as a pending change. Review and commit it in Pending changes.` : "Nothing to add."; status.className = "status good"; await refreshHealth(); rerender(); }
    catch (e) { status.textContent = `Not saved · ${e.body?.message ?? e.message}`; status.className = "status bad"; btn.disabled = false; }
  }
  async function decide(c, verdict, path) {
    const note = verdict === "miss" ? undefined : (prompt(`Why did #${c.pr} not change the AI's behaviour? (optional)`, "") ?? null);
    if (note === null) return;
    try { const x = await api("/api/ci/review", { method: "POST", body: JSON.stringify({ pr: c.pr, verdict, path, note: note || undefined, by: state.health?.annotator || undefined }) }); status.textContent = x.proposed ? `Recorded. ${x.proposed} is proposed for the AI paths as a pending change.` : "Recorded."; status.className = "status good"; await refreshHealth(); rerender(); }
    catch (e) { status.textContent = `Not saved · ${e.body?.message ?? e.message}`; status.className = "status bad"; }
  }

  const pathsTable = h("table", { class: "plain" },
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, term("ai_paths", "Path")), h("th", { scope: "col" }, "Why it is on the list"), h("th", { scope: "col" }, "State"))),
    h("tbody", {},
      ...listed.map((p) => h("tr", {}, h("td", { class: "mono" }, p), h("td", { class: "muted" }, (reasons.get(p) ?? ["Listed by a person"]).join("; ")), h("td", {}, statusWord("good", "Listed")))),
      ...(det.added ?? []).map((p) => h("tr", {}, h("td", { class: "mono" }, p), h("td", { class: "muted" }, (reasons.get(p) ?? []).join("; ")), h("td", {}, statusWord("warn", "Proposed"))))));

  const candidates = r.candidates ?? []; const open = candidates.filter((c) => !c.review); const done = candidates.filter((c) => c.review);
  const range = (ci) => (ci ? ` could be ${Math.round(ci.low)}–${Math.round(ci.high)}%` : "");
  // the decision first (design/mockups/next/CoverAiPaths.dc.html): a skipped pull request a nightly drop points at
  const missCard = (c) => h("section", { class: "miss-card", "aria-label": `Pull request ${c.pr}` },
    h("div", { class: "miss-head" }, h("span", { class: "mono", style: "font-weight:500;font-size:15px" }, `#${c.pr}`), h("span", { class: "muted" }, `skipped, then merged between ${c.runs[0]} and ${c.runs[1]}`)),
    h("p", {}, `${c.suites.map((x) => `${x.name} fell ${Math.abs(x.delta)} points (could be ${x.ci.low} to ${x.ci.high})`).join(" and ")} between those nightly runs, and this pull request touched no AI path.`),
    h("span", { style: "font-weight:600" }, "If it changed the agent, which file did it?"),
    h("div", { class: "miss-actions" }, ...c.files.slice(0, 12).map((f) => h("button", { type: "button", class: "btn mono", onclick: () => decide(c, "miss", f) }, f)), h("button", { type: "button", class: "btn quiet", onclick: () => decide(c, "not_miss") }, "It didn't change the agent")),
    h("p", { class: "caption muted" }, "Picking a file records a miss and proposes that file, not its folder, as an AI path. It lands in Pending changes for you to commit."));
  const heading = open.length ? "A skipped pull request may have changed the agent; decide before the filter is trusted"
    : !listed.length ? "No AI paths are set, so every pull request runs the evals"
    : r.trusted ? `${listed.length} files run the evals on a pull request, and the filter is trusted` : `${listed.length} file${listed.length === 1 ? "" : "s"} run the evals when a pull request touches ${listed.length === 1 ? "it" : "them"}`;
  const eyebrow = open.length ? statusWord("warn", `${open.length} to review`) : r.trusted ? statusWord("good", "Trusted") : statusWord("none", "Not trusted yet");

  page.replaceChildren(h("div", { class: "column" },
    coverTabs("triggers"),
    h("header", { class: "page-header" }, h("div", { class: "titles" },
      h("p", { class: "eyebrow-status" }, term("ai_paths", eyebrow), h("span", { "aria-hidden": "true" }, " · "), `last ${r.window_days} days: ${r.auto} pull requests ran by themselves, ${r.skipped} were skipped, ${r.requested} ran by request`),
      h("h1", { class: "home-heading" }, heading))),
    ...open.slice(0, 3).map(missCard),
    h("section", { "aria-label": "AI paths" }, h("div", { class: "section-head" }, h("h2", {}, term("ai_paths", "The list")), det.added?.length ? h("button", { type: "button", class: "btn", onclick: (e) => propose(e.currentTarget) }, `Propose ${det.added.length}${listed.length ? " more" : ""} from the code`) : null),
      listed.length || det.added?.length ? pathsTable : h("p", { class: "empty-quiet" }, "Nothing on the list and nothing detected. Add globs under ci.triggers.ai_paths in litmustest.yaml."),
      h("p", { class: "caption muted" }, "Any other pull request is skipped, says so on the pull request, and can be run with the evals:run label, a /litmustest run comment or the Actions button."),
      pendingCfg ? h("p", { class: "caption muted" }, "There are pending changes; a proposal waiting there shows in ", h("a", { href: "#/pending" }, "Pending changes"), ".") : null,
      status),
    h("section", { "aria-label": "How well the filter does" }, h("div", { class: "section-head" }, h("h2", {}, `How well the filter does, last ${r.window_days} days`)),
      h("div", { class: "filter-stats" },
        h("span", {}, h("span", { class: "caption muted" }, term("miss_rate", "Miss rate"), ` · target under ${r.target_miss_rate}%`), h("b", {}, r.miss_rate === null ? "–" : `${r.miss_rate}%`), h("span", { class: "muted" }, range(r.miss_rate_ci)), h("span", { class: "caption muted" }, `${r.misses} of ${r.skipped} skipped${open.length ? `, ${open.length} still to review` : ""}`)),
        h("span", {}, h("span", { class: "caption muted" }, term("waste_rate", "Waste rate"), " · reported only"), h("b", {}, r.waste_rate === null ? "–" : `${r.waste_rate}%`), h("span", { class: "muted" }, range(r.waste_rate_ci)), h("span", { class: "caption muted" }, `${r.waste} of ${r.compared} automatic runs changed nothing beyond noise`))),
      h("p", { class: "muted" }, r.trusted ? "The filter is trusted: its miss rate is under the target, every candidate is reviewed, and enough pull requests were skipped to tell." : `Not trusted yet: it needs at least 20 skipped pull requests, every candidate decided, and a miss rate under ${r.target_miss_rate}%.`)),
    done.length ? h("section", { "aria-label": "Decided" }, h("div", { class: "section-head" }, h("h2", {}, term("filter_miss", "Decided filter misses"))),
      h("ul", { class: "plain-list" }, ...done.map((c) => h("li", {}, h("span", { class: "mono" }, `#${c.pr}`), " ", statusWord(c.review.verdict === "miss" ? "bad" : "good", c.review.verdict === "miss" ? "Miss" : "Not a miss"), c.review.path ? h("span", { class: "mono muted" }, ` · added ${c.review.path}`) : null, h("span", { class: "muted" }, ` · ${c.review.by}`))))) : null));
}

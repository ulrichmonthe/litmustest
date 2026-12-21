// litmustest dashboard: screens/slices.js. Ship → Slices (docs/stories/next-design.md §6, design/mockups/next/Slices.dc.html):
// pass rates by persona, scenario, tag, suite and failure mode for the run pair on Ship, largest drop first.
import { coverTabs, marginBar, roundCi, statusWord } from "../components.js";
import { term } from "../explainer.js";
import { $, api, h } from "../lib/dom.js";
import { stale, state } from "../lib/state.js";

export const slicePage = { key: "" };
const enc = encodeURIComponent;

/** On Ship: a run pair, largest drop first. On Cover ({ cover: true }): the latest run alone, worst slice first. */
export async function renderSlices(aId, bId, o = {}) {
  const seq = state.seq; const page = $("#page");
  const { runs } = await api("/api/runs"); if (stale(seq)) return;
  if (!runs.length) { page.replaceChildren(h("div", { class: "column" }, h("h1", { class: "home-heading" }, "No runs yet"))); return; }
  const b = bId ?? runs[0].run_id, a = o.cover ? undefined : aId ?? runs.find((r) => r.run_id !== b)?.run_id;
  const d = await api(`/api/slices?b=${enc(b)}${a ? `&a=${enc(a)}` : ""}`); if (stale(seq)) return;
  const shown = d.slices.filter((s) => !slicePage.key || s.key === slicePage.key);
  const worst = d.slices.find((s) => s.change?.real && s.change.pts < 0);
  const seg = (k, label) => h("button", { type: "button", "aria-pressed": slicePage.key === k ? "true" : "false", onclick: () => { slicePage.key = k; renderSlices(a, b, o); } }, label);
  const change = (s) => !s.change ? h("span", { class: "muted" }, s.too_few ? "" : "not compared") : h("span", { class: s.change.real && s.change.pts < 0 ? "bad" : "muted" }, `${s.change.pts > 0 ? "+" : ""}${s.change.pts} pts (${s.change.ci.low} to ${s.change.ci.high}) · `, term("slice", s.change.real ? "real" : "noise"));
  const row = (s) => h("div", { class: `slice-grid slice-row${s.too_few ? " muted" : ""}`, role: "row" },
    h("span", { role: "cell", class: "slice-name" }, h("span", {}, `${s.key}: `, h("span", { class: "mono" }, s.value)), h("span", { class: "caption muted" }, `${s.tasks.length} task${s.tasks.length === 1 ? "" : "s"}`)),
    h("span", { role: "cell" }, String(s.trials)),
    h("span", { role: "cell" }, s.too_few ? "" : [h("b", {}, `${s.rate}%`), " ", h("span", { class: "caption muted" }, `${Math.round(s.ci.low)}–${Math.round(s.ci.high)}`)]),
    h("span", { role: "cell" }, s.too_few ? h("span", { class: "caption" }, "Too few trials to tell") : marginBar({ rate: s.rate, ci: roundCi(s.ci), min: null, label: `${s.label}: ${s.rate}%, could be ${Math.round(s.ci.low)} to ${Math.round(s.ci.high)}%` })),
    h("span", { role: "cell" }, s.too_few ? h("span", { class: "caption" }, "Not ranked") : change(s)));
  page.replaceChildren(h("div", { class: "column ship" },
    o.cover ? coverTabs("slices", h("span", { class: "mono muted" }, b)) : h("div", { class: "ship-toolbar" }, h("nav", { class: "tabs", "aria-label": "Ship sections" }, h("a", { href: a ? `#/ship/${enc(a)}/${enc(b)}` : "#/ship" }, "What changed"), h("a", { href: "#", "aria-current": "page" }, "Slices"), h("a", { href: `#/library/runs/${enc(b)}` }, "All trials")),
      h("span", { class: "mono muted" }, a ? `${b} vs ${a}` : b)),
    h("div", { class: "ship-title" },
      h("p", { class: "eyebrow-status" }, ...(a ? [worst ? statusWord("bad", "A slice fell") : statusWord("good", "No slice fell beyond noise"), h("span", { "aria-hidden": "true" }, " · ")] : []), a ? `${d.compared} slices compared; a change is real only after correcting for that many` : o.cover ? "The latest run, worst slice first" : "No earlier run to compare with"),
      h("h1", { class: "home-heading" }, worst ? `${worst.label} fell ${Math.abs(worst.change.pts)} points` : a ? "No slice moved beyond what chance explains" : "The worst slices of this run")),
    h("div", { class: "seg", role: "group", "aria-label": "Slice by" }, seg("", "Everything"), ...d.keys.map((k) => seg(k, k[0].toUpperCase() + k.slice(1)))),
    h("section", { class: "slices", role: "table", "aria-label": "Slices" },
      h("div", { class: "slice-grid slice-head", role: "row" }, ...[term("slice", "Slice"), "Trials", "Pass rate", "Range", "Change"].map((x) => h("span", { role: "columnheader" }, x))),
      ...shown.map(row)),
    h("p", { class: "caption muted" }, "Slices come from fields you already have: task inputs and their traces' metadata, tags, suites and failure modes. A key becomes a slice when it has 2 to 12 values; a change is tested on slices of three tasks or more.")));
}

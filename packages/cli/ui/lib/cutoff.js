// A score judge's rates at a cutoff (docs/stories/next-design.md §4). Pure, so the dashboard and the tests share it.
const pct = (k, n) => (n ? Math.round((100 * k) / n) : 0);
/** Wilson interval in whole percents, so every rate on this card carries its range. */
function wil(k, n) { if (!n) return "–"; const z = 1.96, p = k / n, d = 1 + (z * z) / n, c = (p + (z * z) / (2 * n)) / d, m = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d; return `${Math.round(100 * Math.max(0, c - m))}–${Math.round(100 * Math.min(1, c + m))}%`; }
/** At a cutoff and band: real failures caught, good conversations passed, and the share sent to a person as Unsure. */
export function ratesAt(scores, cutoff, band) {
  const v = (x) => (Math.abs(x.score - cutoff) < band ? "Unknown" : x.score >= cutoff ? "Fail" : "Pass");
  const fails = scores.filter((x) => x.human === "Fail" && v(x) !== "Unknown"), passes = scores.filter((x) => x.human === "Pass" && v(x) !== "Unknown");
  const tp = fails.filter((x) => v(x) === "Fail").length, tn = passes.filter((x) => v(x) === "Pass").length;
  return { tp, fn: fails.length - tp, tn, fp: passes.length - tn, tpr: pct(tp, fails.length), tprCi: wil(tp, fails.length), tnr: pct(tn, passes.length), tnrCi: wil(tn, passes.length), unsure: pct(scores.filter((x) => v(x) === "Unknown").length, scores.length) };
}

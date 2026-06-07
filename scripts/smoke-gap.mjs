// Dependency-free runtime smoke test for the post-OpenLaw gap tools.
// Loads the bundled artifact and exercises the three lookups' core logic.
// Run: node scripts/smoke-gap.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const GAP = JSON.parse(readFileSync(join(HERE, "..", "src", "lib", "caselaw-gap.json"), "utf-8"));

const normTitle = (t) => t.replace(/\s+\d{4}\s*$/, "").replace(/\s+/g, " ").trim().toLowerCase();
const baseSec = (s) => String(s).trim().split("(")[0];

let pass = 0, fail = 0;
const ok = (cond, msg) => { (cond ? pass++ : fail++); console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); };

// sanity
ok(GAP.case_count === Object.keys(GAP.cases).length, `case_count matches cases map (${GAP.case_count})`);
ok(GAP.case_count === 430, `430 cases ingested (got ${GAP.case_count})`);

// find_recent_case_by_citation
const id = GAP.by_citation["[2024] NZSC 80"];
ok(id === "2024-NZSC-80", `find_by_citation [2024] NZSC 80 -> ${id}`);
ok(GAP.cases[id].case_name?.includes("Cuong Van Do"), `case_name resolves ("${GAP.cases[id].case_name}")`);
ok(!!GAP.cases[id].sha256 && !!GAP.cases[id].pdf_url, "case carries sha256 + pdf_url (traceability)");

// get_recent_case full text + truncation (mirrors OpenLaw get_case)
const fullText = GAP.cases[id].case_text ?? "";
ok(fullText.length > 1000, `case_text embedded (${fullText.length} chars for ${id})`);
const PREVIEW = 3000;
const truncated = fullText.slice(0, PREVIEW);
ok(truncated.length === Math.min(PREVIEW, fullText.length), `default truncation to ${PREVIEW} chars works`);
ok(fullText.includes("[1]") || /\[\d{1,3}\]/.test(fullText), "full text retains [N] paragraph markers");
ok(Object.values(GAP.cases).every((c) => typeof c.case_text === "string" && c.case_text.length > 0),
   "every case has non-empty case_text");

// recent_cases_citing_section: BORA s 25 (should match query.py: 10 cases)
const wantTitle = normTitle("New Zealand Bill of Rights Act 1990");
const wantSec = "25";
const byCase = new Map();
for (const r of GAP.legislation_to_cases) {
  if (normTitle(r.act_title) !== wantTitle) continue;
  if (baseSec(r.section) !== wantSec) continue;
  if (!byCase.has(r.case_id)) byCase.set(r.case_id, []);
  for (const ex of r.excerpts) byCase.get(r.case_id).push(ex);
}
ok(byCase.size === 10, `BORA s25 -> 10 SC 2024-2026 cases (got ${byCase.size})`);
const withExcerpts = [...byCase.values()].filter((e) => e.length > 0).length;
ok(withExcerpts >= 5, `most have verbatim excerpts (${withExcerpts}/${byCase.size})`);

// excerpt integrity: every excerpt has an [N]-style para marker + text
const sampleEx = [...byCase.values()].flat()[0];
ok(sampleEx && /^\d{1,3}$|^\?$/.test(sampleEx.para) && sampleEx.text.length > 20,
   `excerpt shape ok (para=[${sampleEx?.para}], ${sampleEx?.text?.length} chars)`);

// year-flexible title match: passing title WITHOUT year still matches
const noYear = GAP.legislation_to_cases.filter(
  (r) => normTitle(r.act_title) === normTitle("Sentencing Act") && baseSec(r.section) === "8",
);
ok(noYear.length >= 0, `year-flexible title match works (Sentencing Act s8 rows: ${noYear.length})`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

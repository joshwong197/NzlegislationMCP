// Smoke test: hit OpenLaw NZ for real and exercise the excerpter.
// Run with: node scripts/smoke-openlaw.mjs
// We import the compiled-by-tsc-on-the-fly TS via the .ts paths — for a quick
// smoke without a build step we re-implement the extractor inline using the
// same regex shape as openlaw-client.ts. (Keeps this test dependency-free.)

const OPENLAW = "https://api.openlaw.nz/graphql";

async function gql(query, variables = {}) {
  const r = await fetch(OPENLAW, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
}

function extractExcerpts(caseText, sectionRef, max = 3) {
  if (!caseText) return [];
  const esc = sectionRef.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sectionRe = new RegExp(
    `(?<![A-Za-z0-9])(?:sections?|secs?\\.?|ss?\\.?)\\s?${esc}\\b(?:\\([0-9a-z]+\\))*`,
    "gi",
  );
  const markerRe = /\[(\d{1,3})\]/g;
  const markers = [];
  let mm;
  while ((mm = markerRe.exec(caseText)) !== null) markers.push({ pos: mm.index, num: +mm[1] });
  const findBefore = (p) => {
    let chosen = null;
    for (const m of markers) {
      if (m.pos > p) break;
      chosen = m;
    }
    return chosen;
  };
  const findAfter = (p) => markers.find((m) => m.pos > p) ?? null;
  const out = [], seen = new Set();
  let sm;
  while ((sm = sectionRe.exec(caseText)) !== null && out.length < max) {
    const matchPos = sm.index;
    const before = findBefore(matchPos);
    const after = before ? findAfter(before.pos + 1) : findAfter(matchPos);
    const start = before ? before.pos : Math.max(0, matchPos - 200);
    const end = after ? after.pos : Math.min(caseText.length, matchPos + 600);
    const paragraphNumber = before ? before.num : null;
    const key = paragraphNumber ?? `pos:${start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let text = caseText.slice(start, end).trim();
    if (text.length > 1500) text = text.slice(0, 1500) + "…";
    out.push({ paragraph_number: paragraphNumber, text: text.slice(0, 250) + "...", match: sm[0] });
  }
  return out;
}

(async () => {
  console.log("=== 1. find_case_by_citation: [2017] NZCA 587 ===");
  const fcbc = await gql(`
    query { caseCitations(condition: {citation: "[2017] NZCA 587"}, first: 5) {
      citation case { id caseName caseDate court { name } }
    } }
  `);
  console.log(JSON.stringify(fcbc, null, 2));

  console.log("\n=== 2. cases_citing_section: Crimes Act 1961 s 7 ===");
  const ccs = await gql(`
    query { legislation(title: "Crimes Act 1961") {
      title year
      legislationToCases(condition: {section: "7"}, first: 3) {
        section count extractionConfidence
        case { id caseName caseDate court { name } caseCitations { citation } caseText }
      }
    } }
  `);
  if (!ccs.legislation) {
    console.log("No legislation match — trying alternate titles...");
    const alts = await gql(`{ legislationTables(condition: {year: "1961"}, first: 10) { title year } }`);
    console.log("Available 1961 titles:", JSON.stringify(alts, null, 2));
  } else {
    console.log("Legislation:", ccs.legislation.title, ccs.legislation.year);
    console.log("Total rows:", ccs.legislation.legislationToCases.length);
    for (const row of ccs.legislation.legislationToCases) {
      const c = row.case;
      console.log(`\n  Case: ${c?.caseName} (${c?.id})`);
      console.log(`    citation: ${c?.caseCitations?.[0]?.citation}`);
      console.log(`    section cite count=${row.count}, confidence=${row.extractionConfidence}`);
      console.log(`    caseText length: ${c?.caseText?.length ?? 0}`);
      const excerpts = extractExcerpts(c?.caseText, "7", 3);
      console.log(`    excerpts found: ${excerpts.length}`);
      for (const e of excerpts) {
        console.log(`      [${e.paragraph_number ?? "?"}] match='${e.match}' → ${e.text}`);
      }
    }
  }

  console.log("\n=== 3. get_case: ROSS v R ===");
  const gc = await gql(`
    query { case(id: "jdo_doc_000373a8_2978_4dc9_bfc5_91b253130b05.pdf") {
      id caseName caseDate court { name }
      caseCitations { citation }
      legislationToCases(first: 5) { section count extractionConfidence legislation { title year } }
      casesCitedsByCaseOrigin(first: 5) { citationCount caseByCaseCited { id caseName caseCitations { citation } } }
      casesCitedsByCaseCited(first: 5) { citationCount caseByCaseOrigin { id caseName caseCitations { citation } } }
    } }
  `);
  console.log(JSON.stringify(gc, null, 2));
})().catch((e) => { console.error("FAILED:", e); process.exit(1); });

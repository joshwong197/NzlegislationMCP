// MCP tool handlers for the post-OpenLaw caselaw GAP: NZ Supreme Court judgments
// 2024-2026, ingested directly from the official courtsofnz.govt.nz PDFs (judgments
// carry no copyright). OpenLaw's corpus stops in early 2023, so these tools fill the
// gap. They run entirely off a bundled, pre-computed JSON artifact (caselaw-gap.json)
// — no network, no DB.
//
// Three tools, deliberately PARALLEL to (not merged with) the OpenLaw tools so the
// validated OpenLaw behaviour is untouched:
//
//   - find_recent_case_by_citation(citation)              — lookup by neutral citation
//   - get_recent_case(case_id)                            — full record + cites/cited-by
//   - recent_cases_citing_section(legislation_title,      — cases citing a statute
//                                 section)                  section, with [N] excerpts
//
// Every result is traceable to the official source: pdf_url + sha256 + the [N]
// paragraph marker inside each excerpt. Nothing is paraphrased.

import { z } from "zod";
import gap from "./caselaw-gap.json";

type ToolResult = { content: { type: "text"; text: string }[] };
const textResult = (text: string): ToolResult => ({ content: [{ type: "text", text }] });

const DEFAULT_CASE_TEXT_PREVIEW_CHARS = 3000; // mirrors OpenLaw get_case

// ---- artifact types ----
interface GapCase {
  citation: string | null;
  case_name: string | null;
  date: string | null;
  court: string | null;
  pdf_url: string | null;
  sha256: string | null;
  pages: number | null;
  case_text: string;
}
interface GapLegRow {
  case_id: string;
  citation: string | null;
  act_title: string;
  act_year: string;
  section: string;
  count: number;
  excerpts: { para: string; text: string }[];
}
interface GapCiteRow {
  case_origin: string;
  case_cited: string;
  count: number;
}
interface GapArtifact {
  generated_for: string;
  court: string;
  year_range: [number, number];
  case_count: number;
  source: string;
  cases: Record<string, GapCase>;
  by_citation: Record<string, string>;
  legislation_to_cases: GapLegRow[];
  cases_cited: GapCiteRow[];
}
const GAP = gap as unknown as GapArtifact;

// ---- shared payloads (carry the rules with the data, like the OpenLaw tools) ----
const GAP_META = {
  source: "courtsofnz.govt.nz",
  coverage:
    "NZ Supreme Court judgments 2024-2026 (the gap after OpenLaw's ~2023 cutoff). Senior courts only; not District/High Court.",
  data_currency:
    "These are the post-2023 Supreme Court judgments OpenLaw does NOT have. For caselaw up to 2023, use the OpenLaw tools (get_case / cases_citing_section / find_case_by_citation). For older or non-Supreme-Court cases, this tool will return nothing — say so rather than inferring.",
  attribution:
    "Judgments sourced from the official Courts of New Zealand website (courtsofnz.govt.nz). NZ court judgments are not subject to copyright. Every record carries the source pdf_url and a sha256 of the original PDF.",
};

const GAP_SKILL_REMINDER = {
  no_uncalled_cases:
    "Do not name or cite any case unless it appears in the data above with a case_id from this tool call. Never produce a citation from training knowledge.",
  verbatim_holdings:
    "Quote directly from excerpts[].text, including the [N] paragraph marker. Do not paraphrase what the court held. If no excerpt covers the question, refuse rather than confabulate.",
  no_polarity:
    "The data records THAT a case cites a section or another case. It does NOT record followed/distinguished/overruled/approved. Do not characterise the relationship beyond 'cited'.",
  traceability:
    "Every result has a pdf_url (official courtsofnz source) and a sha256 of that PDF. The excerpt's [N] marker locates the exact paragraph. Surface the citation + pdf_url so the user can verify.",
  extraction_note:
    "Links and excerpts are derived by a deterministic parser from the official PDF text (no AI). Treat them as parser-derived, like OpenLaw's.",
};

// normalise an Act title for matching: drop a trailing 4-digit year, casefold, squeeze spaces
function normTitle(t: string): string {
  return t.replace(/\s+\d{4}\s*$/, "").replace(/\s+/g, " ").trim().toLowerCase();
}
function baseSection(s: string | number): string {
  return String(s).trim().split("(")[0];
}
function caseHeader(case_id: string) {
  const c = GAP.cases[case_id];
  return c
    ? {
        case_id,
        citation: c.citation,
        case_name: c.case_name,
        date: c.date,
        court: c.court,
        pdf_url: c.pdf_url,
        sha256: c.sha256,
      }
    : { case_id, citation: null, case_name: null, date: null, court: null, pdf_url: null, sha256: null };
}

// ---------------------------------------------------------------------------
// find_recent_case_by_citation
// ---------------------------------------------------------------------------
export const findRecentCaseByCitationSchema = {
  citation: z
    .string()
    .min(1)
    .describe("Neutral citation string, e.g. '[2025] NZSC 50'. Supreme Court 2024-2026 only. Exact match."),
};

export async function findRecentCaseByCitation(args: { citation: string }): Promise<ToolResult> {
  const cite = args.citation.trim().replace(/\s+/g, " ");
  const id = GAP.by_citation[cite];
  const result = {
    query_citation: args.citation,
    total_matches: id ? 1 : 0,
    matches: id ? [caseHeader(id)] : [],
    _meta: GAP_META,
    _skill_reminder: GAP_SKILL_REMINDER,
    _note: id
      ? "Found. Use get_recent_case with the case_id for the full record."
      : `No Supreme Court 2024-2026 judgment with citation '${args.citation}'. It may be pre-2024 (try the OpenLaw find_case_by_citation), a different court, or suppressed. Do NOT fall back on training data.`,
  };
  return textResult(JSON.stringify(result, null, 2));
}

// ---------------------------------------------------------------------------
// get_recent_case
// ---------------------------------------------------------------------------
export const getRecentCaseSchema = {
  case_id: z
    .string()
    .min(1)
    .describe("Case id like '2025-NZSC-50' (from recent_cases_citing_section or find_recent_case_by_citation)."),
  include_full_text: z
    .boolean()
    .optional()
    .describe(
      `If true, returns the full judgment text. Default false — returns the first ~${DEFAULT_CASE_TEXT_PREVIEW_CHARS} characters plus the total length. Judgments can be 200KB+; only request full text when essential.`,
    ),
};

export async function getRecentCase(args: { case_id: string; include_full_text?: boolean }): Promise<ToolResult> {
  const c = GAP.cases[args.case_id];
  if (!c) {
    return textResult(
      JSON.stringify(
        {
          error: `No Supreme Court 2024-2026 judgment with id '${args.case_id}'.`,
          _meta: GAP_META,
        },
        null,
        2,
      ),
    );
  }
  const own = c.citation;
  const fullText = c.case_text ?? "";
  const includeFull = args.include_full_text === true;
  const caseTextOut = includeFull ? fullText : fullText.slice(0, DEFAULT_CASE_TEXT_PREVIEW_CHARS);
  const legislation = GAP.legislation_to_cases
    .filter((r) => r.case_id === args.case_id)
    .map((r) => ({
      legislation_title: `${r.act_title} ${r.act_year}`,
      section: r.section,
      count: r.count,
    }));
  const cites = [...new Set(GAP.cases_cited.filter((r) => r.case_origin === own).map((r) => r.case_cited))].sort();
  const citedBy = [...new Set(GAP.cases_cited.filter((r) => r.case_cited === own).map((r) => r.case_origin))].sort();
  const result = {
    ...caseHeader(args.case_id),
    pages: c.pages,
    case_text: caseTextOut,
    case_text_total_length: fullText.length,
    case_text_is_truncated: !includeFull && fullText.length > DEFAULT_CASE_TEXT_PREVIEW_CHARS,
    legislation_references: legislation,
    cites,
    cited_by: citedBy,
    _meta: GAP_META,
    _skill_reminder: GAP_SKILL_REMINDER,
    _note:
      "cited_by only covers other Supreme Court 2024-2026 judgments in this corpus; pre-2024 or other-court treatment is not captured here.",
  };
  return textResult(JSON.stringify(result, null, 2));
}

// ---------------------------------------------------------------------------
// recent_cases_citing_section
// ---------------------------------------------------------------------------
export const recentCasesCitingSectionSchema = {
  legislation_title: z
    .string()
    .min(1)
    .describe("Act title, e.g. 'Sentencing Act 2002' or 'New Zealand Bill of Rights Act 1990'. Year optional; case-insensitive."),
  section: z
    .union([z.string(), z.number()])
    .describe("Section number, e.g. '7' or 25 or '74(2)(a)'. Subsection suffixes are matched at the base-number level."),
  limit: z.number().int().min(1).max(50).optional().describe("Max cases to return. Default 20."),
};

export async function recentCasesCitingSection(args: {
  legislation_title: string;
  section: string | number;
  limit?: number;
}): Promise<ToolResult> {
  const wantTitle = normTitle(args.legislation_title);
  const wantSec = baseSection(args.section);
  const limit = args.limit ?? 20;

  const byCase = new Map<
    string,
    { sections: Set<string>; excerpts: { para: string; text: string }[] }
  >();
  for (const r of GAP.legislation_to_cases) {
    if (normTitle(r.act_title) !== wantTitle) continue;
    if (baseSection(r.section) !== wantSec) continue;
    const entry = byCase.get(r.case_id) ?? { sections: new Set<string>(), excerpts: [] };
    entry.sections.add(r.section);
    for (const ex of r.excerpts) {
      if (!entry.excerpts.some((e) => e.para === ex.para && e.text === ex.text)) entry.excerpts.push(ex);
    }
    byCase.set(r.case_id, entry);
  }

  const cases = [...byCase.entries()]
    .map(([case_id, v]) => ({
      ...caseHeader(case_id),
      sections: [...v.sections].sort(),
      excerpts: v.excerpts.slice(0, 3),
      excerpts_unavailable: v.excerpts.length === 0,
    }))
    .sort((a, b) => (a.citation ?? "").localeCompare(b.citation ?? ""))
    .slice(0, limit);

  const result = {
    legislation_title: args.legislation_title,
    section: wantSec,
    total_cases_returned: cases.length,
    cases,
    _meta: GAP_META,
    _skill_reminder: GAP_SKILL_REMINDER,
    _note:
      cases.length === 0
        ? `No Supreme Court 2024-2026 judgment in this corpus cites s${wantSec} of '${args.legislation_title}'. For pre-2024 caselaw use the OpenLaw cases_citing_section tool. Report this absence rather than inferring.`
        : `Returned ${cases.length} Supreme Court 2024-2026 case(s) citing s${wantSec}. Quote from excerpts[].text with the [N] marker. For pre-2024 cases, also call the OpenLaw cases_citing_section tool.`,
  };
  return textResult(JSON.stringify(result, null, 2));
}

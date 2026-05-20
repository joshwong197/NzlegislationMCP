// MCP tool handlers for OpenLaw NZ caselaw.
//
// Three tools are exposed:
//
//   - get_case(case_id, include_full_text?)         — fetch a single case
//   - cases_citing_section(legislation_title,       — find cases that cite a
//                          section)                   specific statute section,
//                                                     with paragraph excerpts
//   - find_case_by_citation(citation)               — look up a case by its
//                                                     neutral citation string
//
// A fourth tool (search_cases / full-text search) is deliberately omitted:
// OpenLaw's search-related mutations (getSearchResults, fCaseText) currently
// error out upstream. Entry points are: legislation → cases_citing_section,
// or paste-a-citation → find_case_by_citation.

import { z } from "zod";
import {
  cleanLegislationYear,
  extractParagraphExcerpts,
  OpenLawCaseFull,
  OpenLawCaseSummary,
  OPENLAW_SKILL_REMINDER,
  openlawMeta,
  openlawQuery,
  OpenLawError,
  pickBestCitation,
} from "./openlaw-client";

type ToolResult = { content: { type: "text"; text: string }[] };
const textResult = (text: string): ToolResult => ({ content: [{ type: "text", text }] });

const DEFAULT_CASE_TEXT_PREVIEW_CHARS = 3000;
const MAX_EXCERPTS_PER_CASE = 3;

// ---------------------------------------------------------------------------
// Shared formatters
// ---------------------------------------------------------------------------

function formatCaseHeader(c: OpenLawCaseSummary): {
  case_id: string;
  case_name: string | null;
  case_date: string | null;
  court: string | null;
  citation: string | null;
  citation_is_fallback: boolean;
} {
  const { citation, isFallback } = pickBestCitation(c.caseCitations, c.caseName);
  return {
    case_id: c.id,
    case_name: c.caseName,
    case_date: c.caseDate,
    court: c.court?.name ?? null,
    citation,
    citation_is_fallback: isFallback,
  };
}

// ---------------------------------------------------------------------------
// get_case
// ---------------------------------------------------------------------------

export const getCaseSchema = {
  case_id: z
    .string()
    .min(1)
    .describe("OpenLaw case id (looks like 'jdo_doc_<uuid>.pdf'). Obtain from cases_citing_section or find_case_by_citation."),
  include_full_text: z
    .boolean()
    .optional()
    .describe(
      `If true, returns the full caseText. Default false — returns the first ~${DEFAULT_CASE_TEXT_PREVIEW_CHARS} characters plus the total length. Long judgments can be 200KB+; only request full text when essential.`,
    ),
};

const GET_CASE_QUERY = /* GraphQL */ `
  query GetCase($id: String!) {
    case(id: $id) {
      id
      caseName
      caseDate
      isValid
      location
      parsersVersion
      lastModified
      court { name }
      caseCitations { citation }
      legislationToCases(first: 50) {
        section
        count
        extractionConfidence
        legislation { title year }
      }
      casesCitedsByCaseOrigin(first: 30) {
        citationCount
        caseByCaseCited { id caseName caseDate caseCitations { citation } }
      }
      casesCitedsByCaseCited(first: 30) {
        citationCount
        caseByCaseOrigin { id caseName caseDate caseCitations { citation } }
      }
      caseText
    }
  }
`;

export async function getCase(args: {
  case_id: string;
  include_full_text?: boolean;
}): Promise<ToolResult> {
  try {
    const data = await openlawQuery<{ case: OpenLawCaseFull | null }>(GET_CASE_QUERY, {
      id: args.case_id,
    });
    const c = data.case;
    if (!c) {
      return textResult(
        JSON.stringify(
          {
            error: `No case found with id '${args.case_id}'.`,
            _meta: openlawMeta(),
          },
          null,
          2,
        ),
      );
    }
    if (c.isValid === false) {
      return textResult(
        JSON.stringify(
          {
            error: `Case '${args.case_id}' is flagged as invalid in the OpenLaw corpus and is not returned.`,
            _meta: openlawMeta(),
          },
          null,
          2,
        ),
      );
    }

    const fullText = c.caseText ?? "";
    const includeFull = args.include_full_text === true;
    const caseTextOut = includeFull
      ? fullText
      : fullText.slice(0, DEFAULT_CASE_TEXT_PREVIEW_CHARS);

    const legRefs = (c.legislationToCases ?? [])
      .filter((l) => !!l.legislation?.title)
      .map((l) => ({
        legislation_title: l.legislation!.title,
        legislation_year: cleanLegislationYear(l.legislation!.year),
        section: l.section,
        count: l.count,
        extraction_confidence: l.extractionConfidence,
      }));

    const cites = (c.casesCitedsByCaseOrigin ?? [])
      .filter((x) => !!x.caseByCaseCited)
      .map((x) => ({
        ...formatCaseHeader(x.caseByCaseCited!),
        citation_count_in_this_case: x.citationCount,
      }));

    const citedBy = (c.casesCitedsByCaseCited ?? [])
      .filter((x) => !!x.caseByCaseOrigin)
      .map((x) => ({
        ...formatCaseHeader(x.caseByCaseOrigin!),
        citation_count_in_the_citing_case: x.citationCount,
      }));

    const result = {
      ...formatCaseHeader(c),
      location: c.location ?? null,
      parsers_version: c.parsersVersion ?? null,
      last_modified: c.lastModified ?? null,
      case_text: caseTextOut,
      case_text_total_length: fullText.length,
      case_text_is_truncated: !includeFull && fullText.length > DEFAULT_CASE_TEXT_PREVIEW_CHARS,
      legislation_references: legRefs,
      cites: cites,
      cited_by: citedBy,
      _meta: openlawMeta(c.id),
      _skill_reminder: OPENLAW_SKILL_REMINDER,
    };
    return textResult(JSON.stringify(result, null, 2));
  } catch (err) {
    if (err instanceof OpenLawError) return textResult(`Error: ${err.message}`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// cases_citing_section
// ---------------------------------------------------------------------------

export const casesCitingSectionSchema = {
  legislation_title: z
    .string()
    .min(1)
    .describe(
      "The Act title as it appears in OpenLaw's legislation table, e.g. 'Privacy Act 2020' or 'Crimes Act 1961'. Title match is exact; if you're unsure, search legislation first and use the canonical title.",
    ),
  section: z
    .union([z.string(), z.number()])
    .describe("The section number (e.g. '12' or 12). Subsection suffixes are stripped server-side."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .describe("Maximum number of cases to return. Default 20."),
};

const CASES_CITING_SECTION_QUERY = /* GraphQL */ `
  query CasesCitingSection($title: String!, $section: String!, $first: Int!) {
    legislation(title: $title) {
      title
      year
      legislationToCases(condition: { section: $section }, first: $first) {
        section
        count
        extractionConfidence
        case {
          id
          caseName
          caseDate
          isValid
          court { name }
          caseCitations { citation }
          caseText
        }
      }
    }
  }
`;

export async function casesCitingSection(args: {
  legislation_title: string;
  section: string | number;
  limit?: number;
}): Promise<ToolResult> {
  const section = String(args.section).trim();
  const limit = args.limit ?? 20;
  try {
    const data = await openlawQuery<{
      legislation: {
        title: string | null;
        year: string | null;
        legislationToCases: {
          section: string | null;
          count: number | string | null;
          extractionConfidence: number | null;
          case: (OpenLawCaseSummary & { caseText?: string | null }) | null;
        }[];
      } | null;
    }>(CASES_CITING_SECTION_QUERY, {
      title: args.legislation_title,
      section,
      first: limit,
    });

    const leg = data.legislation;
    if (!leg) {
      return textResult(
        JSON.stringify(
          {
            error: `No legislation in the OpenLaw corpus matches title '${args.legislation_title}'.`,
            hint: "OpenLaw's legislation table uses an exact title match. Try the canonical title as it appears on legislation.govt.nz (e.g. 'Privacy Act 2020').",
            _meta: openlawMeta(),
          },
          null,
          2,
        ),
      );
    }

    const cases = (leg.legislationToCases ?? [])
      .filter((row) => row.case && row.case.isValid !== false)
      .map((row) => {
        const c = row.case!;
        const excerpts = extractParagraphExcerpts(
          c.caseText ?? "",
          section,
          MAX_EXCERPTS_PER_CASE,
        );
        return {
          ...formatCaseHeader(c),
          section: row.section,
          citation_count_in_case: row.count,
          extraction_confidence: row.extractionConfidence,
          excerpts,
          excerpts_unavailable: excerpts.length === 0,
        };
      });

    const result = {
      legislation_title: leg.title,
      legislation_year: cleanLegislationYear(leg.year),
      section,
      total_cases_returned: cases.length,
      cases,
      _meta: openlawMeta(),
      _skill_reminder: OPENLAW_SKILL_REMINDER,
      _note:
        cases.length === 0
          ? `No cases in the OpenLaw corpus cite section ${section} of '${leg.title}'. Honestly report this absence rather than inferring from training data.`
          : `Returned ${cases.length} case(s) citing s${section} of '${leg.title}'. Use the excerpts (with their [N] paragraph markers) as the verbatim source for any judicial interpretation.`,
    };
    return textResult(JSON.stringify(result, null, 2));
  } catch (err) {
    if (err instanceof OpenLawError) return textResult(`Error: ${err.message}`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// find_case_by_citation
// ---------------------------------------------------------------------------

export const findCaseByCitationSchema = {
  citation: z
    .string()
    .min(1)
    .describe(
      "Neutral citation as a string, e.g. '[2017] NZCA 587' or '[2020] NZSC 123'. Match is exact against OpenLaw's stored citations.",
    ),
};

const FIND_CASE_BY_CITATION_QUERY = /* GraphQL */ `
  query FindCaseByCitation($citation: String!) {
    caseCitations(condition: { citation: $citation }, first: 10) {
      citation
      case {
        id
        caseName
        caseDate
        isValid
        court { name }
        caseCitations { citation }
      }
    }
  }
`;

export async function findCaseByCitation(args: { citation: string }): Promise<ToolResult> {
  try {
    const data = await openlawQuery<{
      caseCitations: {
        citation: string | null;
        case: OpenLawCaseSummary | null;
      }[];
    }>(FIND_CASE_BY_CITATION_QUERY, { citation: args.citation.trim() });

    const matches = (data.caseCitations ?? [])
      .filter((row) => row.case && row.case.isValid !== false)
      .map((row) => formatCaseHeader(row.case!));

    const result = {
      query_citation: args.citation,
      total_matches: matches.length,
      matches,
      _meta: openlawMeta(),
      _skill_reminder: OPENLAW_SKILL_REMINDER,
      _note:
        matches.length === 0
          ? `No case in the OpenLaw corpus has citation '${args.citation}'. Either the citation isn't in OpenLaw (corpus is current to 2023) or the format differs slightly. Do NOT fall back on training data.`
          : `Found ${matches.length} match(es). Use get_case with the case_id to retrieve the full case.`,
    };
    return textResult(JSON.stringify(result, null, 2));
  } catch (err) {
    if (err instanceof OpenLawError) return textResult(`Error: ${err.message}`);
    throw err;
  }
}

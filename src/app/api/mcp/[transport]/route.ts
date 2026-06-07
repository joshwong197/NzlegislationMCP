import { createMcpHandler } from "mcp-handler";
import { checkBearer, unauthorizedResponse } from "@/lib/auth";
import { runWithApiKey } from "@/lib/request-context";
import { SKILL_INSTRUCTIONS } from "@/lib/skill-instructions";
import {
  searchLegislation, searchLegislationSchema,
  getWorkVersions, getWorkVersionsSchema,
  getVersionDetails, getVersionDetailsSchema,
  searchLegislationRss, searchLegislationRssSchema,
  getLegislationContent, getLegislationContentSchema,
} from "@/lib/tools";
import {
  getCase, getCaseSchema,
  casesCitingSection, casesCitingSectionSchema,
  findCaseByCitation, findCaseByCitationSchema,
} from "@/lib/openlaw-tools";
import {
  getRecentCase, getRecentCaseSchema,
  recentCasesCitingSection, recentCasesCitingSectionSchema,
  findRecentCaseByCitation, findRecentCaseByCitationSchema,
} from "@/lib/gap-tools";

const handler = createMcpHandler(
  (server) => {
    server.tool(
      "search_legislation",
      "Search New Zealand legislation. Mirrors the legislation.govt.nz site search. " +
        "Supports ElasticSearch simple query string syntax (stemming on by default; quote terms to disable). " +
        "Filter by legislation type, status, administering agency, etc. Results are paginated.",
      searchLegislationSchema,
      searchLegislation,
    );

    server.tool(
      "get_work_versions",
      "List all versions of a specific piece of NZ legislation. Pass a work_id from search_legislation " +
        "results (e.g. 'act_public_2020_031').",
      getWorkVersionsSchema,
      getWorkVersions,
    );

    server.tool(
      "get_version_details",
      "Get details and format links for a specific version of NZ legislation. " +
        "Pass a version_id (e.g. 'act_public_2020_031_en_2025-11-27').",
      getVersionDetailsSchema,
      getVersionDetails,
    );

    server.tool(
      "search_legislation_rss",
      "Legacy full-text search via the RSS endpoint. Fallback when the main search_legislation " +
        "doesn't surface what you need. Note: search_field here uses 'fulltext' not 'content'.",
      searchLegislationRssSchema,
      searchLegislationRss,
    );

    server.tool(
      "get_legislation_content",
      "Fetch the actual text of NZ legislation from legislation.govt.nz. Returns verbatim section " +
        "or part text. Pass either 'url' or 'work_id'. For a specific section use section='22'; " +
        "for a whole Part use part='6'. With neither, returns the table of contents and a preview. " +
        "Use this whenever you need to quote statutory text — paraphrasing retrieved text is prohibited.",
      getLegislationContentSchema,
      getLegislationContent,
    );

    // ---------- OpenLaw NZ caselaw tools ----------
    // Data sourced from OpenLaw NZ (https://www.openlaw.nz). Corpus current to
    // 2023; no judgments after that date. Tool responses carry a _meta
    // staleness disclaimer and a _skill_reminder block — see the caselaw
    // addendum in skill-instructions.ts.

    server.tool(
      "get_case",
      "Fetch a single NZ judgment from the OpenLaw corpus by case_id. Returns case metadata, " +
        "neutral citation, court, date, the legislation sections it cites, the cases it cites, " +
        "the cases that cite it, and the judgment text (truncated by default; pass include_full_text=true " +
        "for the full text — judgments can be 200KB+). Use this after cases_citing_section or " +
        "find_case_by_citation hands you a case_id. Caselaw corpus is current to 2023.",
      getCaseSchema,
      getCase,
    );

    server.tool(
      "cases_citing_section",
      "Find NZ cases that cite a specific section of legislation, returning paragraph-level " +
        "excerpts of the judgment text around each citation. This is the primary bridge from " +
        "legislation to caselaw — use it after get_legislation_content to see how courts have " +
        "interpreted a section. Each excerpt includes the [N] paragraph marker for verbatim " +
        "quoting. Caselaw corpus is current to 2023.",
      casesCitingSectionSchema,
      casesCitingSection,
    );

    server.tool(
      "find_case_by_citation",
      "Look up a NZ case in the OpenLaw corpus by its neutral citation string (e.g. " +
        "'[2017] NZCA 587'). Returns case metadata if found. Use this when the user pastes a " +
        "citation and you need the case_id to fetch further detail. Caselaw corpus is current " +
        "to 2023.",
      findCaseByCitationSchema,
      findCaseByCitation,
    );

    // ---------- Post-OpenLaw GAP: Supreme Court 2024-2026 ----------
    // OpenLaw stops in early 2023. These parallel tools cover the gap, reading a
    // bundled artifact ingested from official courtsofnz.govt.nz PDFs. Supreme
    // Court only. For a full-history answer, call BOTH the OpenLaw tool and the
    // matching recent_* tool. Responses carry _meta + _skill_reminder.

    server.tool(
      "recent_cases_citing_section",
      "Find SUPREME COURT 2024-2026 judgments that cite a section of legislation, with [N] " +
        "paragraph excerpts — the post-2023 counterpart to cases_citing_section. OpenLaw's corpus " +
        "stops ~2023, so use THIS for recent caselaw and the OpenLaw tool for older cases (call both " +
        "for a complete picture). Supreme Court only — returns nothing for District/High Court or pre-2024.",
      recentCasesCitingSectionSchema,
      recentCasesCitingSection,
    );

    server.tool(
      "get_recent_case",
      "Fetch a single SUPREME COURT 2024-2026 judgment by case_id (e.g. '2025-NZSC-50'): metadata, " +
        "neutral citation, source pdf_url + sha256, the legislation sections it cites, the cases it " +
        "cites, and the cases in this corpus that cite it. Post-2023 counterpart to get_case.",
      getRecentCaseSchema,
      getRecentCase,
    );

    server.tool(
      "find_recent_case_by_citation",
      "Look up a SUPREME COURT 2024-2026 judgment by neutral citation (e.g. '[2025] NZSC 50'). " +
        "Post-2023 counterpart to find_case_by_citation. If the citation is pre-2024, use the OpenLaw " +
        "find_case_by_citation tool instead.",
      findRecentCaseByCitationSchema,
      findRecentCaseByCitation,
    );
  },
  {
    serverInfo: { name: "nz-legislation", version: "0.1.0" },
    instructions: SKILL_INSTRUCTIONS,
  },
  {
    // basePath must match the parent route folder so the [transport] segment
    // resolves correctly. Without this, mcp-handler can't tell streamable-HTTP
    // from SSE and returns 404.
    basePath: "/api/mcp",
    verboseLogs: true,
  },
);

type RouteContext = { params: Promise<{ transport: string }> };

async function withAuth(req: Request, ctx: RouteContext): Promise<Response> {
  const auth = await checkBearer(req);
  if (!auth) return unauthorizedResponse(req);
  // Make the caller's decrypted PCO key available to the tool handlers for
  // the duration of this request only (see request-context.ts).
  return runWithApiKey(auth.pcoKey, () =>
    (handler as unknown as (r: Request, c: RouteContext) => Promise<Response>)(req, ctx),
  );
}

export { withAuth as GET, withAuth as POST, withAuth as DELETE };

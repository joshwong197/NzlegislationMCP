import { NextResponse } from "next/server";
import {
  issueAccessToken,
  issueRefreshToken,
  verifyAuthCode,
  verifyRefreshToken,
} from "@/lib/oauth";

export const dynamic = "force-dynamic";

const ACCESS_TTL_SECONDS = 30 * 24 * 60 * 60;

function errorResponse(error: string, description?: string, status = 400) {
  return NextResponse.json(
    { error, ...(description ? { error_description: description } : {}) },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

async function tokenResponse(pcoKey: string, clientId: string) {
  const [accessToken, refreshToken] = await Promise.all([
    issueAccessToken(pcoKey, clientId),
    issueRefreshToken(pcoKey, clientId),
  ]);
  return NextResponse.json(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SECONDS,
      refresh_token: refreshToken,
      scope: "mcp",
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: Request) {
  // Token endpoint accepts application/x-www-form-urlencoded per OAuth 2.1.
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return errorResponse("invalid_request", "Body must be form-encoded.");
  }

  const grantType = String(form.get("grant_type") ?? "");

  // ----- authorization_code -------------------------------------------------
  if (grantType === "authorization_code") {
    const code = String(form.get("code") ?? "");
    const clientId = String(form.get("client_id") ?? "");
    const redirectUri = String(form.get("redirect_uri") ?? "");
    const codeVerifier = String(form.get("code_verifier") ?? "");

    if (!code || !clientId || !redirectUri || !codeVerifier) {
      return errorResponse("invalid_request", "Missing required parameter.");
    }

    const check = await verifyAuthCode(code, clientId, redirectUri, codeVerifier);
    if (!check.valid || !check.pcoKey) {
      return errorResponse("invalid_grant", check.reason);
    }

    return tokenResponse(check.pcoKey, clientId);
  }

  // ----- refresh_token ------------------------------------------------------
  if (grantType === "refresh_token") {
    const refreshToken = String(form.get("refresh_token") ?? "");
    const clientId = String(form.get("client_id") ?? "");

    if (!refreshToken || !clientId) {
      return errorResponse("invalid_request", "Missing required parameter.");
    }

    const check = await verifyRefreshToken(refreshToken, clientId);
    if (!check.valid || !check.pcoKey) {
      return errorResponse("invalid_grant", check.reason);
    }

    // Rotate: issue a fresh refresh token alongside the new access token.
    return tokenResponse(check.pcoKey, clientId);
  }

  return errorResponse("unsupported_grant_type");
}

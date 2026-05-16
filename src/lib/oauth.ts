import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { SignJWT, jwtVerify, EncryptJWT, jwtDecrypt } from "jose";

// ---------------------------------------------------------------------------
// Secret / key management
// ---------------------------------------------------------------------------
//
// OAUTH_SECRET does double duty:
//   - HS256 signing key for client-registration tokens (no secrets inside).
//   - source of a 256-bit symmetric key (SHA-256 of the secret) used to
//     JWE-ENCRYPT auth codes, access tokens and refresh tokens, because those
//     now carry the user's PCO API key and a signed-only JWT exposes its
//     payload as readable base64url.

function rawSecret(): string {
  const raw = process.env.OAUTH_SECRET;
  if (!raw || raw.length < 32) {
    throw new Error(
      "OAUTH_SECRET environment variable must be set to a random string of at least 32 characters.",
    );
  }
  return raw;
}

function getSecret(): Uint8Array {
  return new TextEncoder().encode(rawSecret());
}

// 32 bytes — exactly the key size for the A256GCM content encryption used below.
function getEncKey(): Uint8Array {
  return new Uint8Array(createHash("sha256").update(rawSecret()).digest());
}

// ---------------------------------------------------------------------------
// Payload shapes
// ---------------------------------------------------------------------------

type CodePayload = {
  type: "code";
  pco_key: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: "S256" | "plain";
};

type AccessPayload = {
  type: "access";
  pco_key: string;
  client_id: string;
};

type RefreshPayload = {
  type: "refresh";
  pco_key: string;
  client_id: string;
};

type ClientPayload = {
  type: "client";
  redirect_uris: string[];
};

// ---------------------------------------------------------------------------
// JWT (signed) — only for client registration, which carries no secret
// ---------------------------------------------------------------------------

async function signJwt(payload: object, expiresIn: string): Promise<string> {
  return await new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(getSecret());
}

async function verifyJwt<T>(token: string): Promise<T | null> {
  try {
    const { payload } = await jwtVerify(token, getSecret());
    return payload as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// JWE (encrypted) — for anything that carries the user's PCO key
// ---------------------------------------------------------------------------

async function encryptJwt(payload: object, expiresIn: string): Promise<string> {
  return await new EncryptJWT({ ...payload })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .encrypt(getEncKey());
}

async function decryptJwt<T>(token: string): Promise<T | null> {
  try {
    const { payload } = await jwtDecrypt(token, getEncKey());
    return payload as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Client registration tokens (signed; no secret inside)
// ---------------------------------------------------------------------------

export async function issueClientId(redirectUris: string[]): Promise<string> {
  return await signJwt({ type: "client", redirect_uris: redirectUris } satisfies ClientPayload, "30d");
}

export async function verifyClientId(
  clientId: string,
  redirectUri: string,
): Promise<{ valid: boolean }> {
  const payload = await verifyJwt<ClientPayload>(clientId);
  if (!payload || payload.type !== "client") return { valid: false };
  if (!payload.redirect_uris.includes(redirectUri)) return { valid: false };
  return { valid: true };
}

// ---------------------------------------------------------------------------
// Authorization codes (encrypted — carries the PCO key)
// ---------------------------------------------------------------------------

export async function issueAuthCode(input: Omit<CodePayload, "type">): Promise<string> {
  return await encryptJwt({ type: "code", ...input } satisfies CodePayload, "60s");
}

export async function verifyAuthCode(
  code: string,
  expectedClientId: string,
  expectedRedirectUri: string,
  codeVerifier: string,
): Promise<{ valid: boolean; pcoKey?: string; reason?: string }> {
  const payload = await decryptJwt<CodePayload>(code);
  if (!payload || payload.type !== "code") return { valid: false, reason: "invalid_code" };
  if (payload.client_id !== expectedClientId) return { valid: false, reason: "client_mismatch" };
  if (payload.redirect_uri !== expectedRedirectUri) return { valid: false, reason: "redirect_mismatch" };

  // PKCE verification
  if (payload.code_challenge_method === "S256") {
    const hash = createHash("sha256").update(codeVerifier).digest();
    const expected = hash.toString("base64url");
    if (!safeStrEqual(expected, payload.code_challenge)) {
      return { valid: false, reason: "pkce_mismatch" };
    }
  } else if (payload.code_challenge_method === "plain") {
    if (!safeStrEqual(codeVerifier, payload.code_challenge)) {
      return { valid: false, reason: "pkce_mismatch" };
    }
  }

  return { valid: true, pcoKey: payload.pco_key };
}

// ---------------------------------------------------------------------------
// Access tokens (encrypted — carries the PCO key)
// ---------------------------------------------------------------------------

export async function issueAccessToken(pcoKey: string, clientId: string): Promise<string> {
  return await encryptJwt(
    { type: "access", pco_key: pcoKey, client_id: clientId } satisfies AccessPayload,
    "30d",
  );
}

export async function verifyAccessToken(token: string): Promise<{ pcoKey: string } | null> {
  const payload = await decryptJwt<AccessPayload>(token);
  if (!payload || payload.type !== "access" || !payload.pco_key) return null;
  return { pcoKey: payload.pco_key };
}

// ---------------------------------------------------------------------------
// Refresh tokens (encrypted — carries the PCO key, longer lived)
// ---------------------------------------------------------------------------

export async function issueRefreshToken(pcoKey: string, clientId: string): Promise<string> {
  return await encryptJwt(
    { type: "refresh", pco_key: pcoKey, client_id: clientId } satisfies RefreshPayload,
    "180d",
  );
}

export async function verifyRefreshToken(
  token: string,
  expectedClientId: string,
): Promise<{ valid: boolean; pcoKey?: string; reason?: string }> {
  const payload = await decryptJwt<RefreshPayload>(token);
  if (!payload || payload.type !== "refresh" || !payload.pco_key) {
    return { valid: false, reason: "invalid_refresh_token" };
  }
  if (payload.client_id !== expectedClientId) {
    return { valid: false, reason: "client_mismatch" };
  }
  return { valid: true, pcoKey: payload.pco_key };
}

// ---------------------------------------------------------------------------
// PCO API key validation (used by /authorize POST)
// ---------------------------------------------------------------------------
//
// One cheap call to the PCO works endpoint. A valid key returns 200; an
// invalid/missing key returns 401. We deliberately treat anything that is
// NOT an explicit auth rejection as "could not verify" rather than
// "invalid", so a transient PCO outage doesn't lock users out with a
// misleading "bad key" message.

const PCO_API_BASE = "https://api.legislation.govt.nz";

export async function validatePcoKey(
  key: string,
): Promise<{ valid: boolean; reason?: string }> {
  if (!key || key.trim().length === 0) {
    return { valid: false, reason: "empty" };
  }
  let resp: Response;
  try {
    resp = await fetch(`${PCO_API_BASE}/v0/works/?per_page=1`, {
      headers: { "X-Api-Key": key, Accept: "application/json" },
    });
  } catch {
    return { valid: false, reason: "unreachable" };
  }
  if (resp.status === 401) return { valid: false, reason: "rejected" };
  if (resp.status === 200) return { valid: true };
  // 403 = burst limit, 429 = daily limit: the key itself is valid, it is just
  // rate-limited right now. Treat as valid so the user can still authorise.
  if (resp.status === 403 || resp.status === 429) return { valid: true };
  return { valid: false, reason: `unexpected_status_${resp.status}` };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function safeStrEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

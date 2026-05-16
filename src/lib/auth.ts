import { getBaseUrl } from "./base-url";
import { verifyAccessToken } from "./oauth";

export async function checkBearer(req: Request): Promise<{ pcoKey: string } | null> {
  const header = req.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  return await verifyAccessToken(token);
}

export function unauthorizedResponse(req: Request): Response {
  const base = getBaseUrl(req);
  const challenge = [
    `Bearer realm="nz-legislation-mcp"`,
    `resource_metadata="${base}/.well-known/oauth-protected-resource"`,
  ].join(", ");
  return new Response("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": challenge },
  });
}

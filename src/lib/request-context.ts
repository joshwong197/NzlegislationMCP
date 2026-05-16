import { AsyncLocalStorage } from "node:async_hooks";

// mcp-handler invokes tool handlers as (args) => result and does not thread
// the HTTP request / auth context into them. We therefore stash the caller's
// decrypted PCO API key in AsyncLocalStorage for the lifetime of the request
// and read it back inside the API/HTML fetch layer. Nothing is persisted.

type RequestContext = { pcoKey: string };

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithApiKey<T>(pcoKey: string, fn: () => T): T {
  return storage.run({ pcoKey }, fn);
}

export class MissingApiKeyError extends Error {
  constructor() {
    super(
      "No PCO API key in this session. Reconnect the connector and enter your PCO API key.",
    );
    this.name = "MissingApiKeyError";
  }
}

export function getRequestApiKey(): string {
  const ctx = storage.getStore();
  if (!ctx?.pcoKey) throw new MissingApiKeyError();
  return ctx.pcoKey;
}

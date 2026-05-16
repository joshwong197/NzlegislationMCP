export default function Home() {
  return (
    <main>
      <h1>NZ Legislation MCP</h1>
      <p>
        Remote MCP server wrapping the New Zealand Legislation API
        (<a href="https://api.legislation.govt.nz">api.legislation.govt.nz</a>),
        intended for use with MCP-compatible AI clients such as Claude Desktop and Claude.ai.
      </p>

      <h2>Endpoint</h2>
      <p>
        Streamable HTTP: <code>/api/mcp/mcp</code><br />
        Legacy SSE: <code>/api/mcp/sse</code>
      </p>

      <h2>Access (bring your own key)</h2>
      <p>
        The MCP endpoint is gated by OAuth 2.1. To connect, paste the endpoint URL into your MCP
        client&rsquo;s custom-connector setup — your client will redirect you to a screen hosted
        here with a single field: <strong>your own PCO Legislation API key</strong>. There is no
        shared key and no username/password. Don&rsquo;t have a key? Request one from the
        {" "}<a href="https://www.legislation.govt.nz/help.aspx">PCO Legislation API</a>.
      </p>

      <h2>Tools</h2>
      <ul>
        <li><code>search_legislation</code> — search Acts, bills, regulations.</li>
        <li><code>get_work_versions</code> — list versions of a work.</li>
        <li><code>get_version_details</code> — details + format links for one version.</li>
        <li><code>search_legislation_rss</code> — legacy full-text fallback.</li>
        <li><code>get_legislation_content</code> — verbatim section or part text.</li>
      </ul>

      <h2>Where your API key is stored</h2>
      <p>
        Nowhere on the server. Your PCO API key is encrypted (JWE) into your own bearer and
        refresh tokens, which live in your MCP client. On each request it is decrypted in memory
        for that request only, used to call the PCO API, then discarded — never written to a
        database, disk, or logs. There is no server-side store of users&rsquo; keys. The key is
        only as safe as TLS in transit and the server&rsquo;s <code>OAUTH_SECRET</code> at rest;
        rotating that secret invalidates every issued token.
      </p>
    </main>
  );
}

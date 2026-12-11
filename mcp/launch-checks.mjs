// Checks for the samuelos-mail-mcp Worker, run by `ship` and the nightly
// monitor. Signed-out only: nothing here registers an OAuth client, signs in
// or sends mail. The allow-list itself is covered by
// tests/server/mcp-consent.test.js and `npm run verify` against a local Worker.
const TOOLS = ['mail_list_threads', 'mail_prepare_send', 'mail_confirm_send'];

export default async ({ context, url, view, fail }) => {
  if (view !== 'desktop') return;
  const { origin } = new URL(url);
  const get = (path, opts = {}) => context.request.fetch(origin + path, { timeout: 20000, maxRedirects: 0, ...opts });

  const health = await get('/health');
  const body = await health.json().catch(() => null);
  if (!health.ok() || !body?.ok) fail(`/health answered ${health.status()}`);
  else for (const t of TOOLS) if (!body.tools?.includes(t)) fail(`/health does not list ${t}`);

  const meta = await (await get('/.well-known/oauth-authorization-server')).json().catch(() => null);
  if (!meta?.authorization_endpoint?.endsWith('/authorize')) fail('OAuth metadata is missing or has no authorize endpoint');
  if (!meta?.code_challenge_methods_supported?.includes('S256')) fail('OAuth metadata does not require PKCE S256');

  const tool = await get('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, data: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
  if (tool.status() !== 401) fail(`POST /mcp without a token answered ${tool.status()}, not 401`);

  const unknown = await get('/authorize?response_type=code&client_id=launch-check-unknown&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&code_challenge=x&code_challenge_method=S256');
  if (unknown.status() === 200) fail('the consent page renders for an unknown client');
};

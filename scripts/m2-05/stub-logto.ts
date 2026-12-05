/**
 * Minimal OIDC discovery stub for the isolated M2-05 environment. It only
 * makes `/readyz` meaningful without running a second Logto instance; no
 * login, token exchange or JWKS verification is performed.
 */
const port = Number(process.env.M205_LOGTO_PORT ?? '18081');

Bun.serve({
  hostname: '127.0.0.1',
  port,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      return Response.json({
        issuer: `http://127.0.0.1:${String(port)}/oidc`,
        authorization_endpoint: `http://127.0.0.1:${String(port)}/oidc/auth`,
        token_endpoint: `http://127.0.0.1:${String(port)}/oidc/token`,
        jwks_uri: `http://127.0.0.1:${String(port)}/oidc/jwks`,
        end_session_endpoint: `http://127.0.0.1:${String(port)}/oidc/session/end`,
      });
    }
    return new Response('not found', { status: 404 });
  },
});

console.log(`oidc stub listening on 127.0.0.1:${String(port)}`);

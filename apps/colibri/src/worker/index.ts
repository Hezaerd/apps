import { currentUser, handleAuth } from './auth.ts';
import type { Homes } from './auth.ts';
import { MEMBER_HEADER } from './home.ts';
import { handleHousehold } from './household.ts';
import { handleMcp } from './mcp.ts';
import { handleAgentAccount, handleOAuth } from './oauth.ts';
import { handlePush } from './push.ts';

export { Home } from './home.ts';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    // Each household's rows live in their own `Home`. The household before multi-tenancy kept
    // the name `home` as its id, so its object did not move.
    const homes: Homes = (householdId) => ctx.exports.Home.getByName(householdId);

    const mcp = pathname === '/mcp';
    if (mcp || pathname.startsWith('/oauth/') || pathname.startsWith('/.well-known/')) {
      const response =
        request.method === 'OPTIONS'
          ? new Response(null, { status: 204 })
          : mcp
            ? await handleMcp(request, env, homes, url)
            : await handleOAuth(request, env, url);
      response.headers.set('Access-Control-Allow-Origin', '*');
      response.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.headers.set(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID',
      );
      response.headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate');
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }

    if (pathname === '/autoriser' || pathname === '/autoriser/') {
      const asset = await env.ASSETS.fetch(request);
      const response = new Response(asset.body, asset);
      response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
      response.headers.set('Referrer-Policy', 'no-referrer');
      return response;
    }
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    if (pathname.startsWith('/api/auth/')) {
      return handleAuth(request, env, homes);
    }

    const user = await currentUser(request, env);
    if (!user) return Response.json({ error: 'signed_out' }, { status: 401 });
    if (
      pathname === '/api/agents' ||
      pathname.startsWith('/api/agents/') ||
      pathname.startsWith('/api/oauth/')
    ) {
      return handleAgentAccount(request, env, user, url);
    }
    const home = homes(user.householdId);
    const route = `${request.method} ${pathname}`;

    if (pathname === '/api/sync') {
      const expected = new URL(request.url).searchParams.get('member');
      if (expected !== null && expected !== user.userId) {
        return Response.json({ error: 'other_member' }, { status: 409 });
      }
      const forwarded = new Request(request);
      forwarded.headers.set(MEMBER_HEADER, user.userId);
      return home.fetch(forwarded);
    }

    if (pathname.startsWith('/api/push/') || pathname === '/api/nudge') {
      return handlePush(request, env, home, user.userId, route);
    }

    if (pathname === '/api/household' || pathname.startsWith('/api/household/')) {
      return handleHousehold(request, env, user, homes, route);
    }

    return Response.json({ error: 'not_found' }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;

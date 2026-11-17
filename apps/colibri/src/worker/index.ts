import { currentUser, handleAuth } from './auth.ts';
import type { Homes } from './auth.ts';
import { MEMBER_HEADER } from './home.ts';
import { handleHousehold } from './household.ts';
import { handlePush } from './push.ts';

export { Home } from './home.ts';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    // Each household's rows live in their own `Home`. The household before multi-tenancy kept
    // the name `home` as its id, so its object did not move.
    const homes: Homes = (householdId) => ctx.exports.Home.getByName(householdId);

    if (pathname.startsWith('/api/auth/')) {
      return handleAuth(request, env, homes);
    }

    const user = await currentUser(request, env);
    if (!user) return Response.json({ error: 'signed_out' }, { status: 401 });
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

import { memberIdSchema } from '../shared/records.ts';
import { currentUser, handleAuth } from './auth.ts';
import { MEMBER_HEADER } from './home.ts';
import { handlePush } from './push.ts';

export { Home } from './home.ts';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    const home = ctx.exports.Home.getByName('home');

    if (pathname.startsWith('/api/auth/')) {
      return handleAuth(request, env, home);
    }

    if (pathname === '/api/sync') {
      const userId = await currentUser(request, env);
      if (!userId) return Response.json({ error: 'signed_out' }, { status: 401 });
      const expected = new URL(request.url).searchParams.get('member');
      if (expected !== null && expected !== userId) {
        return Response.json({ error: 'other_member' }, { status: 409 });
      }
      const forwarded = new Request(request);
      forwarded.headers.set(MEMBER_HEADER, userId);
      return home.fetch(forwarded);
    }

    if (pathname.startsWith('/api/push/') || pathname === '/api/nudge') {
      const userId = await currentUser(request, env);
      if (!userId) return Response.json({ error: 'signed_out' }, { status: 401 });
      const route = `${request.method} ${pathname}`;
      return handlePush(request, env, home, memberIdSchema.parse(userId), route);
    }

    return Response.json({ error: 'not_found' }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;

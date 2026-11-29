import { currentUser, handleAuth } from './auth.ts';
import { findFeedOwner, handleFeed, handlePush } from './extras.ts';
import { handleImage } from './images.ts';
import { handleMcp } from './mcp.ts';
import { bearerGrant, handleOAuth } from './oauth.ts';
import { handleStickers } from './stickers.ts';

export { Notebook } from './notebook.ts';

const signedOut = () => Response.json({ error: 'signed_out' }, { status: 401 });

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const notebookOf = (userId: string) => ctx.exports.Notebook.getByName(userId);

    if (pathname === '/api/health') {
      return Response.json({ ok: true });
    }

    if (pathname.startsWith('/api/auth/')) {
      return handleAuth(request, env);
    }

    if (
      pathname.startsWith('/.well-known/oauth-') ||
      pathname.startsWith('/oauth/') ||
      pathname.startsWith('/api/oauth/')
    ) {
      return handleOAuth(request, env, notebookOf);
    }

    if (pathname === '/connect') {
      // The consent page must not load inside another site's frame, where a click could be tricked.
      const page = await env.ASSETS.fetch(new URL('/', request.url));
      const response = new Response(page.body, page);
      response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
      response.headers.set('X-Frame-Options', 'DENY');
      return response;
    }

    if (pathname === '/mcp') {
      return handleMcp(request, await bearerGrant(request, env), notebookOf);
    }

    if (pathname.startsWith('/api/calendar/')) {
      const owner = await findFeedOwner(env, pathname);
      if (!owner) return Response.json({ error: 'not_found' }, { status: 404 });
      return new Response(await notebookOf(owner).calendar(), {
        headers: {
          'Content-Type': 'text/calendar; charset=utf-8',
          'Cache-Control': 'private, max-age=300',
        },
      });
    }

    if (!pathname.startsWith('/api/')) {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }

    // Everything below belongs to the signed-in person.
    const userId = await currentUser(request, env);
    if (!userId) return signedOut();

    if (pathname === '/api/sync') {
      const forwarded = new Request(request);
      forwarded.headers.set('X-User', userId);
      return notebookOf(userId).fetch(forwarded);
    }

    if (pathname.startsWith('/api/images/')) {
      return handleImage(request, env, userId, pathname.slice('/api/images/'.length));
    }

    if (pathname.startsWith('/api/push/')) {
      const route = `${request.method} ${pathname.slice('/api/push'.length)}`;
      return handlePush(request, env, notebookOf(userId), route);
    }

    if (pathname === '/api/stickers') {
      return handleStickers(request, env, notebookOf(userId));
    }

    if (pathname === '/api/feed') {
      return handleFeed(request, env, userId);
    }

    return Response.json({ error: 'not_found' }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;

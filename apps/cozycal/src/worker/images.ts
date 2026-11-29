const MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_ID = /^[0-9a-f]{64}$/;

/**
 * Stores and serves the images they imports. An image is named by the hash of its bytes, so it
 * never changes once stored and can be cached for good.
 */
export async function handleImage(
  request: Request,
  env: Env,
  userId: string,
  id: string,
): Promise<Response> {
  if (!IMAGE_ID.test(id)) return Response.json({ error: 'bad_id' }, { status: 400 });
  const key = `${userId}/${id}`;

  if (request.method === 'GET') {
    const stored = await env.IMAGES.get(key);
    if (!stored) return Response.json({ error: 'not_found' }, { status: 404 });
    return new Response(stored.body, {
      headers: {
        'Content-Type': stored.httpMetadata?.contentType ?? 'application/octet-stream',
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (request.method === 'PUT') {
    const type = request.headers.get('Content-Type') ?? '';
    if (type !== 'image/png' && type !== 'image/jpeg') {
      return Response.json({ error: 'bad_type' }, { status: 415 });
    }
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) {
      return Response.json({ error: 'bad_size' }, { status: 413 });
    }
    await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: type } });
    return Response.json({ ok: true });
  }

  return Response.json({ error: 'method_not_allowed' }, { status: 405 });
}

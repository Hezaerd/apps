/**
 * Cozycal as a remote MCP server over Streamable HTTP: one JSON-RPC request per POST, answered
 * with one JSON object, no sessions and no streams. Every tool answers in one Notebook turn, so
 * there is nothing to stream.
 *
 * It speaks both eras of the protocol. A request whose `_meta` names a protocol version is a
 * stateless 2026-07-28 request, checked against its mirrored headers. Anything else follows the
 * initialize handshake of 2025-03-26 to 2025-11-25.
 */
import { z } from 'zod';

import { TOOLS } from './assistant.ts';
import type { Agent, Effect, ToolOutcome } from './assistant.ts';
import type { Notebook } from './notebook.ts';
import type { Bearer } from './oauth.ts';

const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SUPPORTED = [MODERN, ...LEGACY];
const META = 'io.modelcontextprotocol';

const SERVER_INFO = { name: 'cozycal', title: 'Cozycal', version: '1.0.0' };

/** Read by the model when it connects. */
const INSTRUCTIONS =
  'Cozycal est l’agenda d’études de la personne qui t’a connecté. Les dates sont au format ' +
  'AAAA-MM-JJ et les heures HH:MM, dans son fuseau horaire ; get_day renvoie « today ». Avant de ' +
  'modifier ou de supprimer, retrouve l’identifiant avec get_day, get_week, get_range, search ou ' +
  'list_open_tasks. Avant de placer un nouveau créneau, utilise find_free_slots. Réponds ' +
  'simplement et gentiment, avec des phrases courtes. Utilise get_changes pour suivre ses ' +
  'changements entre tes appels. Utilise notify_user seulement pour quelque chose d’utile, ' +
  'jamais plus que nécessaire.';

function annotations(effect: Effect, title: string) {
  return {
    title,
    readOnlyHint: effect === 'read',
    destructiveHint: effect === 'delete',
    // Adds return what is already there and the day note never repeats itself.
    idempotentHint: true,
    openWorldHint: false,
  };
}

const TOOL_LIST = TOOLS.map((entry) => {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(entry.input, { io: 'input' });
  return {
    name: entry.name,
    title: entry.title,
    description: entry.description,
    inputSchema,
    annotations: annotations(entry.effect, entry.title),
  };
});

type Id = string | number | null;
type Params = Record<string, unknown>;

const isObject = (value: unknown): value is Params =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const result = (id: Id, value: object) => Response.json({ jsonrpc: '2.0', id, result: value });
const failure = (id: Id, code: number, message: string, status = 200, data?: object) =>
  Response.json({ jsonrpc: '2.0', id, error: { code, message, data } }, { status });

export async function handleMcp(
  request: Request,
  bearer: Bearer,
  notebookOf: (userId: string) => DurableObjectStub<Notebook>,
): Promise<Response> {
  const { origin } = new URL(request.url);
  const from = request.headers.get('Origin');
  // No web page may call this endpoint (DNS rebinding); assistants call it server to server.
  if (from !== null && from !== origin) return failure(null, -32600, 'Forbidden origin', 403);
  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (!bearer.ok) return bearer.challenge;

  const text = await request.text();
  if (text.length > 64_000) return failure(null, -32600, 'Request too large', 413);
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return failure(null, -32700, 'Parse error', 400);
  }
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return failure(null, -32600, 'Invalid request', 400);
  }
  if (message.id === undefined) return new Response(null, { status: 202 });
  if (typeof message.id !== 'string' && typeof message.id !== 'number') {
    return failure(null, -32600, 'Invalid request', 400);
  }

  const id = message.id as Id;
  const { method } = message;
  const params = isObject(message.params) ? message.params : {};
  const meta = isObject(params['_meta']) ? params['_meta'] : {};
  const name = params.name;
  const known = typeof name === 'string' && TOOLS.some((entry) => entry.name === name);
  const unknownTool = () => failure(id, -32602, `Unknown tool: ${String(name)}`);
  const run = () =>
    callTool(name as string, params.arguments, bearer.userId, notebookOf, bearer.agent);

  const version = meta[`${META}/protocolVersion`];
  const header = request.headers.get('MCP-Protocol-Version');
  if (version === undefined) {
    if (header === MODERN) return failure(id, -32602, 'Missing _meta protocolVersion', 400);
    if (header !== null && !LEGACY.includes(header) && method !== 'initialize') {
      return failure(id, -32600, `Unsupported protocol version: ${header}`, 400);
    }
    switch (method) {
      case 'initialize':
        return result(id, {
          protocolVersion: LEGACY.find((legacy) => legacy === params.protocolVersion) ?? LEGACY[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      case 'ping':
        return result(id, {});
      case 'tools/list':
        return result(id, { tools: TOOL_LIST });
      case 'tools/call':
        return known ? result(id, await run()) : unknownTool();
      default:
        return failure(id, -32601, 'Method not found');
    }
  }

  if (version !== MODERN) {
    return failure(id, -32022, 'Unsupported protocol version', 400, {
      supported: SUPPORTED,
      requested: version,
    });
  }
  if (header !== version || request.headers.get('Mcp-Method') !== method) {
    return failure(id, -32020, 'Header mismatch: MCP-Protocol-Version or Mcp-Method', 400);
  }
  if (method === 'tools/call' && headerValue(request.headers.get('Mcp-Name')) !== name) {
    return failure(id, -32020, 'Header mismatch: Mcp-Name', 400);
  }
  if (!isObject(meta[`${META}/clientCapabilities`])) {
    return failure(id, -32602, 'Missing _meta clientCapabilities', 400);
  }
  const complete = (value: object) =>
    result(id, {
      resultType: 'complete',
      ...value,
      _meta: { [`${META}/serverInfo`]: SERVER_INFO },
    });
  switch (method) {
    case 'server/discover':
      return complete({
        supportedVersions: SUPPORTED,
        capabilities: { tools: {} },
        instructions: INSTRUCTIONS,
        ttlMs: 3_600_000,
        cacheScope: 'private',
      });
    case 'tools/list':
      return complete({ tools: TOOL_LIST, ttlMs: 3_600_000, cacheScope: 'private' });
    case 'tools/call':
      return known ? complete(await run()) : unknownTool();
    default:
      return failure(id, -32601, 'Method not found', 404);
  }
}

/** A mirrored header value, decoding the `=?base64?…?=` form. */
function headerValue(value: string | null): string | null {
  const encoded = value && /^=\?base64\?(.*)\?=$/.exec(value)?.[1];
  if (!encoded) return value;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

/**
 * Bad arguments and refusals are tool results with `isError`, in French, so the model reads them
 * and corrects itself. Only an unknown tool is a protocol error.
 */
async function callTool(
  name: string,
  args: unknown,
  userId: string,
  notebookOf: (userId: string) => DurableObjectStub<Notebook>,
  agent: Agent,
): Promise<object> {
  const outcome: ToolOutcome = await notebookOf(userId).callTool(name, args ?? {}, agent);
  return outcome.ok
    ? {
        content: [{ type: 'text', text: JSON.stringify(outcome.data) }],
        structuredContent: outcome.data,
        isError: false,
      }
    : { content: [{ type: 'text', text: outcome.message }], isError: true };
}

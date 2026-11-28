import { z } from 'zod';

import packageInfo from '../../package.json' with { type: 'json' };
import type { NudgeRefusal } from '../shared/nudges.ts';
import type { Home } from './home.ts';
import type { Homes } from './auth.ts';
import { ToolError, mcpTools } from './mcpTools.ts';
import { agentUser, resourceMetadata } from './oauth.ts';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const requestId = z.union([z.string(), z.number()]);
const rpcMessage = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string(),
  id: requestId.optional(),
  params: z.unknown().optional(),
});
const initParams = z.object({ protocolVersion: z.string().min(1) });
const pingParams = z.object({}).optional();
const listParams = z.object({ cursor: z.string().optional() }).optional();
const callParams = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

type Id = z.infer<typeof requestId>;
type ToolName = keyof typeof mcpTools;
type Call = (name: ToolName, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

const tools = Object.entries(mcpTools).map(([name, { description, input, readOnly }]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(input, { io: 'input' }),
  annotations: { readOnlyHint: readOnly },
}));

const rpcError = (id: Id | null, code: number, message: string, status = 200) =>
  Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status });
const rpcResult = (id: Id, result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
const content = (data: object) => [{ type: 'text', text: JSON.stringify(data) }];

const NUDGE_MESSAGES: Record<NudgeRefusal['code'], string> = {
  unknown_occurrence: 'Unknown chore occurrence.',
  done: 'The chore is already done.',
  unassigned: 'The chore has no assignee.',
  self: 'You are assigned to this chore.',
  no_devices: 'The assignee has no device with notifications enabled.',
  quiet_hours: 'The household is in quiet hours.',
  not_today: 'Only today’s chores can be nudged.',
  cooldown: 'This chore was nudged recently.',
};

export async function dispatchMcp(request: Request, call: Call): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return rpcError(null, -32700, 'Parse error', 400);
  }
  const parsed = rpcMessage.safeParse(body);
  if (!parsed.success) return rpcError(null, -32600, 'Invalid request', 400);
  const { id, method, params } = parsed.data;
  if (id === undefined) return new Response(null, { status: 202 });

  switch (method) {
    case 'initialize': {
      const init = initParams.safeParse(params);
      if (!init.success) return rpcError(id, -32602, 'Invalid initialize parameters');
      const { protocolVersion } = init.data;
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(protocolVersion)
          ? protocolVersion
          : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'colibri', version: packageInfo.version },
        instructions:
          'Gère les corvées et les courses au nom du membre connecté. Manage chores and groceries as the signed-in member.',
      });
    }
    case 'ping':
      if (!pingParams.safeParse(params).success)
        return rpcError(id, -32602, 'Invalid ping parameters');
      return rpcResult(id, {});
    case 'tools/list':
      if (!listParams.safeParse(params).success)
        return rpcError(id, -32602, 'Invalid tool list parameters');
      return rpcResult(id, { tools });
    case 'tools/call': {
      const callInput = callParams.safeParse(params);
      if (!callInput.success) return rpcError(id, -32602, 'Invalid tool call parameters');
      const { name, arguments: args = {} } = callInput.data;
      if (!Object.hasOwn(mcpTools, name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
      try {
        const data = await call(name as ToolName, args);
        return rpcResult(id, { structuredContent: data, content: content(data) });
      } catch (error) {
        if (error instanceof ToolError) {
          return rpcResult(id, { isError: true, content: content({ error: error.message }) });
        }
        console.error('MCP tool failed', name, error);
        return rpcResult(id, {
          isError: true,
          content: content({ error: 'The tool could not run.' }),
        });
      }
    }
    default:
      return rpcError(id, -32601, 'Method not found');
  }
}

export async function handleMcp(
  request: Request,
  env: Env,
  homes: Homes,
  url: URL,
): Promise<Response> {
  const origin = request.headers.get('Origin');
  if (origin !== null) {
    const source = URL.parse(origin);
    if (
      !source ||
      (source.protocol !== 'http:' && source.protocol !== 'https:') ||
      source.origin !== origin ||
      (url.protocol === 'http:' && origin !== url.origin)
    ) {
      return Response.json({ error: 'invalid_origin' }, { status: 403 });
    }
  }

  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers: { Allow: 'POST, OPTIONS' } });
  const user = await agentUser(request, env);
  if (!user) {
    return Response.json(
      { error: 'unauthorized' },
      {
        status: 401,
        headers: {
          'WWW-Authenticate': `Bearer resource_metadata="${resourceMetadata(url.origin)}"`,
        },
      },
    );
  }
  const version = request.headers.get('MCP-Protocol-Version');
  if (version !== null && !PROTOCOL_VERSIONS.includes(version)) {
    return Response.json({ error: 'unsupported_protocol_version' }, { status: 400 });
  }

  return dispatchMcp(request, async (name, args) => {
    const home = homes(user.householdId);
    const snapshot = await home.snapshot();
    const { data, writes, nudge } = mcpTools[name].run(
      {
        snapshot,
        me: user.userId,
        householdName: user.householdName,
        now: Date.now(),
      },
      args,
    );
    if (writes?.length) {
      // The sync type allows unknown row fields, but Home sends only JSON values over RPC.
      const { refused } = (await home.writeAs(user.userId, writes)) as ReturnType<Home['writeAs']>;
      if (refused.length) throw new ToolError('The household refused a write.');
    }
    if (nudge) {
      const result = await home.nudge(nudge, user.userId);
      if (result.ok) return { nudge: result.nudge };
      const { code } = result;
      throw new ToolError(
        `${code}: ${NUDGE_MESSAGES[code]}${
          code === 'cooldown' ? ` Try again after ${new Date(result.until).toISOString()}.` : ''
        }`,
      );
    }
    return data;
  });
}

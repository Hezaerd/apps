import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dispatchMcp } from './mcp.ts';
import { ToolError } from './mcpTools.ts';

const neverCall = async () => assert.fail('no tool should run');
const rpc = (method: string, params?: unknown, id?: number) =>
  new Request('http://localhost/mcp', {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', method, params, id }),
  });

test('initialize negotiates a supported version or the newest version', async () => {
  const versions = [
    ['2025-06-18', '2025-06-18'],
    ['2025-03-26', '2025-03-26'],
    ['future', '2025-11-25'],
  ];
  await Promise.all(
    versions.map(async ([offered, expected]) => {
      const response = await dispatchMcp(
        rpc('initialize', { protocolVersion: offered }, 1),
        neverCall,
      );
      const { id, result } = await response.json();
      assert.equal(id, 1);
      assert.equal(result.protocolVersion, expected);
      assert.deepEqual(result.capabilities, { tools: {} });
      assert.equal(result.serverInfo.name, 'colibri');
    }),
  );
});

test('list exposes each tool with a JSON object schema and its read-only hint', async () => {
  const { result } = await (await dispatchMcp(rpc('tools/list', {}, 2), neverCall)).json();
  assert.equal(result.tools.length, 10);
  assert.ok(result.tools.every((tool) => tool.inputSchema.type === 'object'));
  const day = result.tools.find((tool) => tool.name === 'get_day');
  assert.equal(day.annotations.readOnlyHint, true);
  assert.equal(day.inputSchema.properties.date.format, 'date');
  const complete = result.tools.find((tool) => tool.name === 'complete_chore');
  assert.equal(complete.annotations.readOnlyHint, false);
  assert.deepEqual(complete.inputSchema.required, ['key']);
  const create = result.tools.find((tool) => tool.name === 'create_chore');
  assert.equal(create.annotations.readOnlyHint, false);
  assert.deepEqual(create.inputSchema.required, ['title', 'schedule']);
  const update = result.tools.find((tool) => tool.name === 'update_chore');
  assert.equal(update.annotations.readOnlyHint, false);
  assert.deepEqual(update.inputSchema.required, ['id']);
});

test('dispatch distinguishes notifications, bad request parameters and tool failures', async () => {
  const notification = await dispatchMcp(rpc('notifications/initialized'), neverCall);
  assert.equal(notification.status, 202);
  assert.equal(await notification.text(), '');
  const unknown = await dispatchMcp(rpc('not-a-method', {}, 3), neverCall);
  assert.equal((await unknown.json()).error.code, -32601);
  const invalidList = await dispatchMcp(rpc('tools/list', { cursor: 1 }, 4), neverCall);
  assert.equal((await invalidList.json()).error.code, -32602);
  const invalid = await dispatchMcp(
    rpc('tools/call', { name: 'get_day', arguments: [] }, 4),
    neverCall,
  );
  assert.equal((await invalid.json()).error.code, -32602);
  const call = await dispatchMcp(rpc('tools/call', { name: 'get_day' }, 5), async (name, args) => {
    assert.equal(name, 'get_day');
    assert.deepEqual(args, {});
    return { date: '2026-11-17' };
  });
  const { result } = await call.json();
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  const failure = await dispatchMcp(rpc('tools/call', { name: 'get_day' }, 6), async () => {
    throw new ToolError('Bad date');
  });
  assert.equal((await failure.json()).result.isError, true);
});

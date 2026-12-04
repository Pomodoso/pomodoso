import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';

import { createAgentApi } from './agent-api.ts';
import { createPomodosoServer } from './tools.ts';

const TASK = 'b00b2d8d-da53-4181-8c85-5f2d578bbcf5';
const FIRST = 'd927379e-ff31-49fd-b718-9ce595cc889a';
const SECOND = 'ade39ff3-5c0d-46e7-9be5-0b21b5bb20ec';

async function connected(t: TestContext, fetcher: typeof fetch) {
  const api = createAgentApi('http://127.0.0.1:8080', 'development-token', fetcher);
  const server = createPomodosoServer(api);
  const client = new Client({ name: 'test', version: '0.1.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(b);
  await client.connect(a);
  const schema = z.object({ structuredContent: z.record(z.string(), z.unknown()).optional(), isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })) });
  return { client, async call(name: string, args: Record<string, unknown>) {
    return schema.parse(await client.callTool({ name, arguments: args }));
  } };
}

test('client discovery exposes tools, and minutes are logged as independent stopwatch increments', async t => {
  const requests: unknown[] = [];
  const session = await connected(t, async (input, init) => {
    assert.equal(String(input), `http://127.0.0.1:8080/agent/v1/tasks/${TASK}/time`);
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer development-token');
    const request = JSON.parse(String(init?.body)) as unknown;
    requests.push(request);
    return Response.json(request);
  });
  const tools = await session.client.listTools();
  assert.ok(tools.tools.some(tool => tool.name === 'list_tasks' && tool.annotations?.readOnlyHint));
  assert.ok(tools.tools.some(tool => tool.name === 'schedule_task'));
  await session.call('log_time', { task_id: TASK, id: FIRST, minutes: 5 });
  const nine = await session.call('log_time', { task_id: TASK, id: SECOND, minutes: 9 });
  assert.deepEqual(nine.structuredContent, { id: SECOND, duration_seconds: 540 });
  assert.deepEqual(requests, [{ id: FIRST, duration_seconds: 300 }, { id: SECOND, duration_seconds: 540 }]);
  const invalid = await session.call('log_time', { task_id: TASK, id: FIRST, minutes: 5, seconds: 300 });
  assert.equal(invalid.isError, true);
  assert.equal(requests.length, 2);
});

test('habit writes keep the explicit log revision and deletions advertise the destructive work', async t => {
  const requests: Array<{ url: string; method: string | undefined; body: BodyInit | null | undefined }> = [];
  const session = await connected(t, async (input, init) => {
    requests.push({ url: String(input), method: init?.method, body: init?.body });
    return Response.json({ ok: true });
  });
  const tools = (await session.client.listTools()).tools;
  assert.ok(tools.find(tool => tool.name === 'delete_task')?.annotations?.destructiveHint);
  assert.ok(tools.find(tool => tool.name === 'delete_time_entry')?.annotations?.destructiveHint);
  const habit = { habit_id: FIRST, date: '2026-03-07', value: 3 };
  assert.equal((await session.call('log_habit', habit)).isError, true);
  assert.equal((await session.call('log_habit', { ...habit, expected_updated_at: null })).isError, undefined);
  assert.equal((await session.call('delete_task', { task_id: TASK, expected_updated_at: '2026-03-07T08:30:01.123456+01:00' })).isError, undefined);
  assert.equal((await session.call('delete_time_entry', { task_id: TASK, entry_id: SECOND })).isError, undefined);
  assert.deepEqual(requests, [
    { url: `http://127.0.0.1:8080/agent/v1/habits/${FIRST}/log`, method: 'PUT', body: JSON.stringify({ date: habit.date, value: 3, expected_updated_at: null }) },
    { url: `http://127.0.0.1:8080/agent/v1/tasks/${TASK}?expected_updated_at=2026-03-07T08%3A30%3A01.123456%2B01%3A00`, method: 'DELETE', body: undefined },
    { url: `http://127.0.0.1:8080/agent/v1/tasks/${TASK}/time/${SECOND}`, method: 'DELETE', body: undefined },
  ]);
});

test('quota errors are surfaced but unexpected upstream bodies are not', async t => {
  let count = 0;
  const session = await connected(t, async () => ++count === 1
    ? Response.json({ error: 'agent_daily_limit' }, { status: 429 })
    : Response.json({ error: 'private internal detail' }, { status: 500 }));
  const quota = await session.call('whoami', {});
  assert.equal(quota.isError, true);
  assert.match(quota.content[0]?.text ?? '', /agent_daily_limit/);
  const failed = await session.call('whoami', {});
  assert.equal(failed.isError, true);
  assert.doesNotMatch(failed.content[0]?.text ?? '', /private internal detail/);
});

test('the API wrapper does not send credentials to non-agent routes or other hosts', async () => {
  const unreachable = async () => assert.fail('should not fetch');
  const api = createAgentApi('https://api.pomodoso.com', 'development-token', unreachable);
  await assert.rejects(api.request('GET', 'https://other.invalid/agent/v1/whoami'), /Invalid Pomodoso agent route/);
  await assert.rejects(api.request('GET', '/sync/pull'), /Invalid Pomodoso agent route/);
  assert.throws(() => createAgentApi('http://api.pomodoso.com', 'development-token', unreachable), /HTTPS/);
});

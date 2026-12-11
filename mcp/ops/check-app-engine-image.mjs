import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const image = process.argv[2];
assert.ok(image, 'pass the API image tag');
const result = spawnSync(process.env.CONTAINER_CLI || 'docker', ['run', '--rm', '-i', '--network=none', '--read-only',
  '--entrypoint', '/bin/sh', image, '-ec', `
    test "$(id -u)" != 0
    test -x /app/pomodoso-backend
    test -f /app/migrations/035_agent_mirror_provenance.sql
    node -e 'if (new Intl.DateTimeFormat("ja-JP", {month:"long",timeZone:"Asia/Tokyo"}).format(new Date("2026-01-31T23:59:00Z")) !== "2月") process.exit(1)'
    exec env -i PATH="$PATH" node --max-old-space-size=96 "$AGENTS_APP_ENGINE_PATH"
  `], { encoding: 'utf8', input: JSON.stringify({
    app_id: '1199985f-08cf-4e8d-aec2-d7c8ccb0531a', slug: 'daily-check',
    manifest: { schema_version: 1, id: 'daily-check', name: 'Daily Check', version: '1.0.0',
      collections: [{ key: 'checks', kind: 'daily', fields: [{ key: 'status', type: 'boolean' }] }],
      computed: { check_count: { count: 'checks' } },
      views: [{ id: 'main', blocks: [{ type: 'text', text: 'Does not render' }] }] },
    context: { today: '2028-02-29', now: '2028-02-29T10:00:00Z', timeZone: 'Asia/Tokyo',
      weekStart: 0, installedOn: '2028-02-01', records: [] },
    operation: { type: 'values', keys: ['check_count'] },
  }), timeout: 30_000 });
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr);
assert.equal(result.stderr, '');
assert.deepEqual(JSON.parse(result.stdout), { ok: true, values: { check_count: 0 } });

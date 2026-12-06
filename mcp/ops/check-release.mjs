import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const pkg = read('../package.json');
const server = read('../public/server.json');
const plugin = read('../public/.claude-plugin/plugin.json');
const marketplace = read('../public/.claude-plugin/marketplace.json');
const stdio = read('../public/.mcp.json').mcpServers.pomodoso;
const resource = 'https://mcp.pomodoso.com/mcp';

assert.equal(pkg.mcpName, server.name);
assert.equal(pkg.version, server.version);
assert.deepEqual(server.packages, [{ registryType: 'npm', identifier: pkg.name, version: pkg.version, transport: { type: 'stdio' } }]);
assert.deepEqual(server.remotes, [{ type: 'streamable-http', url: resource }]);
assert.equal(plugin.name, 'pomodoso');
assert.equal(plugin.version, pkg.version);
assert.equal(marketplace.name, 'pomodoso');
assert.equal(marketplace.plugins[0].name, plugin.name);
assert.equal(marketplace.plugins[0].version, plugin.version);
assert.equal(stdio.command, 'npx');
assert.deepEqual(stdio.args, ['-y', `${pkg.name}@${pkg.version}`, '--profile', 'claude-code']);
assert.deepEqual(pkg.files, ['dist/cli.cjs', 'dist/native-timer-host.cjs']);
assert.equal(pkg.bin['pomodoso-mcp'], 'dist/cli.cjs');
assert.equal(pkg.dependencies, undefined, 'the CLI is self-contained');

if (process.argv.includes('--publish')) {
  assert.notEqual(pkg.private, true, 'remove private only in the approved release PR');
  assert.equal(process.env.GITHUB_REF, `refs/tags/mcp-v${pkg.version}`);
}
console.log(`MCP release metadata agrees for ${pkg.name}@${pkg.version}.`);

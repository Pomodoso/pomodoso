import { APP_ENGINE_INPUT_BYTES, APP_ENGINE_OUTPUT_BYTES, runAppEngine } from './app-engine.ts';

async function main() {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if ((bytes += buffer.length) > APP_ENGINE_INPUT_BYTES) {
      process.stdout.write('{"ok":false,"code":"snapshot_too_large"}\n');
      process.stdin.destroy();
      return;
    }
    chunks.push(buffer);
  }
  let result: string;
  try { result = JSON.stringify(runAppEngine(JSON.parse(Buffer.concat(chunks).toString('utf8')))); }
  catch { result = '{"ok":false,"code":"invalid_snapshot"}'; }
  process.stdout.write(Buffer.byteLength(result) <= APP_ENGINE_OUTPUT_BYTES ? `${result}\n` : '{"ok":false,"code":"result_too_large"}\n');
}

void main().catch(() => { process.exitCode = 1; });

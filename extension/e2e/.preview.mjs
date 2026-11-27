import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { launch, openTab, resetStorage, sleep } from './driver.mjs';
const EXT = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const [scenario, out] = process.argv.slice(2);
const b = await launch(EXT);
try {
  await resetStorage(b);
  const tab = await openTab(b);
  await tab.call('Emulation.setDeviceMetricsOverride', { width: 360, height: 600, deviceScaleFactor: 2, mobile: false });
  await tab.clickButton('/Start empty/');
  await sleep(2500);
  const seed = (await import(`/tmp/pv/${scenario}.mjs`)).default;
  await seed(tab, sleep);
  const shot = await tab.call('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('saved', out);
} catch (e) { console.error("ERR", e); } finally { process.exit(0); }

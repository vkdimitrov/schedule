// Smoke test of the real app: adds doctors, generates a month, edits, exports to Excel.
//   npm run e2e            (headless under xvfb on Linux; set HEADED=1 to watch it)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-e2e-'));
const exportPath = path.join(tmp, 'export.xlsx');
const dataFile = path.join(tmp, 'data', 'data.json');
const env = { ...process.env, KG_USER_DATA: path.join(tmp, 'data'), KG_EXPORT_PATH: exportPath, SHOT_DIR: path.join(tmp, 'shots') };

const headless = process.platform === 'linux' && !process.env.HEADED && !spawnSync('xvfb-run', ['--help']).error;
const cmd = headless ? 'xvfb-run' : process.execPath;
const args = headless ? ['-a', '-s', '-screen 0 1600x1000x24', process.execPath, 'scripts/drive.mjs'] : ['scripts/drive.mjs'];

const res = spawnSync(cmd, args, { cwd: root, env, input: fs.readFileSync(path.join(root, 'scripts/e2e.txt')), encoding: 'utf8', timeout: 300_000 });
const output = `${res.stdout ?? ''}`;
console.log(output.trim());

const problems = [];
if (res.status !== 0) problems.push(`driver exited with ${res.status ?? res.signal}${res.error ? `: ${res.error.message}` : ''}`);
if (/\[pageerror\]|\[console\.error\]/.test(output)) problems.push('the page reported an error');
if (!fs.existsSync(exportPath) || fs.statSync(exportPath).size < 5000) problems.push('the Excel file was not written');
try {
  const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  const months = Object.values(data.months ?? {});
  if (data.doctors?.length !== 8) problems.push(`expected 8 saved doctors, found ${data.doctors?.length}`);
  if (data.doctors?.[7]?.type !== 'resident') problems.push('the resident was not saved');
  if (months.length !== 1 || Object.keys(months[0].assignments).length < 28) problems.push('the generated month was not saved');
  else if (months[0].variantId !== 2 || months[0].variants?.length !== 1 || months[0].variants[0].id !== 1) problems.push('the two variants were not saved');
  if (data.doctors?.[6]?.unavailable?.join() !== '2031-03-04,2031-03-05,2031-03-06') problems.push('the "cannot work" period was not saved');
} catch (err) {
  problems.push(`data file unreadable: ${err.message}`);
}

if (problems.length > 0) {
  console.error(`\nE2E FAILED\n- ${problems.join('\n- ')}\n(files kept in ${tmp})`);
  process.exit(1);
}
console.log(`\nE2E OK (screenshots in ${path.join(tmp, 'shots')})`);

// Drives the real app through Playwright for smoke tests and screenshots.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/drive.mjs < commands.txt
//
// One command per line on stdin:
//   ss <name>               screenshot to $SHOT_DIR/<name>.png
//   click <css>             real mouse click on the first match
//   click-text <text>       click the first button containing the text
//   fill <css> | <value>    set an input's value
//   select <css> | <value>  choose an option of a <select> ("<css> |" chooses the empty one)
//   type <text>             type on the keyboard
//   press <key>             press a key (Escape, Control+z, …)
//   wait <css>              wait for an element (20 s)
//   gone <css>              wait until an element disappears (120 s)
//   sleep <ms>
//   resize <width> <height> resize the window
//   text [css]              print innerText
//   expect <css> | <text>   fail unless the element's text contains <text>
//   absent <css>            fail if the element exists
//   eval <js>               evaluate in the page and print the JSON result
//
// Environment: APP_DIR (default: project root; point it at a packaged app's
// resources/app directory to test a build), APP_EXE (default: the dev Electron
// binary), KG_USER_DATA, KG_EXPORT_PATH, SHOT_DIR.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..');
const appDir = process.env.APP_DIR ?? root;
const exe = process.env.APP_EXE ?? path.join(root, 'node_modules/electron/dist/electron');
const shots = process.env.SHOT_DIR ?? path.join(root, 'shots');
fs.mkdirSync(shots, { recursive: true });

const packaged = Boolean(process.env.APP_EXE);
const app = await electron.launch({
  executablePath: exe,
  args: packaged ? ['--no-sandbox'] : ['--no-sandbox', appDir],
  env: { ...process.env },
  timeout: 30_000,
});
const page = await app.firstWindow();
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') console.log(`[console.${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => console.log(`[pageerror] ${e.message}`));
await page.waitForSelector('.app', { timeout: 20_000 });
console.log('launched:', page.url());

const split = (arg) => {
  const i = arg.indexOf(' | ');
  if (i >= 0) return [arg.slice(0, i), arg.slice(i + 3)];
  // "<css> |" with nothing after it: an empty value (lines are trimmed).
  return arg.endsWith(' |') ? [arg.slice(0, -2), ''] : [arg, ''];
};

const commands = {
  async ss(name) {
    const file = path.join(shots, `${name || `ss-${Date.now()}`}.png`);
    await page.screenshot({ path: file });
    console.log('screenshot:', file);
  },
  async click(sel) {
    await page.locator(sel).first().click({ timeout: 10_000 });
  },
  async 'click-text'(text) {
    await page.locator('button', { hasText: text }).first().click({ timeout: 10_000 });
  },
  async fill(arg) {
    const [sel, value] = split(arg);
    await page.locator(sel).first().fill(value, { timeout: 10_000 });
  },
  async select(arg) {
    const [sel, value] = split(arg);
    await page.locator(sel).first().selectOption(value, { timeout: 10_000 });
  },
  async type(text) {
    await page.keyboard.type(text, { delay: 15 });
  },
  async press(key) {
    await page.keyboard.press(key);
  },
  async wait(sel) {
    await page.waitForSelector(sel, { timeout: 20_000 });
  },
  async gone(sel) {
    await page.waitForSelector(sel, { state: 'detached', timeout: 120_000 });
  },
  async resize(arg) {
    const [w, h] = arg.split(/\s+/).map(Number);
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(size.w, size.h), { w, h });
    await new Promise((r) => setTimeout(r, 300));
  },
  async sleep(ms) {
    await new Promise((r) => setTimeout(r, Number(ms) || 500));
  },
  async text(sel) {
    console.log(await page.evaluate((s) => (s ? document.querySelector(s) : document.body)?.innerText ?? '(null)', sel || null));
  },
  async expect(arg) {
    const [sel, want] = split(arg);
    await page.locator(sel).filter({ hasText: want }).first().waitFor({ timeout: 10_000 });
  },
  async absent(sel) {
    if ((await page.locator(sel).count()) > 0) throw new Error(`${sel} is present`);
  },
  async eval(expr) {
    console.log(JSON.stringify(await page.evaluate(expr)));
  },
};

let failed = false;
const rl = readline.createInterface({ input: process.stdin });
for await (const raw of rl) {
  const line = raw.trim();
  if (!line || line.startsWith('#')) continue;
  const space = line.indexOf(' ');
  const cmd = space < 0 ? line : line.slice(0, space);
  const arg = space < 0 ? '' : line.slice(space + 1).trim();
  const fn = commands[cmd];
  if (!fn) {
    console.log('unknown command:', cmd);
    failed = true;
    continue;
  }
  try {
    await fn(arg);
    if (!['ss', 'text', 'eval', 'sleep'].includes(cmd)) console.log('ok:', line);
  } catch (err) {
    failed = true;
    console.log(`FAILED: ${line}\n  ${String(err.message).split('\n')[0]}`);
  }
}

await app.close().catch(() => {});
process.exit(failed ? 1 : 0);

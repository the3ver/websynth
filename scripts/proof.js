#!/usr/bin/env node
/**
 * Proof screenshot from the user's view: serves the repo over HTTP, opens a URL path in headless Chromium,
 * runs the given clicks and key presses in order like a user, then writes proof/<name>.png (ignored).
 * Exits 1 on a page error or a selector that matches nothing.
 * Usage: npm run proof -- [url-path] [--size WxH] [--click <css>]... [--press <key>]... [--hold <key>]... [--out <name>]
 *   url-path defaults to /?synth=sub1#synth (#synth skips the release notes modal, #drums opens the drum drawer)
 *   --press and --hold take Playwright key names (a, Shift+D, Space); --hold keeps the key down until the screenshot
 */
const fs = require('fs');
const path = require('path');
const { createServer } = require('./serve');

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { urlPath: '/?synth=sub1#synth', width: 1440, height: 920, out: '', steps: [] };
  let urlPathSeen = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--size') {
      const match = value().match(/^(\d+)x(\d+)$/);
      if (!match) throw new Error('--size needs WxH, e.g. 1024x768');
      opts.width = Number(match[1]);
      opts.height = Number(match[2]);
    } else if (arg === '--click') opts.steps.push({ click: value() });
    else if (arg === '--press') opts.steps.push({ press: value() });
    else if (arg === '--hold') opts.steps.push({ hold: value() });
    else if (arg === '--out') {
      opts.out = value().replace(/\.png$/i, '');
      if (!/^[\w.-]+$/.test(opts.out) || opts.out.startsWith('.')) throw new Error('--out needs a plain file name');
    } else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else if (urlPathSeen) throw new Error(`one URL path only, got a second: ${arg} (missing --click?)`);
    else {
      urlPathSeen = true;
      opts.urlPath = arg.startsWith('/') ? arg : `/${arg}`;
    }
  }
  return opts;
}

/** File name from the URL path when --out is missing: /?synth=fm#drums -> synth-fm-drums */
function defaultName(urlPath) {
  return urlPath.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '') || 'index';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = path.join(__dirname, '..', 'proof');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `${opts.out || defaultName(opts.urlPath)}.png`);

  const { chromium } = require('playwright');
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}${opts.urlPath}`;
  // Before the browser starts, so a typo in the path fails fast and the check needs no Chromium
  const status = (await fetch(url)).status;
  if (status !== 200) {
    server.close();
    throw new Error(`HTTP ${status}`);
  }
  const browser = await chromium.launch();
  const errors = [];
  try {
    const context = await browser.newContext({
      viewport: { width: opts.width, height: opts.height },
      serviceWorkers: 'block'
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    await page.goto(url, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    for (const step of opts.steps) {
      if (step.click) {
        await page.click(step.click, { timeout: 5000 });
      } else if (step.hold) {
        await page.keyboard.down(step.hold);
      } else {
        await page.keyboard.press(step.press);
      }
    }
    await page.waitForTimeout(500);
    await page.screenshot({ path: file });
  } finally {
    await browser.close();
    server.close();
  }
  if (errors.length) throw new Error(`page errors: ${errors.join(' | ')}`);
  console.log(`PROOF OK: ${path.relative(process.cwd(), file)} (${opts.width}x${opts.height}, ${opts.urlPath})`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`proof: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, defaultName };

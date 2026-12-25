/**
 * scripts/check-live.js: waits until the deployed sw.js serves the released version (deploy job), against a
 * local HTTP server.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { checkLive } = require('../scripts/check-live');

const sw = (version) => `const CACHE_VERSION = 'v${version}';\n`;

/** Serves what respond(requestNumber) returns as {status, body}; null never answers. */
async function serve(t, respond) {
  const paths = [];
  const server = http.createServer((req, res) => {
    paths.push(req.url);
    const reply = respond(paths.length);
    if (!reply) return;
    res.writeHead(reply.status || 200);
    res.end(reply.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}/websynth`, paths };
}

// green cases leave as soon as the version shows up, so their timeout only has to survive a loaded machine
const patient = { version: '1.2.3', timeoutMs: 10000, intervalMs: 20 };
const short = { version: '1.2.3', timeoutMs: 1000, intervalMs: 20 };

test('green once the live sw.js carries the version, under the base path and past the CDN cache', async (t) => {
  const { url, paths } = await serve(t, () => ({ body: sw('1.2.3') }));
  assert.deepEqual(await checkLive(url, patient), { ok: true, seen: 'v1.2.3' });
  assert.match(paths[0], /^\/websynth\/sw\.js\?live=\d+/);
});

test('keeps asking while the old version or an error page is still served', async (t) => {
  const replies = [{ body: sw('1.2.2') }, { status: 404, body: sw('1.2.3') }, { body: sw('1.2.3') }];
  const { url, paths } = await serve(t, (n) => replies[Math.min(n, replies.length) - 1]);
  assert.equal((await checkLive(url, patient)).ok, true);
  assert.equal(paths.length, 3);
  assert.equal(new Set(paths).size, 3, 'a repeated URL would be answered from the CDN cache');
});

test('red after the timeout, naming what is live', async (t) => {
  const { url } = await serve(t, () => ({ body: sw('1.2.2') }));
  assert.deepEqual(await checkLive(url, short), { ok: false, seen: 'v1.2.2' });
});

test('a request cut short at the deadline does not hide the version served before', async (t) => {
  const { url } = await serve(t, (n) => (n === 1 ? { body: sw('1.2.2') } : null));
  assert.deepEqual(await checkLive(url, short), { ok: false, seen: 'v1.2.2' });
});

test('red after the timeout when the server never answers', async (t) => {
  const { url } = await serve(t, () => null);
  const result = await checkLive(url, short);
  assert.equal(result.ok, false);
  assert.match(result.seen, /timeout|abort/i);
});

test('the command exits 0 on the version of package.json and 1 on any other', async (t) => {
  const { version } = require('../package.json');
  const { url } = await serve(t, () => ({ body: sw(version) }));
  const run = (args) =>
    new Promise((resolve) => {
      const script = path.join(__dirname, '../scripts/check-live.js');
      execFile(process.execPath, [script, ...args], (err, stdout) => resolve({ code: err ? err.code : 0, stdout }));
    });
  const green = await run([url]);
  assert.equal(green.code, 0);
  assert.match(green.stdout, new RegExp(`^LIVE OK: .*v${version}`));
  const red = await run([url, '--version', '0.0.1', '--timeout', '2', '--interval', '0.1']);
  assert.equal(red.code, 1);
  assert.match(red.stdout, new RegExp(`^LIVE FAILED: .*v0\\.0\\.1.*v${version}`));
});

test('a timeout or interval that is no positive number is refused instead of polling forever', async () => {
  const script = path.join(__dirname, '../scripts/check-live.js');
  for (const bad of [['--timeout', '30s'], ['--interval', 'x'], ['--timeout']]) {
    const result = await new Promise((resolve) => {
      execFile(process.execPath, [script, 'http://127.0.0.1:9/', ...bad], { timeout: 5000 }, (err, stdout) =>
        resolve({ code: err && err.code, stdout })
      );
    });
    assert.equal(result.code, 1, bad.join(' '));
    assert.match(result.stdout, /^LIVE FAILED: --timeout and --interval need a positive number/);
  }
});

#!/usr/bin/env node
/**
 * Proof that a release reaches users: polls the deployed sw.js until its CACHE_VERSION is the released version.
 * Used by the deploy job after Pages reports success.
 * Usage: node scripts/check-live.js <site-url> [--version X.Y.Z] [--timeout <s>] [--interval <s>]
 * Default version: package.json; default timeout 300 s. Green: "LIVE OK: ...", red: "LIVE FAILED: ...", exit 1.
 */
const { VERSION_LOCATIONS, readVersions } = require('./bump');

const SW_VERSION = VERSION_LOCATIONS.find(({ pattern }) => pattern.source.includes('CACHE_VERSION')).pattern;

/** Resolves {ok, seen}: seen is the version served last, or why there was none. */
async function checkLive(siteUrl, { version, timeoutMs = 300000, intervalMs = 10000 }) {
  const sw = new URL('sw.js', siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`);
  const deadline = Date.now() + timeoutMs;
  let seen;
  for (;;) {
    // a new query per request: the Pages CDN would otherwise repeat the old file for its max-age
    sw.search = `live=${Date.now()}`;
    try {
      const signal = AbortSignal.timeout(Math.max(1, Math.min(10000, deadline - Date.now())));
      const res = await fetch(sw, { signal, cache: 'no-store' });
      const match = res.ok ? (await res.text()).match(SW_VERSION) : null;
      seen = match ? `v${match[2]}` : `HTTP ${res.status} without CACHE_VERSION`;
    } catch (err) {
      // a request cut short at the deadline must not hide the version served before
      if (!/^v/.test(seen)) seen = err.cause ? err.cause.message : err.message;
    }
    if (seen === `v${version}`) return { ok: true, seen };
    if (Date.now() + intervalMs >= deadline) return { ok: false, seen };
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function main() {
  const [siteUrl, ...args] = process.argv.slice(2);
  const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
  if (!siteUrl) throw new Error('usage: node scripts/check-live.js <site-url>');
  const version = opt('--version', readVersions()[0].version);
  const timeoutMs = Number(opt('--timeout', 300)) * 1000;
  const intervalMs = Number(opt('--interval', 10)) * 1000;
  if (!(timeoutMs > 0 && intervalMs > 0)) throw new Error('--timeout and --interval need a positive number of seconds');
  const { ok, seen } = await checkLive(siteUrl, { version, timeoutMs, intervalMs });
  if (ok) return console.log(`LIVE OK: ${siteUrl} serves ${seen}`);
  console.log(`LIVE FAILED: ${siteUrl} did not serve v${version} within ${timeoutMs / 1000}s, last: ${seen}`);
  process.exit(1);
}

if (require.main === module) {
  main().catch((err) => {
    console.log(`LIVE FAILED: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { checkLive };

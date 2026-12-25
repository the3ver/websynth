/**
 * scripts/ipad-check.js: how a page is set up before the touch flows run, with a fake browser (the flows
 * themselves run with npm run ipad).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkProfile, IPAD_PROFILES } = require('../scripts/ipad-check');

async function setUpPage() {
  const seen = { routes: [] };
  const page = {
    route: async (pattern, handler) => seen.routes.push({ pattern, handler }),
    on() {},
    goto: async (url) => {
      seen.url = url;
    },
    evaluate: async () => ({ findings: [], metrics: {} }),
    waitForTimeout: async () => {}
  };
  const context = { addInitScript: async () => {}, newPage: async () => page, close: async () => {} };
  await checkProfile({ newContext: async () => context }, 'http://127.0.0.1:1', 'fm', IPAD_PROFILES[0]);
  return seen;
}

test('external requests get an empty answer: an aborted one is a console error in Chromium', async () => {
  const { routes } = await setUpPage();
  const [{ pattern, handler }] = routes;
  assert.match('https://fonts.googleapis.com/css2?family=Orbitron', pattern);
  assert.doesNotMatch('http://127.0.0.1:1/js/app.js', pattern);
  const calls = [];
  handler({ abort: () => calls.push(['abort']), fulfill: (reply) => calls.push(['fulfill', reply]) });
  assert.deepEqual(calls, [['fulfill', { contentType: 'text/css', body: '' }]]);
});

test('the page loads with a hash: the release notes modal opens late and would cover the keys', async () => {
  const { url } = await setUpPage();
  assert.equal(url, 'http://127.0.0.1:1/?synth=fm#synth');
});

const test = require('node:test');
const assert = require('node:assert');
const { parseArgs, defaultName } = require('../scripts/proof');

test('proof: defaults to the SUB-1 desktop view without the release notes', () => {
  const opts = parseArgs([]);
  assert.strictEqual(opts.urlPath, '/?synth=sub1#synth');
  assert.deepStrictEqual(opts.steps, []);
});

test('proof: clicks, presses and holds keep their command line order', () => {
  const opts = parseArgs([
    '?synth=fm',
    '--click',
    '#drumDrawerTab',
    '--press',
    'Space',
    '--hold',
    'a',
    '--size',
    '360x780'
  ]);
  assert.strictEqual(opts.urlPath, '/?synth=fm');
  assert.deepStrictEqual([opts.width, opts.height], [360, 780]);
  assert.deepStrictEqual(opts.steps, [{ click: '#drumDrawerTab' }, { press: 'Space' }, { hold: 'a' }]);
});

test('proof: bad arguments fail instead of shooting the wrong view', () => {
  assert.throws(() => parseArgs(['--size', '1024']), /WxH/);
  assert.throws(() => parseArgs(['--click']), /needs a value/);
  assert.throws(() => parseArgs(['--zoom', '2']), /unknown option/);
  // a forgotten --click before the selector
  assert.throws(() => parseArgs(['/?synth=fm', '#drumPlayBtn']), /one URL path/);
  assert.throws(() => parseArgs(['--out', '../index']), /plain file name/);
});

test('proof: --out takes the name with or without .png', () => {
  assert.strictEqual(parseArgs(['--out', 'chord.png']).out, 'chord');
  assert.strictEqual(parseArgs(['--out', 'chord']).out, 'chord');
});

test('proof: a URL path the server does not know exits 1 instead of shooting the 404 page', () => {
  const run = require('child_process').spawnSync(
    process.execPath,
    [require('path').join(__dirname, '..', 'scripts', 'proof.js'), '/no-such-page'],
    { encoding: 'utf8' }
  );
  assert.strictEqual(run.status, 1, run.stdout);
  assert.match(run.stderr, /HTTP 404/);
});

test('proof: file name follows the URL path', () => {
  assert.strictEqual(defaultName('/?synth=fm#drums'), 'synth-fm-drums');
  assert.strictEqual(defaultName('/'), 'index');
});

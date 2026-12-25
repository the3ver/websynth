/**
 * scripts/mutation.js: which tests run per module, the score, the report, and the sandbox `process`
 * that only the mutation run exposes. Stryker itself does not run here.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { MODULES, testFilesFor, summarize, report, parseArgs } = require('../scripts/mutation');
const { loadScripts } = require('./helpers/load-browser-script');

test('every module exists and runs its own test file', () => {
  for (const module of MODULES) {
    assert.ok(fs.existsSync(path.resolve(__dirname, '..', 'js', module)), module);
    const own = `test/${path.basename(module, '.js')}.test.js`;
    assert.ok(testFilesFor(module).includes(own), own);
  }
});

test('tests that load a module count, by script name or through the engine helper', () => {
  assert.ok(testFilesFor('arp-engine.js').includes('test/note-router.test.js'));
  assert.ok(testFilesFor('lib/lfo.js').includes('test/fx-chain.test.js'));
  assert.ok(!testFilesFor('arp-engine.js').includes('test/curves.test.js'));
  // names the modules without loading them
  assert.ok(!testFilesFor('arp-engine.js').includes('test/mutation-script.test.js'));
});

const mutant = (status) => ({
  status,
  mutatorName: 'M',
  replacement: 'x',
  location: { start: { line: 3, column: 7 } }
});

test('score counts killed and timed out mutants of all valid ones', () => {
  const mutants = ['Killed', 'Timeout', 'Survived', 'NoCoverage', 'RuntimeError'].map(mutant);
  assert.deepEqual(summarize(mutants), { killed: 1, timeout: 1, survived: 2, total: 5, score: 50 });
  assert.equal(summarize([]).score, 0);
});

test('report has one row per module and lists the survivors', () => {
  const markdown = report([
    { module: 'arp-engine.js', testFiles: ['a', 'b'], mutants: [mutant('Killed'), mutant('Survived')], seconds: 9 }
  ]);
  assert.match(markdown, /\| js\/arp-engine\.js \| 50\.0 % \| 1 \| 0 \| 1 \| 2 \| 2 \| 9 s \|/);
  assert.match(markdown, /^3:7 M -> x$/m);
});

test('arguments pick modules and concurrency, anything else is refused', () => {
  assert.deepEqual(parseArgs([]).modules, MODULES);
  assert.deepEqual(parseArgs(['--only', 'lfo', '--concurrency', '2']), { modules: ['lib/lfo.js'], concurrency: 2 });
  assert.throws(() => parseArgs(['--only', 'nope']), /unknown module/);
  assert.throws(() => parseArgs(['--fast']), /unknown argument/);
  for (const value of ['0', '1.5', 'Infinity', undefined]) {
    assert.throws(() => parseArgs(['--concurrency', value]), /unknown argument/, String(value));
  }
});

test('the vm sandbox has process only in a mutation run', () => {
  const before = process.env.MUTATION_RUN;
  try {
    delete process.env.MUTATION_RUN;
    assert.equal(loadScripts().process, undefined);
    process.env.MUTATION_RUN = '1';
    assert.equal(loadScripts().process.env, process.env);
  } finally {
    if (before === undefined) delete process.env.MUTATION_RUN;
    else process.env.MUTATION_RUN = before;
  }
});

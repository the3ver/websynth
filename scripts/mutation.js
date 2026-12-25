/**
 * Mutation testing (`npm run mutation`): Stryker with the command runner changes one module at a time and
 * runs every test file that loads it. No threshold: the run reports, it does not judge. Prints a markdown
 * table with the surviving mutants and appends it to the job summary in GitHub Actions.
 * `-- --only arp-engine` (repeatable) limits the modules, `-- --concurrency N` sets the parallel test runs.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const MODULES = ['lib/lfo.js', 'lib/voice-pool.js', 'arp-engine.js', 'note-router.js', 'lib/param-table.js'];

/**
 * Test files that load js/<module>: they name the script, or they build an engine whose script list holds it
 */
function testFilesFor(module, root = ROOT) {
  const { ENGINE_SCRIPTS } = require(path.join(root, 'test/helpers/synth-engine'));
  const inEngine = ENGINE_SCRIPTS.includes(module);
  return fs
    .readdirSync(path.join(root, 'test'))
    .filter((file) => file.endsWith('.test.js'))
    .sort()
    .filter((file) => {
      const source = fs.readFileSync(path.join(root, 'test', file), 'utf8');
      // this script's own test only names the modules
      if (file === 'mutation-script.test.js') return false;
      return source.includes(`'${module}'`) || (inEngine && source.includes("require('./helpers/synth-engine')"));
    })
    .map((file) => `test/${file}`);
}

/**
 * Counts per mutant status and the mutation score: detected (killed, timeout) of all valid mutants
 */
function summarize(mutants) {
  const count = (status) => mutants.filter((m) => m.status === status).length;
  const killed = count('Killed');
  const timeout = count('Timeout');
  const survived = count('Survived') + count('NoCoverage');
  const valid = killed + timeout + survived;
  return {
    killed,
    timeout,
    survived,
    total: mutants.length,
    score: valid ? ((killed + timeout) / valid) * 100 : 0
  };
}

function report(results) {
  const lines = [
    '## Mutation testing',
    '',
    '| Module | Score | Killed | Timeout | Survived | Mutants | Test files | Time |',
    '|---|---|---|---|---|---|---|---|'
  ];
  for (const r of results) {
    const s = summarize(r.mutants);
    lines.push(
      `| js/${r.module} | ${s.score.toFixed(1)} % | ${s.killed} | ${s.timeout} | ${s.survived} | ${s.total} | ${r.testFiles.length} | ${r.seconds} s |`
    );
  }
  for (const r of results) {
    const survivors = r.mutants.filter((m) => m.status === 'Survived' || m.status === 'NoCoverage');
    if (!survivors.length) continue;
    lines.push('', `<details><summary>js/${r.module}: ${survivors.length} surviving mutants</summary>`, '', '```');
    for (const m of survivors) {
      const replacement = String(m.replacement).replace(/\s+/g, ' ').slice(0, 60);
      lines.push(`${m.location.start.line}:${m.location.start.column} ${m.mutatorName} -> ${replacement}`);
    }
    lines.push('```', '', '</details>');
  }
  return lines.join('\n') + '\n';
}

function parseArgs(argv) {
  const only = [];
  let concurrency = Math.min(4, os.availableParallelism());
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === '--only') {
      const module = MODULES.find((m) => path.basename(m, '.js') === value);
      if (!module) throw new Error(`unknown module ${value}`);
      only.push(module);
    } else if (flag === '--concurrency' && Number.isInteger(Number(value)) && Number(value) >= 1) {
      concurrency = Number(value);
    } else {
      throw new Error(`unknown argument ${flag}`);
    }
  }
  return { modules: only.length ? only : MODULES, concurrency };
}

async function main() {
  const { modules, concurrency } = parseArgs(process.argv.slice(2));
  const { Stryker } = await import('@stryker-mutator/core');
  process.chdir(ROOT);
  // Read by test/helpers/load-browser-script.js
  process.env.MUTATION_RUN = '1';
  const results = [];
  for (const module of modules) {
    const testFiles = testFilesFor(module);
    if (!testFiles.length) throw new Error(`no test file loads js/${module}`);
    const start = Date.now();
    const mutants = await new Stryker({
      mutate: [`js/${module}`],
      testRunner: 'command',
      // one test file at a time: Stryker already runs `concurrency` commands side by side
      commandRunner: { command: `node --test --test-concurrency=1 ${testFiles.join(' ')}` },
      concurrency,
      timeoutMS: 10000,
      reporters: ['progress'],
      cleanTempDir: 'always',
      ignorePatterns: ['.claude/worktrees', 'scratch', 'proof', 'screenshots', 'reports']
    }).runMutationTest();
    results.push({ module, testFiles, mutants, seconds: Math.round((Date.now() - start) / 1000) });
  }
  const markdown = report(results);
  console.log(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { MODULES, testFilesFor, summarize, report, parseArgs };

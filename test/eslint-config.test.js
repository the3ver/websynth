/**
 * Project rules of eslint.config.js beyond the recommended set.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ESLint } = require('eslint');

const REPO = path.resolve(__dirname, '..');
const eslint = new ESLint({ cwd: REPO });

async function touchFindings(code) {
  const [result] = await eslint.lintText(code, { filePath: 'js/example.js' });
  return result.messages.filter((m) => m.ruleId === 'no-restricted-syntax').length;
}

test('touches[0] is an error: it can be another finger than the one that started here', async () => {
  assert.equal(await touchFindings('window.addEventListener("touchmove", (e) => e.touches[0].clientY);\n'), 1);
  assert.equal(await touchFindings('window.addEventListener("touchmove", ({ touches }) => touches[0]);\n'), 1);
});

test('reading the own finger from changedTouches stays allowed', async () => {
  const code =
    'window.addEventListener("touchstart", (e) => [e.changedTouches[0], Array.from(e.touches), e.touches.length]);\n';
  assert.equal(await touchFindings(code), 0);
});

// A checkout with this config and one finding in js/
function checkout(dir) {
  fs.mkdirSync(path.join(dir, 'js', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'eslint.config.js'), path.join(dir, 'eslint.config.js'));
  // 'junction' needs no admin rights on Windows; other platforms ignore the type
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  fs.writeFileSync(path.join(dir, 'js', 'a.js'), 'window.a = notDefinedAnywhere;\n');
  return dir;
}

test('worktrees below the main checkout are left to their own run', (t) => {
  const main = checkout(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-config-'))));
  t.after(() => fs.rmSync(main, { recursive: true, force: true }));
  const tree = checkout(path.join(main, '.claude', 'worktrees', 'topic'));
  const lint = (cwd) =>
    spawnSync(process.execPath, [path.join(REPO, 'node_modules', 'eslint', 'bin', 'eslint.js'), '.'], {
      cwd,
      encoding: 'utf8'
    }).stdout;
  const inMain = lint(main);
  assert.ok(inMain.includes(path.join(main, 'js', 'a.js')), inMain);
  assert.ok(!inMain.includes(tree), inMain);
  const inTree = lint(tree);
  assert.ok(inTree.includes(path.join(tree, 'js', 'a.js')), inTree);
});

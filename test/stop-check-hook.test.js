/**
 * Claude Code Stop hook (.claude/hooks/stop-check.sh): runs the check once per working-tree state,
 * exit 2 with the findings when red, lets the agent stop when a red state comes back unchanged.
 * Runs the hook in a temp git repo with a stand-in check that counts its runs.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const HOOKS = path.resolve(__dirname, '..', '.claude', 'hooks');

function tempRepo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stop-hook-')));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  // The hook only trusts the repository it lives in, so the temp repo gets its own copy
  fs.cpSync(HOOKS, path.join(dir, '.claude', 'hooks'), { recursive: true });
  const hook = path.join(dir, '.claude', 'hooks', 'stop-check.sh');
  fs.writeFileSync(path.join(dir, 'app.js'), 'one\n');
  git('add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  // Stand-in check outside the repo: counts runs, fails while the file "red" exists next to it
  const tools = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-hook-tools-'));
  const check = path.join(tools, 'check.sh');
  fs.writeFileSync(
    check,
    `pwd -P >> "${tools}/runs"; [ -e "${tools}/red" ] && { echo "CHECK FAILED: tests"; exit 1; }; echo "CHECK OK"\n`
  );
  const ran = () =>
    fs.existsSync(path.join(tools, 'runs'))
      ? fs.readFileSync(path.join(tools, 'runs'), 'utf8').split('\n').filter(Boolean)
      : [];
  const temp = [dir, tools];
  return {
    dir,
    ran,
    // a linked worktree below the main checkout, like the ones Claude Code creates
    addWorktree: () => {
      const tree = path.join(dir, '.claude', 'worktrees', 'topic');
      git('worktree', 'add', '-q', '-b', 'topic', tree);
      return tree;
    },
    tempDir: () => {
      const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stop-hook-other-')));
      temp.push(d);
      return d;
    },
    setRed: (red) =>
      red ? fs.writeFileSync(path.join(tools, 'red'), '') : fs.rmSync(path.join(tools, 'red'), { force: true }),
    runs: () => ran().length,
    // projectDir: CLAUDE_PROJECT_DIR, which stays on the start folder when the agent switches into a worktree
    hook: (input = { stop_hook_active: false }, projectDir) => {
      const env = { ...process.env, CHECK_CMD: `bash ${check}` };
      delete env.CLAUDE_PROJECT_DIR;
      if (projectDir) env.CLAUDE_PROJECT_DIR = projectDir;
      return spawnSync('bash', [hook], { cwd: dir, env, input: JSON.stringify(input), encoding: 'utf8' });
    },
    cleanup: () => temp.forEach((d) => fs.rmSync(d, { recursive: true, force: true }))
  };
}

test('green: exit 0, silent, and the same state is not checked again', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  const first = r.hook();
  assert.equal(first.status, 0);
  assert.equal(first.stdout + first.stderr, '');
  assert.equal(r.hook().status, 0);
  assert.equal(r.runs(), 1);
});

test('an edited or new file is checked again', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  r.hook();
  fs.writeFileSync(path.join(r.dir, 'app.js'), 'two\n');
  r.hook();
  fs.writeFileSync(path.join(r.dir, 'new.js'), 'three\n');
  r.hook();
  assert.equal(r.runs(), 3);
});

test('red: exit 2 with the findings on stderr', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  r.setRed(true);
  const res = r.hook();
  assert.equal(res.status, 2);
  assert.match(res.stderr, /CHECK FAILED: tests/);
});

test('red and unchanged after the agent was sent back: lets it stop without rerunning', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  r.setRed(true);
  r.hook();
  const again = r.hook({ stop_hook_active: true });
  assert.equal(again.status, 0);
  assert.equal(r.runs(), 1);
});

test('red, then fixed: the new state is checked and passes', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  r.setRed(true);
  r.hook();
  r.setRed(false);
  fs.writeFileSync(path.join(r.dir, 'app.js'), 'fixed\n');
  assert.equal(r.hook({ stop_hook_active: true }).status, 0);
  assert.equal(r.runs(), 2);
});

test('agent in a worktree: the worktree is checked, not the project folder', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  const tree = r.addWorktree();
  r.hook({ cwd: tree }, r.dir);
  fs.mkdirSync(path.join(tree, 'sub'));
  fs.writeFileSync(path.join(tree, 'sub', 'new.js'), 'two\n');
  r.hook({ cwd: path.join(tree, 'sub') }, r.dir);
  assert.deepEqual(r.ran(), [tree, tree]);
});

test('a cwd with Windows backslashes finds the worktree', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  const tree = r.addWorktree();
  r.hook({ cwd: tree.replace(/\//g, '\\') }, r.dir);
  assert.deepEqual(r.ran(), [tree]);
});

test('a cwd outside this repository and its worktrees falls back to the project folder', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  const foreign = r.tempDir();
  execFileSync('git', ['init', '-q'], { cwd: foreign });
  // a .git file that points at this repository does not make a folder one of its worktrees
  const forged = r.tempDir();
  fs.writeFileSync(path.join(forged, '.git'), `gitdir: ${path.join(r.dir, '.git')}\n`);
  const plain = r.tempDir();
  for (const [i, cwd] of [foreign, forged, plain].entries()) {
    fs.writeFileSync(path.join(r.dir, 'app.js'), `${i}\n`);
    r.hook({ cwd }, r.dir);
  }
  assert.deepEqual(r.ran(), [r.dir, r.dir, r.dir]);
});

test('a project folder from another repository is not checked either', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  const foreign = r.tempDir();
  execFileSync('git', ['init', '-q'], { cwd: foreign });
  r.hook({ cwd: foreign }, foreign);
  // falls back to the process folder, which is this repository
  assert.deepEqual(r.ran(), [r.dir]);
});

test('a project folder with Windows backslashes is found', (t) => {
  const r = tempRepo();
  t.after(r.cleanup);
  const tree = r.addWorktree();
  r.hook({}, tree.replace(/\//g, '\\'));
  assert.deepEqual(r.ran(), [tree]);
});

/**
 * Claude Code PostToolUse hook (.claude/hooks/format-on-edit.sh): Prettier on the edited JS file,
 * nothing for other files or files outside this repository and its worktrees. Runs in a temp git repo with its own
 * copy of the hook that reuses the repo's node_modules.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const HOOKS = path.join(REPO, '.claude', 'hooks');
const UGLY = 'const a = {x:"y"}\n';

// Project style and tools in a folder, as a checkout with `npm install` has them
function setUp(dir) {
  // 'junction' needs no admin rights on Windows; other platforms ignore the type
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  for (const f of ['.gitignore', '.prettierrc.json', '.prettierignore'])
    fs.copyFileSync(path.join(REPO, f), path.join(dir, f));
}

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'format-hook-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tempProject(t) {
  const dir = tempDir(t);
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  fs.cpSync(HOOKS, path.join(dir, '.claude', 'hooks'), { recursive: true });
  git('add', '.');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  setUp(dir);
  const run = (file) =>
    spawnSync('bash', [path.join(dir, '.claude', 'hooks', 'format-on-edit.sh')], {
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
      input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file } }),
      encoding: 'utf8'
    });
  const addWorktree = () => {
    const tree = path.join(dir, '.claude', 'worktrees', 'topic');
    git('worktree', 'add', '-q', '-b', 'topic', tree);
    setUp(tree);
    return tree;
  };
  return { dir, run, addWorktree };
}

const PRETTY = "const a = { x: 'y' };\n";

test('formats an edited JS file in the project style, silently', (t) => {
  const p = tempProject(t);
  const file = path.join(p.dir, 'a.js');
  fs.writeFileSync(file, UGLY);
  const res = p.run(file);
  assert.equal(res.status, 0);
  assert.equal(res.stdout + res.stderr, '');
  assert.equal(fs.readFileSync(file, 'utf8'), "const a = { x: 'y' };\n");
});

test('formats a file in a worktree with the project folder still on the main checkout', (t) => {
  const p = tempProject(t);
  const file = path.join(p.addWorktree(), 'a.js');
  fs.writeFileSync(file, UGLY);
  assert.equal(p.run(file).status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), PRETTY);
});

test('a file path with Windows backslashes is formatted', (t) => {
  const p = tempProject(t);
  const file = path.join(p.dir, 'a.js');
  fs.writeFileSync(file, UGLY);
  assert.equal(p.run(file.replace(/\//g, '\\')).status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), PRETTY);
});

test('a file reached through a symlink obeys the ignore files of its checkout', (t) => {
  const p = tempProject(t);
  const link = path.join(tempDir(t), 'link');
  fs.symlinkSync(p.dir, link, 'junction');
  // a pattern with a path: Prettier misses it when the file name leads through a symlink
  fs.appendFileSync(path.join(p.dir, '.prettierignore'), 'sub/skip.js\n');
  fs.mkdirSync(path.join(p.dir, 'sub'));
  for (const name of ['a.js', 'skip.js']) {
    fs.writeFileSync(path.join(p.dir, 'sub', name), UGLY);
    assert.equal(p.run(path.join(link, 'sub', name)).status, 0);
  }
  assert.equal(fs.readFileSync(path.join(p.dir, 'sub', 'a.js'), 'utf8'), PRETTY);
  assert.equal(fs.readFileSync(path.join(p.dir, 'sub', 'skip.js'), 'utf8'), UGLY);
});

test('runs no tool from another repository', (t) => {
  const p = tempProject(t);
  const foreign = tempDir(t);
  execFileSync('git', ['init', '-q'], { cwd: foreign });
  // stand-in for a foreign Prettier: leaves a marker when the hook runs it
  const bin = path.join(foreign, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'prettier'), `#!/bin/sh\ntouch "${foreign}/ran"\n`, { mode: 0o755 });
  const file = path.join(foreign, 'a.js');
  fs.writeFileSync(file, UGLY);
  assert.equal(p.run(file).status, 0);
  assert.equal(fs.existsSync(path.join(foreign, 'ran')), false);
  assert.equal(fs.readFileSync(file, 'utf8'), UGLY);
});

test('leaves other file types and files outside the project alone', (t) => {
  const p = tempProject(t);
  const html = path.join(p.dir, 'page.html');
  fs.writeFileSync(html, '<p>  x  </p>');
  const outside = path.join(os.tmpdir(), `outside-${process.pid}.js`);
  fs.writeFileSync(outside, UGLY);
  t.after(() => fs.rmSync(outside, { force: true }));
  assert.equal(p.run(html).status, 0);
  assert.equal(p.run(outside).status, 0);
  assert.equal(fs.readFileSync(html, 'utf8'), '<p>  x  </p>');
  assert.equal(fs.readFileSync(outside, 'utf8'), UGLY);
});

test('a file that does not parse is left as it is and the agent is not blocked', (t) => {
  const p = tempProject(t);
  const file = path.join(p.dir, 'broken.js');
  fs.writeFileSync(file, 'const = ;\n');
  assert.equal(p.run(file).status, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), 'const = ;\n');
});

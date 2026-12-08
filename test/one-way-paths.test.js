/**
 * .claude/one-way-paths (read by the home repo's merge gate) lists every file that defines what users have stored:
 * localStorage keys and the mod matrix ids inside saved presets. A new file with such a definition needs a line there.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const STORED_FORMAT = /localStorage|storageKey|_MOD_SOURCES =|_MOD_TARGETS =/;

function jsFiles(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return jsFiles(rel);
    return entry.name.endsWith('.js') ? [rel] : [];
  });
}

test('one-way-paths: every file defining stored keys or ids is listed', () => {
  const listed = fs
    .readFileSync(path.join(ROOT, '.claude', 'one-way-paths'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && !line.startsWith('@'));
  const defining = jsFiles('js').filter((file) => STORED_FORMAT.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));
  assert.ok(defining.length >= 4, 'the marker still finds the storage files');
  assert.deepStrictEqual(
    defining.filter((file) => !listed.includes(file)),
    []
  );
});

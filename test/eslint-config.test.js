/**
 * Project rules of eslint.config.js beyond the recommended set.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { ESLint } = require('eslint');

const eslint = new ESLint({ cwd: path.resolve(__dirname, '..') });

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

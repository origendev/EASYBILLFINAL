const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '../css/styles.css'), 'utf8');
const token = name => (css.match(new RegExp(`--${name}:\\s*([^;]+);`)) || [])[1]?.trim();

test('Midnight and Blue palette is defined once, with the approved hex codes', () => {
  assert.equal(token('jade-deep'), '#0B1220');
  assert.equal(token('jade-primary'), '#165DFF');
  assert.equal(token('jade-soft'), '#A8C4FF');
  assert.equal(token('jade-light'), '#F0F4FA');
  assert.equal(token('jade-ink'), '#101828');
  for (const name of ['jade-deep', 'jade-primary', 'jade-soft', 'jade-light', 'jade-ink']) {
    assert.equal((css.match(new RegExp(`--${name}:\\s*#`, 'g')) || []).length, 1, `${name} must be defined exactly once`);
  }
});

test('sidebar and header use Midnight, primary buttons use Blue', () => {
  assert.match(css, /\.sidebar \{\s*background: var\(--jade-deep\);/);
  assert.match(css, /\.page-header \{\s*background: var\(--jade-deep\);/);
  assert.equal(token('accent'), 'var(--jade-primary)');
  assert.equal(token('accent-dark'), 'var(--jade-pressed)');
  assert.equal(token('bg-primary'), 'var(--jade-light)');
  assert.equal(token('text-primary'), 'var(--jade-ink)');
});

test('old brand greens are gone from the shared stylesheet and the dashboard', () => {
  for (const old of ['#004d3b', '#026b12', '#059669', '#10b981', '#34d399', '#065f46', '#3f542b', '#687c3e', '#a7b58a', '#edf2e6', '--nav-emerald']) {
    assert.ok(!css.toLowerCase().includes(old), `${old} should no longer appear in css/styles.css`);
  }
  assert.ok(!fs.readFileSync(path.join(__dirname, '../js/dashboard.js'), 'utf8').includes('rgba(89, 107, 34'));
});

test('destructive buttons stay red and are not styled with the brand blue', () => {
  const danger = css.match(/\.btn-danger \{[^}]*\}/g).pop();
  assert.match(danger, /rgba\(220, 38, 38/);
  assert.doesNotMatch(danger, /jade/);
});

test('empty required fields are not styled as invalid', () => {
  assert.doesNotMatch(css, /:invalid:not\(:placeholder-shown\)/);
});

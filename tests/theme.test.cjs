const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '../css/styles.css'), 'utf8');
const token = name => (css.match(new RegExp(`--${name}:\\s*([^;]+);`)) || [])[1]?.trim();

test('Jade palette is defined once, with the official hex codes', () => {
  assert.equal(token('jade-deep'), '#3F542B');
  assert.equal(token('jade-primary'), '#687C3E');
  assert.equal(token('jade-soft'), '#A7B58A');
  assert.equal(token('jade-light'), '#EDF2E6');
  assert.equal(token('jade-ink'), '#263126');
  for (const name of ['jade-deep', 'jade-primary', 'jade-soft', 'jade-light', 'jade-ink']) {
    assert.equal((css.match(new RegExp(`--${name}:\\s*#`, 'g')) || []).length, 1, `${name} must be defined exactly once`);
  }
});

test('sidebar uses Deep Jade, header uses Primary Jade, primary buttons use the brand accent', () => {
  assert.match(css, /\.sidebar \{\s*background: var\(--jade-deep\);/);
  assert.match(css, /\.page-header \{\s*background: var\(--jade-primary\);/);
  assert.equal(token('accent'), 'var(--jade-primary)');
  assert.equal(token('accent-dark'), 'var(--jade-deep)');
  assert.equal(token('bg-primary'), 'var(--jade-light)');
  assert.equal(token('text-primary'), 'var(--jade-ink)');
});

test('old brand greens are gone from the shared stylesheet and the dashboard', () => {
  for (const old of ['#004d3b', '#026b12', '#059669', '#10b981', '#34d399', '#065f46', '--nav-emerald']) {
    assert.ok(!css.toLowerCase().includes(old), `${old} should no longer appear in css/styles.css`);
  }
  assert.ok(!fs.readFileSync(path.join(__dirname, '../js/dashboard.js'), 'utf8').includes('rgba(89, 107, 34'));
});

test('destructive buttons stay red and are not styled with the brand green', () => {
  const danger = css.match(/\.btn-danger \{[^}]*\}/g).pop();
  assert.match(danger, /rgba\(220, 38, 38/);
  assert.doesNotMatch(danger, /jade/);
});

test('empty required fields are not styled as invalid', () => {
  assert.doesNotMatch(css, /:invalid:not\(:placeholder-shown\)/);
});

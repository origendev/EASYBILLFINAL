const test = require('node:test');
const assert = require('node:assert/strict');
require('../js/subscription-domain.js');
const S = globalThis.EasyBillSubscriptionDomain;
const day = 86400000;

test('subscription status includes exactly three grace days and respects full suspension', () => {
  const expiry = Date.UTC(2026, 0, 10);
  assert.equal(S.classify(expiry, 'normal', expiry), 'active');
  assert.equal(S.classify(expiry, 'normal', expiry + 2 * day), 'grace');
  assert.equal(S.classify(expiry, 'normal', expiry + 3 * day), 'grace');
  assert.equal(S.classify(expiry, 'normal', expiry + 3 * day + 1), 'expired');
  assert.equal(S.classify(expiry, 'blocked', expiry), 'suspended');
});

test('renewal starts at old expiry through grace and at payment time after grace', () => {
  const expiry = Date.UTC(2026, 0, 10), paid = expiry + day;
  assert.equal(S.renewalStart(expiry, paid).getTime(), expiry);
  assert.equal(S.renewalStart(expiry, expiry + 3 * day).getTime(), expiry);
  assert.equal(S.renewalStart(expiry, expiry + 3 * day + 1).getTime(), expiry + 3 * day + 1);
});

test('custom plan duration and reminder schedule are bounded and deterministic', () => {
  const start = Date.UTC(2026, 0, 1);
  assert.equal(S.expiryFrom(start, 90).getTime(), start + 90 * day);
  assert.throws(() => S.expiryFrom(start, 0));
  assert.deepEqual([7,3,1,0,-1,-2,-3,-4,-5].map(S.reminderForDay), ['expiry-7','expiry-3','expiry-1','expiry-0','grace-1','grace-2','grace-3','grace-ended',null]);
});

const assert = require('node:assert/strict');
const test = require('node:test');

test('v2 phone entry follows the server order format', async () => {
  const { normalizeCheckoutPhone } = await import('../../site-v2/assets/checkout.js');
  assert.equal(normalizeCheckoutPhone('+7 (921) 000-00-00'), '+79210000000');
  assert.equal(normalizeCheckoutPhone('8 (921) 000-00-00'), '+79210000000');
  for (const value of ['12345678901234567890', '+7 921', '++79210000000', '+7921000000a', '', null]) {
    assert.equal(normalizeCheckoutPhone(value), null);
  }
});

test('v2 only confirms whole portions between 50 and 2,000 grams', async () => {
  const { validWeight } = await import('../../site-v2/assets/checkout.js');
  for (const value of [50, 350, 2000]) assert.equal(validWeight(value), true);
  for (const value of [49, 350.5, 2001, '350', null, NaN]) assert.equal(validWeight(value), false);
});

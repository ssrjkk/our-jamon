const test = require('node:test');
const assert = require('node:assert/strict');
const { createSystem } = require('./helpers.cjs');

test('T-Bank base URL: production by default, sandbox only by explicit flag', () => {
  const s = createSystem({
    env: {
      SHOP_MODE: 'live',
      SHOP_URL: 'https://shop.example.test',
      TBANK_TERMINAL_KEY: 'terminal',
      TBANK_PASSWORD: 'password',
      TBANK_TAXATION: 'usn_income',
      TBANK_VAT: 'none',
    },
  });
  try {
    const tbank = s.load('lib/tbank.ts');
    assert.equal(tbank.tbankApiBase(), 'https://securepay.tinkoff.ru/v2');

    process.env.TBANK_SANDBOX = '1';
    assert.throws(
      () => tbank.tbankApiBase(),
      /TBANK_SANDBOX=1 is forbidden when SHOP_MODE=live/,
      'sandbox включился в боевом режиме без отдельного разрешения',
    );

    process.env.TBANK_ALLOW_SANDBOX_IN_PROD = '1';
    assert.equal(tbank.tbankApiBase(), 'https://rest-api-test.tinkoff.ru/v2');

    process.env.TBANK_BASE_URL = 'https://securepay.tinkoff.ru/v2';
    assert.throws(
      () => tbank.tbankApiBase(),
      /requires the T-Bank sandbox host/,
      'sandbox-флаг ушёл в боевой host',
    );

    delete process.env.TBANK_SANDBOX;
    delete process.env.TBANK_ALLOW_SANDBOX_IN_PROD;
    delete process.env.TBANK_BASE_URL;
    process.env.TBANK_BASE_URL = 'https://rest-api-test.tinkoff.ru/v2';
    assert.throws(
      () => tbank.tbankApiBase(),
      /points to the T-Bank sandbox but TBANK_SANDBOX is not 1/,
      'боевой режим молча пошёл в тестовый контур',
    );

    process.env.TBANK_BASE_URL = 'http://securepay.tinkoff.ru/v2';
    assert.throws(
      () => tbank.tbankApiBase(),
      /must be an absolute HTTPS URL/,
      'небезопасный HTTP-адрес банка прошёл проверку',
    );

    process.env.TBANK_BASE_URL = 'https://securepay.tinkoff.ru/v2';
    process.env.SHOP_MODE = 'demo';
    process.env.TBANK_SANDBOX = '1';
    process.env.TBANK_BASE_URL = 'https://rest-api-test.tinkoff.ru/v2';
    assert.equal(tbank.tbankApiBase(), 'https://rest-api-test.tinkoff.ru/v2',
      'demo-режим должен явно разрешать sandbox-контур');
  } finally {
    s.cleanup();
  }
});

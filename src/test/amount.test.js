'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseYuanInput } = require('../core/amount');

test('plain digits', () => {
  assert.strictEqual(parseYuanInput('6420'), 6420);
});

test('thousand separators', () => {
  assert.strictEqual(parseYuanInput('27,365'), 27365);
});

test('full-width digits (中文输入法)', () => {
  assert.strictEqual(parseYuanInput('６４２０'), 6420);
  assert.strictEqual(parseYuanInput('６,４２０'), 6420);
});

test('U+2212 minus (界面显示用的负号，可以直接改)', () => {
  assert.strictEqual(parseYuanInput('−27,365'), -27365);
});

test('ascii minus', () => {
  assert.strictEqual(parseYuanInput('-27365'), -27365);
});

test('full-width minus', () => {
  assert.strictEqual(parseYuanInput('－27365'), -27365);
});

test('欠 prefix and 元 suffix', () => {
  assert.strictEqual(parseYuanInput('欠 2400'), 2400);
  assert.strictEqual(parseYuanInput('6420元'), 6420);
  assert.strictEqual(parseYuanInput('6420块'), 6420);
});

test('currency symbols and spaces', () => {
  assert.strictEqual(parseYuanInput('¥ 6420'), 6420);
  assert.strictEqual(parseYuanInput('￥6420'), 6420);
});

test('decimals', () => {
  assert.strictEqual(parseYuanInput('6420.5'), 6420.5);
  assert.strictEqual(parseYuanInput('−27,365.25'), -27365.25);
});

test('empty or blank → null (安静还原，不弹提示)', () => {
  assert.strictEqual(parseYuanInput(''), null);
  assert.strictEqual(parseYuanInput('   '), null);
});

test('garbage → null', () => {
  assert.strictEqual(parseYuanInput('abc'), null);
  assert.strictEqual(parseYuanInput('12ab34'), null);
  assert.strictEqual(parseYuanInput(null), null);
  assert.strictEqual(parseYuanInput(undefined), null);
});

test('lone sign → null', () => {
  assert.strictEqual(parseYuanInput('-'), null);
  assert.strictEqual(parseYuanInput('+'), null);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ai = require('../main/ai');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'guanlan-ai-'));
}

test('没配 Key 时直接回退，不联网、不抛错', async () => {
  const dir = tempDir();
  ai.init(dir);
  assert.equal(ai.status().configured, false);

  const r = await ai.encourage({ text: '今天把账理清了', date: '2026-11-27', facts: {} });
  assert.equal(r.ok, false);
  assert.equal(r.reason, '还没填 Key');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('setKey 只回状态，返回值里不含 Key 本身', () => {
  const dir = tempDir();
  ai.init(dir);

  const r = ai.setKey('sk-this-must-not-leak');
  assert.equal(r.ok, true);
  assert.equal(r.configured, true);
  assert.ok(!JSON.stringify(r).includes('sk-this-must-not-leak'));
  assert.ok(r.model);

  assert.ok(
    fs.existsSync(path.join(dir, 'ai-key.txt'))
    || fs.existsSync(path.join(dir, 'ai-key.bin')),
    'Key 应落在独立文件，而不是账目数据里',
  );

  const cleared = ai.clearKey();
  assert.equal(cleared.ok, true);
  assert.equal(cleared.configured, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('空 Key 不会被写进去', () => {
  const dir = tempDir();
  ai.init(dir);
  const r = ai.setKey('   ');
  assert.equal(r.ok, false);
  assert.equal(ai.status().configured, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

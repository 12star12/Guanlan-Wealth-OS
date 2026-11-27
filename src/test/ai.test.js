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
  assert.ok(r.reason && r.reason.length > 0);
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
    fs.existsSync(path.join(dir, 'ai-key.json'))
    || fs.existsSync(path.join(dir, 'ai-key.txt'))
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

/** 回归「apikey 压根留不住」：换一次 init（等价于重启应用）仍要读得回来 */
test('重启后 Key 仍在 —— 主存不依赖系统密钥环', () => {
  const dir = tempDir();
  ai.init(dir);
  const KEY = 'sk-restart-must-survive';
  assert.equal(ai.setKey(KEY).ok, true);
  assert.equal(ai.readKey(), KEY);

  // 模拟重启：只重新 init，不重新 setKey
  ai.init(dir);
  assert.equal(ai.status().configured, true, '重开后应显示已接上');
  assert.equal(ai.readKey(), KEY, '重开后 Key 要一模一样');
  assert.equal(ai.status().storage, '本机文件');

  // 加密副本丢了也不能影响（系统密钥环不可用的常见情形）
  const enc = path.join(dir, 'ai-key.bin');
  if (fs.existsSync(enc)) fs.unlinkSync(enc);
  ai.init(dir);
  assert.equal(ai.readKey(), KEY, '删掉加密副本后仍要读得回来');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('clearKey 清掉全部三份文件，不留下旧 Key', () => {
  const dir = tempDir();
  ai.init(dir);
  ai.setKey('sk-clear-me');
  ai.clearKey();
  assert.equal(ai.status().configured, false);
  for (const name of ['ai-key.json', 'ai-key.txt', 'ai-key.bin']) {
    assert.ok(!fs.existsSync(path.join(dir, name)), `${name} 应被清掉`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

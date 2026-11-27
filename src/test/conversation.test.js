'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('../main/store');

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guanlan-conv-'));
  const file = path.join(dir, 'guanlan.json');
  const s = new Store(file);
  s.load();
  return { s, dir, file };
}

function done(dir) { fs.rmSync(dir, { recursive: true, force: true }); }

test('老数据自动补 conversations，不覆盖已有日记与账目', () => {
  const { s, dir, file } = fresh();
  s.saveJournal({ date: '2026-11-20', text: '旧的一篇' });
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete raw.conversations;
  fs.writeFileSync(file, JSON.stringify(raw), 'utf8');

  const s2 = new Store(file);
  s2.load();
  assert.ok(Array.isArray(s2.conversations));
  assert.equal(s2.journals.length, 1, '补字段不能弄丢日记');

  const s3 = new Store(file);
  s3.load();
  assert.equal(s3.journals[0].text, '旧的一篇');
  done(dir);
});

test('对话按天存，且完全不进复式记账', () => {
  const { s, dir } = fresh();
  const before = s.transactions.length;
  s.appendTurn('2026-11-27', { role: 'user', text: '有点慌' });
  s.appendTurn('2026-11-27', { role: 'guide', text: '这份慌我收到了。', source: 'local' });
  s.appendTurn('2026-11-26', { role: 'user', text: '昨天那句' });

  assert.equal(s.getConversation('2026-11-27').turns.length, 2);
  assert.equal(s.getConversation('2026-11-26').turns.length, 1);
  assert.equal(s.transactions.length, before, '对话不是交易');

  // 重启后仍在
  const again = new Store(dir + '/guanlan.json');
  again.load();
  assert.equal(again.getConversation('2026-11-27').turns.length, 2);
  done(dir);
});

test('AI 按 id 替换指定轮，不会覆盖用户后来说的话', () => {
  const { s, dir } = fresh();
  let turns = s.appendTurn('2026-11-27', { role: 'guide', text: '本地 A', source: 'local' });
  const idA = turns[turns.length - 1].id;
  s.appendTurn('2026-11-27', { role: 'user', text: '再补一句' });
  turns = s.appendTurn('2026-11-27', { role: 'guide', text: '本地 B', source: 'local' });
  const idB = turns[turns.length - 1].id;

  // 第一轮 AI 慢慢回来，此时用户已经说了第二句
  const after = s.replaceGuide('2026-11-27', idA, 'AI 换过的 A', 'ai');
  assert.equal(after[0].text, 'AI 换过的 A');
  assert.equal(after[0].source, 'ai');
  assert.equal(after[2].text, '本地 B', '后面的轮不能被第一轮覆盖');
  assert.equal(after[2].source, 'local');

  const afterB = s.replaceGuide('2026-11-27', idB, 'AI 换过的 B', 'ai');
  assert.equal(afterB[0].text, 'AI 换过的 A');
  assert.equal(afterB[2].text, 'AI 换过的 B');
  assert.equal(s.replaceGuide('2026-11-27', 'not-exist', 'x', 'ai'), null);
  done(dir);
});

test('清空某天对话不影响其他天、也不删日记', () => {
  const { s, dir } = fresh();
  s.saveJournal({ date: '2026-11-27', text: '今天的日记' });
  s.appendTurn('2026-11-27', { role: 'user', text: '今天' });
  s.appendTurn('2026-11-26', { role: 'user', text: '昨天' });

  s.clearConversation('2026-11-27');
  assert.equal(s.getConversation('2026-11-27').turns.length, 0);
  assert.equal(s.getConversation('2026-11-26').turns.length, 1);
  assert.equal(s.journals.length, 1, '日记正文还在');
  done(dir);
});

test('不追问开关默认关，设置后重启仍在', () => {
  const { s, dir, file } = fresh();
  assert.equal(s.getSettings().talkAsk, false, '新数据默认不追问');
  assert.equal(s.setTalkAsk(true).talkAsk, true);

  const again = new Store(file);
  again.load();
  assert.equal(again.getSettings().talkAsk, true, '开关要落盘，重开还在');
  done(dir);
});

test('老数据补 settings 时不弄丢日记与对话，且默认不追问', () => {
  const { s, dir, file } = fresh();
  s.saveJournal({ date: '2026-11-27', text: '今天的日记' });
  s.appendTurn('2026-11-27', { role: 'user', text: '有点慌' });

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete raw.settings;
  fs.writeFileSync(file, JSON.stringify(raw), 'utf8');

  const s2 = new Store(file);
  s2.load();
  assert.equal(s2.getSettings().talkAsk, false, '老数据补齐时默认关，别突然开始追问');
  assert.equal(s2.journals.length, 1, '补字段不能弄丢日记');
  assert.equal(s2.getConversation('2026-11-27').turns.length, 1, '对话也还在');
  done(dir);
});

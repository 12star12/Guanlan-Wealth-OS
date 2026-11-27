'use strict';

const test = require('node:test');
const assert = require('node:assert');

const j = require('../core/journal');

const FACTS = {
  incomeCount: 2,
  incomeSources: 2,
  gains: ['力气', '安身'],
  journalDays: 3,
};

/* ---------------- 校验 ---------------- */

test('validateJournal：正常输入会去掉首尾空白', () => {
  const r = j.validateJournal({ date: '2026-11-27', text: '  今天把账理清了  ' });
  assert.equal(r.ok, true);
  assert.equal(r.text, '今天把账理清了');
});

test('validateJournal：拒绝空正文、坏日期、超长', () => {
  assert.equal(j.validateJournal({ date: '2026-11-27', text: '   ' }).ok, false);
  assert.equal(j.validateJournal({ date: '2026/11/27', text: '写了' }).ok, false);
  assert.equal(j.validateJournal({ date: '2026-11-27', text: '啊'.repeat(5001) }).ok, false);
});

/* ---------------- 连续天数 ---------------- */

test('streak：没有日记为 0，连续三天为 3', () => {
  assert.equal(j.streak([], '2026-11-27'), 0);
  const days = ['2026-11-25', '2026-11-26', '2026-11-27'].map((date) => ({ date }));
  assert.equal(j.streak(days, '2026-11-27'), 3);
});

test('streak：断档只数最近一段，同一天重复写不重复计数', () => {
  const days = ['2026-11-20', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-27']
    .map((date) => ({ date }));
  assert.equal(j.streak(days, '2026-11-27'), 3);
});

/* ---------------- 事实摘要 ---------------- */

test('factsBrief：摆事实，不带金额', () => {
  const b = j.factsBrief(FACTS);
  assert.equal(b.lines.length, 3);
  assert.ok(b.text.includes('2 笔进账'));
  assert.ok(b.text.includes('力气'));
  assert.ok(b.text.includes('连续写下第 3 天'));
  assert.ok(!/[¥￥\d,]+元/.test(b.text));
});

test('factsBrief：没有账目时给一句起始语', () => {
  assert.equal(j.factsBrief({}).lines.length, 0);
  assert.ok(j.factsBrief({}).text.includes('还没有记下账目'));
});

/* ---------------- 本地鼓励 ---------------- */

test('localEncouragement：不触发任何语气禁用词', () => {
  const s = j.localEncouragement({ text: '今天记了账', facts: FACTS, journals: [], today: '2026-11-27' });
  for (const w of j.BANNED) assert.ok(!s.includes(w), `不该出现「${w}」：${s}`);
  assert.ok(s.includes('2 笔进账'));
});

test('localEncouragement：疲惫时先接住，再回到事实', () => {
  const s = j.localEncouragement({ text: '今天有点累，也很焦虑', facts: FACTS, journals: [] });
  assert.ok(s.startsWith('今天不容易'));
  assert.ok(s.includes('力气'));
});

test('localEncouragement：顺利时先记下顺当，不吹捧', () => {
  const s = j.localEncouragement({ text: '今天挺顺利，心里踏实', facts: FACTS, journals: [] });
  assert.ok(s.startsWith('今天这份顺当'));
});

test('localEncouragement：语气强度不随金额变化', () => {
  const base = { text: '今天记了账', journals: [], today: '2026-11-27' };
  const a = j.localEncouragement({ ...base, facts: { ...FACTS, incomeAmountFen: 100 } });
  const b = j.localEncouragement({ ...base, facts: { ...FACTS, incomeAmountFen: 999999999 } });
  assert.equal(a, b);
});

test('localEncouragement：没账可依时也能独立站得住', () => {
  const s = j.localEncouragement({ text: '开始写日记', facts: {}, journals: [] });
  assert.ok(s.includes('有据可查'));
  assert.ok(s.length < 100);
});

/* ---------------- AI 提示词与清洗 ---------------- */

test('buildPrompt：把事实、正文和语气规则都交给模型', () => {
  const p = j.buildPrompt({ text: '今天买了书', date: '2026-11-27', facts: FACTS });
  assert.ok(p.system.includes('不编造'));
  assert.ok(p.system.includes('禁用词'));
  assert.ok(p.user.includes('2 笔进账'));
  assert.ok(p.user.includes('今天买了书'));
});

test('sanitizeAI：压成一行、去掉 markdown、限长', () => {
  const raw = '**今天记下了。**\n这个月 2 笔进账，来自 2 个来源。';
  const s = j.sanitizeAI(raw);
  assert.ok(!s.includes('\n'));
  assert.ok(!s.includes('*'));
  assert.ok(s.length <= 100);
});

test('sanitizeAI：命中禁用词或空内容一律判不合格（触发本地回退）', () => {
  assert.equal(j.sanitizeAI('你已经很棒了，继续加油！'), null);
  assert.equal(j.sanitizeAI(''), null);
  assert.equal(j.sanitizeAI(null), null);
  assert.equal(j.sanitizeAI('   '), null);
});

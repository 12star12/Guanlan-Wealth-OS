'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { monthIncome, incomePraise, valueBoard } = require('../core/value');
const { buildDashboard } = require('../core/dashboard');
const { assess } = require('../core/feedback');

const ACCOUNTS = [
  { id: 'bank', name: '银行卡', type: 'asset', isLiquid: true },
  { id: 'salary', name: '工资', type: 'income' },
  { id: 'side', name: '副业收入', type: 'income' },
  { id: 'food', name: '餐饮', type: 'expense', nature: 'living' },
  { id: 'life', name: '日用', type: 'expense', nature: 'living' },
  { id: 'growth', name: '成长', type: 'expense', nature: 'growth' },
  { id: 'fun', name: '娱乐', type: 'expense', nature: 'leisure' },
];

function tx(id, at, kind, entries, note) {
  return { id, at, kind, note: note || id, entries };
}
function income(id, at, src, amt) {
  return tx(id, at, 'income', [{ accountId: 'bank', amount: amt }, { accountId: src, amount: -amt }]);
}
function expense(id, at, cat, amt, note) {
  return tx(id, at, 'expense', [{ accountId: 'bank', amount: -amt }, { accountId: cat, amount: amt }], note);
}

const FROM = '2026-11-01';
const TO = '2026-12-01';
const NOW = new Date(2026, 10, 27);

test('本月收入：只数本月、只数收入、期初不算', () => {
  const txs = [
    tx('o', '2026-10-01T00:00:00', 'opening', [
      { accountId: 'bank', amount: 100000 }, { accountId: 'salary', amount: -100000 },
    ]),
    income('a', '2026-10-20T10:00:00', 'salary', 500000),
    income('b', '2026-11-05T10:00:00', 'salary', 850000),
    income('c', '2026-11-16T10:00:00', 'side', 32000),
  ];
  const r = monthIncome(txs, ACCOUNTS, FROM, TO);
  assert.equal(r.count, 2);
  assert.equal(r.amount, 882000);
  assert.equal(r.sources, 2);
});

test('表扬：有一笔收入就有一句表扬，且不带金额', () => {
  const one = incomePraise({ count: 1, sources: 1 });
  const many = incomePraise({ count: 3, sources: 1 });
  const multi = incomePraise({ count: 3, sources: 2 });
  assert.ok(one.length > 0);
  assert.ok(many.length > 0);
  assert.ok(multi.includes('2 个来源'));
  assert.equal(incomePraise({ count: 0, sources: 0 }), '');
  for (const s of [one, many, multi]) {
    assert.ok(!s.includes('¥'), '金额由界面单独摆，表扬里不带钱数');
    assert.ok(!s.includes('太棒'), '不靠感叹式形容词');
  }
});

test('表扬强度不随金额变化：5 元和 5 万是同一句', () => {
  const small = incomePraise(monthIncome([income('a', '2026-11-05T10:00:00', 'salary', 500)], ACCOUNTS, FROM, TO));
  const big = incomePraise(monthIncome([income('a', '2026-11-05T10:00:00', 'salary', 5000000)], ACCOUNTS, FROM, TO));
  assert.equal(small, big);
});

test('价值板：收入与支出并排，金额与收获都在', () => {
  const txs = [
    income('a', '2026-11-05T10:00:00', 'salary', 850000),
    expense('b', '2026-11-06T12:00:00', 'food', 2500),
    expense('c', '2026-11-07T12:00:00', 'growth', 8900),
  ];
  const d = buildDashboard({ accounts: ACCOUNTS, transactions: txs, now: NOW });
  assert.equal(d.value.income.amount, 850000);
  assert.ok(d.value.income.praise, '有进账就必须有表扬');
  assert.equal(d.value.expense.amount, 11400);
  assert.deepEqual(d.value.expense.gains.map((g) => g.label), ['能力', '力气']);
  assert.ok(d.value.expense.gains.every((g) => g.amount > 0), '每项收获都带金额');
});

test('价值板：本月只记收入时，支出侧空但收入侧仍有表扬', () => {
  const txs = [income('a', '2026-11-05T10:00:00', 'side', 32000)];
  const d = buildDashboard({ accounts: ACCOUNTS, transactions: txs, now: NOW });
  assert.ok(d.value.income.praise, '不能因为没支出就整块消失');
  assert.equal(d.value.expense.amount, 0);
  assert.deepEqual(d.value.expense.gains, []);
});

test('每一类花销都带收获，包括只换来心情的那一类', () => {
  const cases = [['food', '力气'], ['life', '安身'], ['growth', '能力'], ['fun', '心情']];
  for (const [cat, label] of cases) {
    const t = expense('x', '2026-11-06T12:00:00', cat, 2500);
    const d = buildDashboard({ accounts: ACCOUNTS, transactions: [t], now: NOW });
    assert.ok(d.value.expense.gains.some((g) => g.label === label), `${cat} 应换来「${label}」`);
  }
});

test('收入回执：大字明确表扬，且事实行带肯定', () => {
  const t = income('a', '2026-11-14T10:00:00', 'side', 32000);
  const r = assess({ tx: t, accounts: ACCOUNTS, transactions: [t], now: NOW });
  assert.equal(r.kicker, '挣 回 来');
  assert.equal(r.title, '自己挣的');
  assert.ok(r.lines.join('').includes('自己挣来的'), '要有一句明确的肯定，不只是登记');
  assert.ok(!r.lines.join('').includes('太棒'), '仍然不靠感叹式表扬');
});

test('收入回执：表扬强度不因金额变化', () => {
  const mk = (amt) => {
    const t1 = income('a', '2026-11-01T10:00:00', 'side', amt);
    const t2 = income('b', '2026-11-08T10:00:00', 'side', amt);
    return assess({ tx: t2, accounts: ACCOUNTS, transactions: [t1, t2], now: NOW });
  };
  const a = mk(500), b = mk(500000);
  assert.equal(a.title, b.title);
  assert.deepEqual(a.lines, b.lines);
});

test('流水每行都带 gain 标注（转账/调整除外）', () => {
  const txs = [
    income('a', '2026-11-05T10:00:00', 'salary', 850000),
    expense('b', '2026-11-06T12:00:00', 'food', 2500),
  ];
  const d = buildDashboard({ accounts: ACCOUNTS, transactions: txs, now: NOW });
  assert.equal(d.recent[0].gain, '力气');
  assert.equal(d.recent[1].gain, '能力换成了钱');
});

test('表扬与收获都不说教、不评判、不预测', () => {
  const banned = ['失败', '糟糕', '应该', '必须', '建议', '浪费', '不该', '太多', '太少', '警告', '注意', '努力', '值得', '投资'];
  const txs = [
    income('a', '2026-11-05T10:00:00', 'salary', 850000),
    expense('b', '2026-11-06T12:00:00', 'fun', 9400),
  ];
  const d = buildDashboard({ accounts: ACCOUNTS, transactions: txs, now: NOW });
  const text = d.value.income.praise
    + d.value.expense.gains.map((g) => g.label + g.line).join('');
  for (const w of banned) assert.ok(!text.includes(w), `不应出现「${w}」`);
});

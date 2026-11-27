'use strict';

/**
 * 钱 ↔ 价值 —— 把「表扬」和「收获」从一次性回执里搬出来
 *
 * 回执只在点「记下」那一瞬出现，切走就没了。可用户要的是
 * 「让客户看到自己的钱和价值」：任何一天打开应用，都能看见
 * 这个月挣回多少、花出去的钱换来了什么。所以这里算的是**常驻**数据。
 *
 * 两条底线（沿用既有约定）：
 *   - 表扬靠事实（次数、来源数），不靠形容词，强度不随金额变化
 *   - 每一类支出都有收获，包括只换来心情的那一类；不评价、不预测
 */

const ledger = require('./ledger');
const gains = require('./gains');

/** 本月收入的事实：笔数、金额（分）、来源数 */
function monthIncome(transactions, accounts, from, to) {
  const incomeIds = new Set(
    accounts.filter((a) => a.type === 'income').map((a) => a.id),
  );
  let count = 0;
  let amount = 0;
  const sources = new Set();

  for (const tx of transactions) {
    if (tx.kind === 'opening') continue; // 期初不是挣来的
    if (!ledger.inRange(tx.at, from, to)) continue;
    for (const e of tx.entries || []) {
      if (incomeIds.has(e.accountId) && e.amount < 0) {
        count += 1;
        amount += -e.amount;
        sources.add(e.accountId);
      }
    }
  }
  return { count, amount, sources: sources.size };
}

/**
 * 一句明确的表扬。不带金额 —— 金额由界面单独摆出来，
 * 表扬只负责肯定「这件事发生了」，且不因钱多钱少变语气。
 */
function incomePraise({ count, sources }) {
  if (!count) return '';
  if (count === 1) return '第一笔进账，是自己挣来的。';
  if (sources > 1) {
    return `这个月 ${count} 笔进账，来自 ${sources} 个来源 —— 路子不止一条。`;
  }
  return `这个月第 ${count} 次把能力换成钱。`;
}

/**
 * 首页常驻的「钱 ↔ 价值」板
 * @returns {{income:{count,amount,sources,praise}, expense:{amount,gains:Array}}}
 */
function valueBoard({ accounts, transactions, from, to, outflow, gainList }) {
  const inc = monthIncome(transactions, accounts, from, to);
  return {
    income: { ...inc, praise: incomePraise(inc) },
    expense: {
      amount: outflow,
      gains: gainList && gainList.length
        ? gainList
        : gains.bucketGains(accounts, transactions, from, to, outflow),
    },
  };
}

module.exports = { monthIncome, incomePraise, valueBoard };

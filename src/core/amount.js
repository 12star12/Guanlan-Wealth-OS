'use strict';

/**
 * 金额输入解析 —— 纯函数，渲染进程与测试共用
 *
 * 人手输的数字长什么样都可能：
 *   6420 / 6,420 / ６４２０（全角） / −27365（U+2212 负号） / 欠 2400 / 6420元
 * 之前只用 Number() 硬转，任何一种变体都会变成 NaN，
 * 用户看到的就是「输了没反应」，以为根本不能输入。
 */
/**
 * 顶层函数声明：渲染进程按普通 <script> 加载时自动挂到 window 上，
 * node --test 里走 module.exports。两个环境共用同一份实现。
 */
function parseYuanInput(raw) {
  if (raw === null || raw === undefined) return null;

  let s = String(raw);

  // 全角字母数字 → 半角（ＦＥ００偏移），顺带全角逗号/句点/正负号
  s = s.replace(/[\uFF01-\uFF5E]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  s = s.replace(/−/g, '-');          // U+2212 数学负号（界面上显示用的就是它）
  s = s.replace(/，/g, ',');
  s = s.replace(/．/g, '.');

  // 货币符号、千分位、「欠」前缀、「元/块」后缀、空白
  s = s.replace(/[¥￥$,\s欠元块]/g, '');

  if (s === '' || s === '-' || s === '+') return null;
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null;

  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

if (typeof module === 'object' && module.exports) {
  module.exports = { parseYuanInput };
}


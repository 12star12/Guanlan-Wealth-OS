'use strict';

/**
 * 财富日记 —— 纯函数层
 *
 * 日记不是交易，不进复式记账；它记的是「这段日子，钱和我都发生了什么」。
 * 鼓励沿用项目一贯的语气：靠事实，不靠形容词；强度不随金额变化；
 * 不评价消费、不预测、不说教。AI 只是把同一套事实换一种说法，
 * 所以 AI 不可用或返回不合格时，本地那句必须能独立站得住。
 */

/** 沿用 feedback.js 的语气守卫，AI 输出也要过这一关 */
const BANNED = [
  '失败', '应该', '浪费', '值得', '加油', '太棒了', '真棒', '好棒',
  '必须', '一定要', '别再', '可惜', '不如', '加油哦', '你真',
];

const TIRED = ['累', '焦虑', '压力', '难', '烦', '担心', '慌', '失眠', '委屈', '撑不住', '扛不住', '迷茫', '低落'];
const BRIGHT = ['开心', '顺利', '高兴', '踏实', '满足', '轻松', '舒服', '安稳', '不错', '稳'];

function hasAny(text, words) {
  return words.some((w) => text.includes(w));
}

/** 日记校验：日期合法、正文非空、长度有上限 */
function validateJournal({ date, text } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
    return { ok: false, reason: '日期不对' };
  }
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return { ok: false, reason: '日期不对' };

  const body = String(text == null ? '' : text).trim();
  if (!body) return { ok: false, reason: '还没写呢' };
  if (body.length > 5000) return { ok: false, reason: '太长了，先写 5000 字以内' };

  return { ok: true, date, text: body };
}

/**
 * 连续写了几天。按日期去重，从今天（或最后一篇那天）往前数。
 * 用户可能补写昨天的，所以「今天」也算起点之一。
 */
function streak(journals, today) {
  const days = new Set((journals || []).map((j) => j.date).filter(Boolean));
  if (!days.size) return 0;

  let cursor = today && days.has(today) ? today : [...days].sort().pop();
  let n = 0;
  while (days.has(cursor)) {
    n += 1;
    const d = new Date(`${cursor}T12:00:00`);
    d.setDate(d.getDate() - 1);
    cursor = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return n;
}

/**
 * 把本月账目压成几句「事实」，写日记时当提示，也喂给 AI。
 * 刻意不带金额：金额在界面上单独摆，鼓励的语气不能因钱多钱少而变。
 */
function factsBrief(f = {}) {
  const parts = [];
  if (f.incomeCount > 0) {
    parts.push(f.incomeSources > 1
      ? `这个月 ${f.incomeCount} 笔进账，来自 ${f.incomeSources} 个来源`
      : `这个月 ${f.incomeCount} 笔进账`);
  }
  if (f.gains && f.gains.length) {
    parts.push(`花出去的钱换来了 ${f.gains.slice(0, 4).join('、')}`);
  }
  if (f.journalDays > 1) parts.push(`连续写下第 ${f.journalDays} 天`);

  return {
    lines: parts,
    text: parts.length ? parts.join('；') + '。' : '这个月还没有记下账目。',
  };
}

/**
 * 本地鼓励 —— 不联网也能用，且不输给 AI 版。
 * 结构：先接住情绪（若有），再摆事实，最后落回「记下了」。
 */
function localEncouragement({ text = '', facts = {}, journals = [], today } = {}) {
  const brief = factsBrief({ ...facts, journalDays: facts.journalDays ?? streak(journals, today) });
  const body = String(text);
  const tired = hasAny(body, TIRED);
  const bright = hasAny(body, BRIGHT);

  const open = tired
    ? '今天不容易，你把这一页写下来了。'
    : (bright ? '今天这份顺当，也记下来了。' : '今天这一页记下了。');

  const fact = brief.lines.length
    ? brief.lines.join('；') + '。'
    : '从今天起，这一页有据可查。';

  const close = tired
    ? '日子是一天一天过的，这些都留得住。'
    : '这些都是你自己攒下的。';

  return `${open}${fact}${close}`;
}

/** AI 提示词：把同一套规则和事实交给模型，不让它自由发挥 */
function buildPrompt({ text = '', date = '', facts = {} } = {}) {
  const brief = factsBrief(facts);
  const system = [
    '你是桌面记账应用「观澜」里的写伴。用户刚写了一篇财富日记，请回一句简短、温和的鼓励，不超过 80 字。',
    '硬性规则：',
    '1. 只依据给出的事实，不编造任何数字、不预测未来、不评价消费、不给建议、不说教。',
    `2. 禁用词：${BANNED.join('、')}。`,
    '3. 不要引号、不要 markdown、不要分段、不要称呼用户。',
    '4. 若日记里有疲惫或焦虑，先轻轻接住，再回到事实；不要「但是」式转折。',
    '5. 语气强度不随金额变化，不夸张、不吹捧。',
  ].join('\n');

  const user = [
    `日期：${date || '今天'}`,
    `这个月的事实：${brief.text}`,
    `日记正文：${String(text).slice(0, 1500)}`,
  ].join('\n');

  return { system, user };
}

/**
 * 清洗 AI 返回：压成一行、去 markdown、限长、过语气守卫。
 * 不合格返回 null —— 调用方必须回退到本地鼓励。
 */
function sanitizeAI(raw) {
  let s = String(raw == null ? '' : raw)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[*#>`_~]/g, '')
    .replace(/^["'「『\s]+|["'」』\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!s) return null;
  if (s.length > 100) s = s.slice(0, 100).trim();
  if (hasAny(s, BANNED)) return null;
  return s;
}

module.exports = {
  BANNED,
  validateJournal,
  streak,
  factsBrief,
  localEncouragement,
  buildPrompt,
  sanitizeAI,
};

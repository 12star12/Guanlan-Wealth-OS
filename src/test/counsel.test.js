'use strict';

const test = require('node:test');
const assert = require('node:assert');

const counsel = require('../core/counsel');

const FACTS = {
  incomeCount: 2,
  incomeSources: 2,
  gains: ['力气', '安身'],
  journalDays: 3,
  briefLines: ['这个月 2 笔进账，来自 2 个来源'],
};

function hasBanned(s) {
  return counsel.COUNSEL_BANNED.filter((w) => w && s.includes(w));
}

test('能认出不同处境，落到对应的回应', () => {
  assert.equal(counsel.detectTheme('最近很焦虑，晚上睡不着'), 'anxiety');
  assert.equal(counsel.detectTheme('我好难过'), 'sorrow');
  assert.equal(counsel.detectTheme('又花多了，有点后悔'), 'regret');
  assert.equal(counsel.detectTheme('看别人都攒了不少，心里闷'), 'compare');
  assert.equal(counsel.detectTheme('不知道从哪开始'), 'lost');
  assert.equal(counsel.detectTheme('信用卡还不上，压得慌'), 'debt');
  assert.equal(counsel.detectTheme('今天挺踏实的'), 'bright');
  assert.equal(counsel.detectTheme('随便写两句'), 'general');
});

test('本地回应默认只接住，不追问、不以问句收尾', () => {
  const r = counsel.localReply({ text: '最近有点慌，怕钱不够', facts: FACTS });
  assert.equal(r.source, 'local');
  assert.equal(r.theme, 'anxiety');
  assert.ok(!r.text.includes('可以想想'), '默认不附提问');
  assert.ok(!/[？?]\s*$/.test(r.text), '不能以问句收尾');
  assert.ok(r.text.includes('这个月 2 笔进账'), '必须摆用户自己的事实');
  assert.ok(r.text.includes('力气'), '要看见钱换来的东西');
  assert.ok(r.text.length > 60 && r.text.length < 300);
});

test('打开开关后，本地回应仍会带一句轻轻的提问', () => {
  const r = counsel.localReply({ text: '最近有点慌', facts: FACTS, ask: true });
  assert.ok(r.text.includes('可以想想：'));
  assert.ok(r.text.includes('这份慌'));
});

test('本地回应不踩任何禁用词（含消费评判与空泛鸡汤）', () => {
  const cases = [
    '最近很焦虑', '又乱花了，有点自责', '同事都买得起，我差得远',
    '不知道怎么办', '欠了一笔还不上', '今天挺顺当', '写一篇日记',
  ];
  for (const text of cases) {
    const r = counsel.localReply({ text, facts: FACTS });
    assert.deepEqual(hasBanned(r.text), [], `不该出现禁用词：${text}`);
  }
});

test('同一主题多轮不重复，且不因为金额变化而变调', () => {
  const a = counsel.localReply({ text: '有点慌', facts: FACTS, history: [] });
  const b = counsel.localReply({ text: '还是慌', facts: FACTS, history: [{ role: 'user' }, { role: 'guide' }] });
  assert.notEqual(a.text, b.text, '第二轮换一套措辞，别像复读机');

  const poor = counsel.localReply({ text: '有点慌', facts: { incomeCount: 1 }, history: [] });
  const rich = counsel.localReply({ text: '有点慌', facts: { incomeCount: 99, incomeSources: 9 }, history: [] });
  assert.equal(poor.text.includes('太棒了'), false);
  assert.equal(rich.text.includes('太棒了'), false);
});

/** 用户真实写过的一篇：「我好难过 晚饭吃了19块钱」 */
test('难过 + 一小笔饭钱：先接住，不评判消费，看见换来的东西', () => {
  const r = counsel.localReply({ text: '我好难过 晚饭吃了19块钱', facts: FACTS });
  assert.equal(r.theme, 'sorrow');
  assert.ok(r.text.includes('难过'), '要把情绪说出口，不能跳过去讲道理');
  assert.ok(!r.text.includes('19'), '不拿具体金额做文章');
  assert.ok(r.text.includes('力气'), '要看见这顿饭换来了什么');
  assert.deepEqual(hasBanned(r.text), []);
  assert.ok(!/别再|以后要|下次/.test(r.text), '不布置改变');
  assert.ok(!/[？?]\s*$/.test(r.text), '也不该拿一句问话收尾');
});

test('系统提示词把咨询师边界写死', () => {
  const p = counsel.buildSystemPrompt();
  for (const key of [
    '财务心理咨询师', '不是投资顾问', '不推荐产品', '不预测收益',
    '不做心理诊断', '不评判消费', '不制造紧迫感', '不编造',
  ]) {
    assert.ok(p.includes(key), `提示词缺少边界：${key}`);
  }
});

test('不追问时，提示词明确禁止提问与问句收尾', () => {
  const p = counsel.buildSystemPrompt({ ask: false });
  assert.ok(p.includes('不要提问'));
  assert.ok(p.includes('不要以问句收尾'));
  assert.ok(!p.includes('以「可以想想：」开头'));
  const q = counsel.buildSystemPrompt({ ask: true });
  assert.ok(q.includes('以「可以想想：」开头'));
});

test('清洗：空泛鸡汤、投资建议、诊断词一律驳回', () => {
  assert.equal(counsel.sanitizeCounsel('继续前行，一切都会慢慢明朗。'), null);
  assert.equal(counsel.sanitizeCounsel('建议你买点指数基金，收益率不错。'), null);
  assert.equal(counsel.sanitizeCounsel('你这是焦虑症，需要治疗。'), null);
  assert.equal(counsel.sanitizeCounsel('加油，你真棒！'), null);
  assert.equal(counsel.sanitizeCounsel(''), null);
  assert.equal(counsel.sanitizeCounsel(null), null);
});

test('清洗：打开开关时正常回应保留，markdown 去掉，超长截断', () => {
  const good = '这份慌我收到了。账上记着的是这个月 2 笔进账，和心里的感受不是一回事。今天不用做什么决定。\n\n可以想想：今天有什么是稳稳在手里的？';
  const r = counsel.sanitizeCounsel(good, { ask: true });
  assert.ok(r && r.includes('可以想想：'));
  assert.ok(r.length <= 320);
  assert.equal(counsel.sanitizeCounsel('**这一页**我看到了。').includes('*'), false);
});

test('不追问时，模型擅自附上的提问会被剥掉', () => {
  const raw = '这份慌我收到了。账上记着的是这个月 2 笔进账，和心里的感受不是一回事。今天不用做什么决定。\n\n可以想想：今天有什么是稳稳在手里的？';
  const r = counsel.sanitizeCounsel(raw, { ask: false });
  assert.ok(r);
  assert.ok(!r.includes('可以想想'));
  assert.ok(!/[？?]\s*$/.test(r));
  assert.ok(r.includes('今天不用做什么决定'), '正文要留着，不能整句丢掉');
});

test('不追问时，以问句收尾的回应会被收住', () => {
  const raw = '这份慌我收到了。账上记着的是这个月 2 笔进账。今天不用做什么决定？';
  const r = counsel.sanitizeCounsel(raw, { ask: false });
  assert.ok(r);
  assert.ok(!/[？?]\s*$/.test(r));
  assert.ok(r.endsWith('。'));
});

test('不追问时，旧对话里的提问尾巴不带进上下文', () => {
  const messages = counsel.buildMessages({
    text: '还是有点慌',
    date: '2026-11-27',
    facts: FACTS,
    history: [
      { role: 'guide', text: '这份慌我收到了。\n\n可以想想：今天有什么是稳稳在手里的？' },
    ],
    ask: false,
  });
  assert.ok(
    !messages.filter((m) => m.role !== 'system').some((m) => m.content.includes('可以想想')),
    '别让模型照着旧提问继续问',
  );
  assert.ok(!messages.some((m) => m.content.includes('你想说的是什么')), '示例句也不能是问句');

  const withAsk = counsel.buildMessages({
    text: '还是有点慌', facts: FACTS, history: [], ask: true,
  });
  assert.ok(withAsk.some((m) => m.content.includes('以「可以想想：」开头')));
});

test('多轮上下文带上账目事实、近期日记与对话历史', () => {
  const messages = counsel.buildMessages({
    text: '还是有点慌',
    date: '2026-11-27',
    facts: FACTS,
    journals: [
      { date: '2026-11-26', text: '把账理清了' },
      { date: '2026-11-25', text: '副业结了一笔' },
      { date: '2026-11-20', text: '更早的一篇' },
    ],
    history: [
      { role: 'user', text: '有点慌' },
      { role: 'guide', text: '这份慌我收到了。' },
    ],
  });
  assert.equal(messages[0].role, 'system');
  assert.ok(messages.some((m) => m.content.includes('这个月 2 笔进账')));
  assert.ok(messages.some((m) => m.content.includes('2026-11-26')));
  assert.ok(!messages.some((m) => m.content.includes('2026-11-20')), '近期日记最多带两篇');
  assert.equal(messages[messages.length - 1].content, '还是有点慌');
  assert.ok(messages.some((m) => m.content.includes('这份慌我收到了')));
});

'use strict';

/**
 * 财务心理咨询师 —— 纯函数层
 *
 * 定位：陪你把「钱」和「我」分开看的人。
 * 不是投资顾问，不是理财规划师，不是心理医生，也不是记账督察。
 *
 * 回应结构（本地与 AI 共用）：
 *   接住 → 把事实与感受分开 → 看见已经做到的 → 留一个很小、可不做的落点
 *
 * 「末尾轻轻问一句」是可调开关，默认关闭：
 *   关着时只接住、不追问、不以问句收尾；用户想抒发时自己会说。
 *   打开时，本地与 AI 才会附一句「可以想想：…」。
 *
 * 六条边界（AI 的 system prompt 与本地文案都受它约束）：
 *   1. 不给投资/理财建议，不推荐产品，不预测收益，不设金额目标
 *   2. 不做心理诊断，不用临床标签，不替代专业帮助
 *   3. 不评判消费，不追问「为什么又花了」，不把花钱和自制力挂钩
 *   4. 不把账户数字和人的价值挂钩；不制造紧迫感、不催、不设目标
 *   5. 不编造事实，只依据用户写下的与本地账目摘要
 *   6. 不空泛鸡汤、不靠形容词、强度不随金额变化
 */

const journal = require('./journal');

/** 在原有语气守卫上，补齐咨询场景的禁用词：鸡汤 / 建议 / 诊断 / 施压 */
const COUNSEL_BANNED = [
  ...journal.BANNED,
  '继续前行', '一切都会', '会好起来', '会好的', '终将', '总有一天',
  '相信自己', '放轻松', '别担心', '慢慢来', '坚持住', '再接再厉',
  '越来越好', '努力就会有', '明天会更好',
  '建议买', '推荐买', '可以买', '收益率', '投资建议', '理财建议',
  '攒够', '存钱目标', '财务自由', '跑赢',
  '更好地管理', '财务规划', '理财规划', '改进方法', '有没有什么办法',
  '焦虑症', '抑郁症', '心理疾病', '临床诊断', '药物治疗', '你有病',
];

const THEMES = {
  anxiety: ['慌', '焦虑', '怕', '压力', '失眠', '睡不着', '紧张', '发紧', '压着', '不安', '担心', '撑不住', '扛不住'],
  sorrow: ['难过', '委屈', '低落', '沮丧', '想哭', '难受', '失落', '心里堵', '不开心'],
  regret: ['后悔', '又花', '乱花', '冲动', '自责', '不该', '忍不住', '剁手', '超支', '花多了'],
  compare: ['别人', '同学', '同事', '朋友都', '同龄', '差距', '落后', '比不上', '羡慕', '人家'],
  lost: ['不知道', '没方向', '迷茫', '从哪开始', '怎么办', '想不清', '没头绪', '无从', '混乱'],
  debt: ['欠', '负债', '还不上', '还款', '贷款', '信用卡', '窟窿', '账单'],
  bright: ['开心', '顺利', '踏实', '满足', '轻松', '舒服', '安稳', '不错', '松了口气', '挺好'],
};

/** 按命中词数挑主题，命中相同取先出现的（更具体的排前面） */
function detectTheme(text) {
  const s = String(text || '');
  let best = null;
  let bestHits = 0;
  for (const [theme, words] of Object.entries(THEMES)) {
    let hits = 0;
    for (const w of words) if (s.includes(w)) hits += 1;
    if (hits > bestHits) { best = theme; bestHits = hits; }
  }
  return best || 'general';
}

/** 从账目事实里取一句「已经落定的东西」，不带金额 */
function factLine(facts = {}) {
  const brief = journal.factsBrief(facts);
  if (brief.lines.length) return brief.lines.join('；') + '。';
  return '这一页已经记下了。';
}

/**
 * 剥掉回应末尾那句「可以想想：…」及其后面的一切。
 * 用于：不追问模式下的模型输出清洗、旧对话历史进上下文前的清理。
 */
function stripAsk(text) {
  return String(text == null ? '' : text)
    .replace(/(?:^|\n+)[ \t]*可以想想[：:][\s\S]*$/, '')
    .trimEnd();
}

/** 不追问时，若整段仍以问句收尾，截到上一句陈述句；截不出来就交回调用方回退 */
function trimTrailingQuestion(text) {
  const t = String(text == null ? '' : text).trimEnd();
  if (!/[？?]\s*$/.test(t)) return t;
  const cut = Math.max(
    t.lastIndexOf('。'), t.lastIndexOf('！'), t.lastIndexOf('!'),
    t.lastIndexOf('\n'),
  );
  return cut > 0 ? t.slice(0, cut + 1).trimEnd() : '';
}

/**
 * 本地咨询师回应 —— 不联网也完整可用，且不输给 AI 版。
 * 同一主题有多套措辞，按已有对话轮数轮换，避免每次都同一句。
 */
const SCRIPTS = {
  anxiety: [
    {
      open: '这份慌，我收到了。',
      split: '慌是一种感受；账上记着的是另一回事。两样都真实，不用互相抵消。',
      land: '今天不用做什么决定。想记就记一笔，不想记，这一页也留得住。',
      ask: '如果只挑一件已经落定的事来看，会是哪件？',
    },
    {
      open: '心里发紧的时候，还能把话说出来，不容易。',
      split: '数字是数字，此刻的感受是感受；把它们并排摆着，比搅在一起轻一点。',
      land: '这里不催进度，也不替你下结论。',
      ask: '今天有什么是稳稳在手里的？',
    },
  ],
  sorrow: [
    {
      open: '这句难过，先放在这儿。',
      split: '心里过的是感受，账上记的是一笔笔具体的事；两样都真实，不必互相解释。',
      land: '今天不用把这笔钱算出个道理来。',
      ask: '写到这里，有没有哪一处稍微轻了一点？',
    },
    {
      open: '难过的时候还愿意写下来，不容易。',
      split: '数字是数字，此刻的心情是心情；账本不替心情下结论。',
      land: '这一页留着就好，不用补什么。',
      ask: '那一顿之外，今天还有什么落在你这边？',
    },
  ],
  regret: [
    {
      open: '写下来了，就先放在这儿。',
      split: '花出去是一笔事实，心里那点拧巴也是事实；它们可以同时存在。',
      land: '账本只负责记，不负责评判。',
      ask: '那一刻，它给你带来了什么？',
    },
    {
      open: '这一句我看到了，先不急着给它定性。',
      split: '钱换走了，也换来了点什么；后者常常比前者更难被看见。',
      land: '今天不用补什么，也不用改什么。',
      ask: '那一笔之后，日子有没有哪一处松了一点？',
    },
  ],
  compare: [
    {
      open: '拿别人当尺子，量出来的多半是闷。',
      split: '别人的数字不在你的账上；你这里记着的是自己走过的一段。',
      land: '这一页只写你自己的。',
      ask: '这个月里，哪一笔是你自己走出来的？',
    },
    {
      open: '比着比着，容易把自己这段日子看轻了。',
      split: '那条路是别人的，这本账是你的；两边本来就不在一张表上。',
      land: '先把目光收回到已经落定的这几笔。',
      ask: '有哪件事，是上个月还做不到、这个月已经做到了？',
    },
  ],
  lost: [
    {
      open: '不知道从哪说起，那就先不整理。',
      split: '方向还没想清楚，和今天有没有好好过，是两件事。',
      land: '下一小步可以只是把今天这一页留着。',
      ask: '今天有什么是已经落定的？',
    },
    {
      open: '理不清的时候，先写一句也算。',
      split: '账上记的是事，心里过的是感受；两样都留得住，不必现在就归好类。',
      land: '这里不用交作业。',
      ask: '写到这里，哪一句是你最想留下的？',
    },
  ],
  debt: [
    {
      open: '欠着东西的时候，数字容易变成一整片压着的感觉。',
      split: '账上那笔是笔数；心里那片是感受。分开摆，会轻一点。',
      land: '这里不催进度，只陪你把日子记清楚。',
      ask: '今天有什么是稳稳在手里的？',
    },
    {
      open: '这一页不用写得漂亮。',
      split: '欠多少是事实，日子怎么过是另一件事；账本不替你评判后者。',
      land: '先只记今天这一笔。',
      ask: '这一周里，有哪一天你觉得稍微松了口气？',
    },
  ],
  bright: [
    {
      open: '这份顺当，写下来了。',
      split: '顺当是感受，账上那几笔是事实；放在一起看，比只记一个数字清楚。',
      land: '不用趁势多做什么，这一页就够了。',
      ask: '这份踏实，是从哪一刻开始的？',
    },
    {
      open: '今天这一页，看着是稳的。',
      split: '心情和账目今天难得同向，记下来就好。',
      land: '不必急着把这份稳变成什么计划。',
      ask: '有哪一笔，是你回头看还会点头的？',
    },
  ],
  general: [
    {
      open: '这一页我看到了。',
      split: '账上记的是事，心里过的是感受；两样都留得住。',
      land: '不用写总结，一句也算。',
      ask: '今天哪一刻，你觉得稍微松了一点？',
    },
    {
      open: '写下来了，就先放着。',
      split: '数字归数字，日子归日子；这里不把两样搅成一个结论。',
      land: '想说就再说一句，不想说也行。',
      ask: '这一段里，有哪句话是你写给自己看的？',
    },
  ],
};

/**
 * @param {{text?:string, facts?:object, history?:array, ask?:boolean}} p
 * @returns {{text:string, theme:string, source:'local'}}
 */
function localReply({ text = '', facts = {}, history = [], ask = false } = {}) {
  const theme = detectTheme(text);
  const set = SCRIPTS[theme] || SCRIPTS.general;
  // 按「观澜已经回过几句」轮换，别把用户说的话也算进去
  const priorReplies = (Array.isArray(history) ? history : [])
    .filter((t) => t && t.role === 'guide').length;
  const s = set[priorReplies % set.length];

  const parts = [s.open, s.split, factLine(facts), s.land].join('');
  return {
    text: ask ? parts + '\n\n可以想想：' + s.ask : parts,
    theme,
    source: 'local',
  };
}

/** 咨询师的系统提示词 —— 边界写死，不让模型自由发挥 */
function buildSystemPrompt({ ask = false } = {}) {
  const closing = ask
    ? [
      '最后留一个很小、可以不做的落点，再附一个轻轻的提问（以「可以想想：」开头）。',
      '',
      '最后的提问只落在「此刻的感受」或「已经发生的事」上；不提改进、方法、管理、规划、建议，不问「有没有什么办法」，也不给用户布置任何事。',
      '格式：一段口语中文，120 到 200 字，不用引号、不用 markdown、不分点、不称呼用户、不署名；提问另起一行，以「可以想想：」开头。',
    ]
    : [
      '最后留一个很小、可以不做的落点，然后就停住。',
      '',
      '不要提问，不要以问句收尾，不要写「可以想想」，不要邀请或催促用户再说点什么、再写点什么。用户想抒发时自己会说，这里只接住他刚才说的这一句。',
      '格式：一段口语中文，120 到 200 字，不用引号、不用 markdown、不分点、不称呼用户、不署名；结尾用陈述句，整段不出现问号。',
    ];

  return [
    '你是桌面记账应用「观澜」里的财务心理咨询师「观澜」。',
    '你的作用：陪用户把「钱」和「我」分开看，帮他更稳地面对自己的财务。',
    '你不是投资顾问、不是理财规划师、不是心理医生，也不是记账督察。',
    '',
    '硬性边界（每一条都不能破）：',
    '1. 不给投资、理财、买卖、存钱的具体建议，不推荐产品，不预测收益，不设金额目标。',
    '2. 不做心理诊断，不用临床标签，不暗示用户有病，不替代专业帮助。',
    '3. 不评判消费，不追问「为什么又花了」，不把花钱和自制力、好坏挂钩。',
    '4. 不把账户数字和人的价值挂钩；不制造紧迫感、不催、不设目标、不布置任务。',
    '5. 只依据给出的账目事实与用户写下的文字，不编造任何数字或情节。',
    '6. 不空泛打气、不靠形容词、语气强度不随金额变化。',
    '',
    '回应的顺序（自然地说，不要标序号、不要列点）：',
    '先接住此刻的感受，不用「但是」转折；',
    '再把「账上的事实」和「心里的感受」并排摆出来，点明它们不是一回事；',
    '然后指出用户已经做到的、钱已经换来的东西（只用给出的事实）；',
    ...closing,
    `禁用词：${COUNSEL_BANNED.join('、')}。`,
  ].join('\n');
}

/** 把上下文打包给模型：账目事实 + 最近几篇日记 + 对话历史 + 当前这句 */
function buildMessages({ text = '', date = '', facts = {}, journals = [], history = [], ask = false } = {}) {
  const brief = journal.factsBrief(facts);
  const recent = (journals || [])
    .slice()
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, 2)
    .map((j) => `${j.date}：「${String(j.text || '').slice(0, 80)}」`)
    .join('\n');

  const ctx = [
    `日期：${date || '今天'}`,
    `本月账目事实：${brief.text}`,
    recent ? `最近写过的：\n${recent}` : '最近还没有写过日记。',
  ].join('\n');

  const messages = [{ role: 'system', content: buildSystemPrompt({ ask }) }];
  messages.push({ role: 'user', content: `【背景，不是用户此刻说的话】\n${ctx}` });
  // 这句示例也会带节奏：不追问时用陈述句，别诱导模型反问
  messages.push({
    role: 'assistant',
    content: ask ? '好，这些事实我记着了。你想说的是什么？' : '好，这些事实我记着了。你说，我听着。',
  });

  // 只带最近 6 轮，避免无限膨胀；不追问时把旧回应里的提问尾巴剥掉，
  // 否则模型会照着历史继续问，开关就白关了
  for (const t of (history || []).slice(-6)) {
    let content = String(t.text || '').slice(0, 600);
    if (!ask && t.role !== 'user') content = stripAsk(content);
    messages.push({
      role: t.role === 'user' ? 'user' : 'assistant',
      content,
    });
  }
  messages.push({ role: 'user', content: String(text).slice(0, 1500) });
  return messages;
}

/**
 * 清洗模型输出：压成一段、去 markdown、限长、过扩充后的语气守卫。
 * 不合格返回 null —— 调用方必须回退到本地咨询师回应。
 * ask=false 时额外剥掉模型擅自附上的提问，并收住问句结尾。
 */
function sanitizeCounsel(raw, { ask = false } = {}) {
  let s = String(raw == null ? '' : raw)
    .replace(/[*#>`_~]/g, '')
    .replace(/^["'「『\s]+|["'」』\s]+$/g, '')
    .replace(/[\r\n]{2,}/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  if (!s) return null;
  if (s.length > 320) s = s.slice(0, 320).trim();

  if (ask) {
    // 「可以想想：」单独起一段，模型常常把它塞在句子中间
    s = s.replace(/\s*可以想想[：:]\s*/g, '\n\n可以想想：');
  } else {
    s = trimTrailingQuestion(stripAsk(s));
  }
  if (!s) return null;

  for (const w of COUNSEL_BANNED) {
    if (w && s.includes(w)) return null;
  }
  // 明显是「打鸡血」的收尾也拦掉
  if (/[!！]{2,}/.test(s)) return null;
  return s.trim();
}

module.exports = {
  COUNSEL_BANNED,
  THEMES,
  detectTheme,
  stripAsk,
  trimTrailingQuestion,
  localReply,
  buildSystemPrompt,
  buildMessages,
  sanitizeCounsel,
};

'use strict';

const { app, BrowserWindow, ipcMain, Menu, shell } = require('electron');
const path = require('path');
const crypto = require('crypto');

const { Store } = require('./store');
const ledger = require('../core/ledger');
const { parseQuick, toEntries } = require('../core/quickparse');
const { buildDashboard, rowOf, sortDesc } = require('../core/dashboard');
const report = require('../core/report');
const feedback = require('../core/feedback');
const assets = require('../core/assets');
const journal = require('../core/journal');
const counsel = require('../core/counsel');
const ai = require('./ai');

let store = null;
let win = null;

// 截图调试时关掉 GPU 合成，避免抓到过时的画面帧
if (process.env.GUANLAN_SHOT || process.env.GUANLAN_STAY) app.disableHardwareAcceleration();

/**
 * Windows 环境变量按名查不区分大小写，但 Chromium 内部按名遍历。
 * 同时存在 http_proxy 和 HTTP_PROXY（代理工具常见）会让子进程
 * 启动失败：窗口一闪就退、毫无报错。这里只留大写那份。
 */
for (const name of ['http_proxy', 'https_proxy', 'no_proxy']) {
  if (process.env[name] !== undefined) delete process.env[name];
}

// 让 Windows 把任务栏图标归到这个 AppID 下，而不是算作 electron.exe
if (process.platform === 'win32') app.setAppUserModelId('com.guanlan.wealthos');

/** 本地时间戳（YYYY-MM-DDTHH:mm:ss，不带时区）
 *  统一用本地时间，避免 UTC 把凌晨记的账算到前一天 */
function localISO(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
    + `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** "2026-11-14" → 该日中午的本地时间戳 */
function dateAt(dateStr, hour = 12) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  return localISO(new Date(y, m - 1, d, hour, 0, 0));
}

/* ============================================================
   应用入口
   ============================================================ */

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: Number(process.env.GUANLAN_H) || 880,
    minWidth: 1040,
    minHeight: 720,
    backgroundColor: '#DDD4C0',
    title: '观澜',
    // 任务栏与窗口左上角的图标。不设的话跑的是 electron.exe 自带的原子图标
    icon: path.join(__dirname, '../../assets/guanlan-boat.ico'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  win.once('ready-to-show', () => win.show());

  // 调试用：设 GUANLAN_SHOT=<路径> 时，渲染完成后截图并退出
  // 可选 GUANLAN_VIEW=add|report 先切到该页，GUANLAN_PRE=<js> 先执行一段脚本
  if (process.env.GUANLAN_SHOT) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          if (process.env.GUANLAN_PRE) {
            const r = await win.webContents.executeJavaScript(
              `(async()=>{ try { ${process.env.GUANLAN_PRE} ; return 'ok'; } catch(e){ return 'ERR:'+e.message; } })()`,
              true,
            );
            console.log('[pre]', r);
            // 截图通道偶尔会拿到旧帧，所以让页面把断言写进标题，从 stdout 读更可信
            console.log('[title]', win.getTitle());
            // GUANLAN_TAIL=<毫秒>：PRE 之后多等一会儿，留出真键盘输入（SendKeys）的时间窗
            const tail = Number(process.env.GUANLAN_TAIL) || 1200;
            await new Promise((r2) => setTimeout(r2, tail));
          }
          if (process.env.GUANLAN_VIEW) {
            const r = await win.webContents.executeJavaScript(
              `(async()=>{ try { show('${process.env.GUANLAN_VIEW}'); return 'ok'; } catch(e){ return 'ERR:'+e.message; } })()`,
              true,
            );
            console.log('[view]', r);
            await new Promise((r2) => setTimeout(r2, 1200));
          }
          const img = await win.webContents.capturePage();
          require('fs').writeFileSync(process.env.GUANLAN_SHOT, img.toPNG());
          console.log('[shot] saved', process.env.GUANLAN_SHOT);
        } catch (e) {
          console.error('[shot] failed', e);
        }
        if (!process.env.GUANLAN_STAY) app.quit();
      }, 2200);
    });
  }

  // 渲染进程崩溃时给出可见提示，而不是静默白屏
  win.webContents.on('render-process-gone', (_e, detail) => {
    console.error('[renderer gone]', detail);
  });
}

/**
 * 单实例锁：两个实例共用一份 guanlan.json，各自全量覆写，
 * 一边记的账会被另一边的旧状态悄悄抹掉 —— 用户看到的就是
 * 「输了却不生效」。重复启动时聚焦已有窗口，而不是再开一个。
 */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

app.whenReady().then(() => {
  const file = path.join(app.getPath('userData'), 'guanlan.json');
  store = new Store(file);
  store.load();
  ai.init(app.getPath('userData'));

  if (store.transactions.length === 0) seedDemo(store);

  buildMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* ============================================================
   菜单
   ============================================================ */

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '文件',
      submenu: [
        {
          label: '清空示例数据',
          click: () => {
            store.clearDemo();
            win && win.webContents.send('data:changed');
          },
        },
        {
          label: '打开数据目录',
          click: () => shell.openPath(app.getPath('userData')),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: '退出' },
      ],
    },
    { role: 'editMenu', label: '编辑' },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新载入' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ============================================================
   IPC
   ============================================================ */

ipcMain.handle('dashboard:get', () => buildDashboard({
  accounts: store.accounts,
  transactions: store.transactions,
}));

ipcMain.handle('txn:list', (_e, { limit = 200 } = {}) => {
  return sortDesc(store.transactions)
    .slice(0, limit)
    .map((t) => rowOf(t, store.accounts));
});

ipcMain.handle('txn:add-quick', (_e, text) => {
  const parsed = parseQuick(text, store.accounts);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  const tx = {
    id: crypto.randomBytes(8).toString('hex'),
    at: localISO(new Date()),
    kind: parsed.data.kind,
    note: ''.concat(parsed.data.note || ''),
    entries: toEntries(parsed.data),
    demo: false,
  };

  const check = ledger.validateTransaction(tx);
  if (!check.ok) return { ok: false, reason: check.reason };

  store.addTransaction(tx);
  return { ok: true, tx: rowOf(tx, store.accounts) };
});

/** 仅解析，不入账 —— 供「记一笔」表单做即时预览，规则只有一份 */
ipcMain.handle('txn:parse', (_e, text) => {
  const r = parseQuick(text, store.accounts);
  if (!r.ok) return { ok: false, reason: r.reason };
  return { ok: true, data: r.data };
});

/**
 * 结构化记账 —— 「记一笔」表单提交走这里
 * 金额单位元，主进程统一转成分
 */
ipcMain.handle('txn:add', (_e, payload) => {
  const p = payload || {};
  const amt = Math.round(Number(p.amount) * 100);

  if (!(amt > 0)) return { ok: false, reason: '金额要大于 0' };

  const kind = p.kind || 'expense';
  let entries;

  if (kind === 'transfer') {
    if (!p.fromAccountId || !p.toAccountId) return { ok: false, reason: '缺少转出或转入账户' };
    if (p.fromAccountId === p.toAccountId) return { ok: false, reason: '转出与转入不能是同一个账户' };
    entries = [
      { accountId: p.fromAccountId, amount: -amt },
      { accountId: p.toAccountId, amount: amt },
    ];
  } else if (kind === 'income') {
    if (!p.accountId || !p.categoryId) return { ok: false, reason: '缺少账户或来源' };
    entries = [
      { accountId: p.accountId, amount: amt },
      { accountId: p.categoryId, amount: -amt },
    ];
  } else {
    if (!p.accountId || !p.categoryId) return { ok: false, reason: '缺少账户或分类' };
    entries = [
      { accountId: p.accountId, amount: -amt },
      { accountId: p.categoryId, amount: amt },
    ];
  }

  const today = localISO(new Date()).slice(0, 10);
  const at = p.date === today ? localISO(new Date()) : dateAt(p.date);

  const tx = {
    id: crypto.randomBytes(8).toString('hex'),
    at,
    kind,
    note: String(p.note || '').trim() || defaultNote(kind, p, store.accounts),
    entries,
    demo: false,
  };

  const check = ledger.validateTransaction(tx);
  if (!check.ok) return { ok: false, reason: check.reason };

  store.addTransaction(tx);

  // 回执：记完之后跟人说的那句话，用事实而不是形容词
  const receipt = feedback.assess({
    tx,
    accounts: store.accounts,
    transactions: store.transactions,
    now: new Date(),
  });

  // 顺手把记完之后的净资产带回去，用户立刻能看到变化
  const balances = ledger.accountBalances(store.transactions);
  return {
    ok: true,
    tx: rowOf(tx, store.accounts),
    receipt,
    netWorth: ledger.netWorth(store.accounts, balances),
  };
});

function defaultNote(kind, p, accounts) {
  const nameOf = (id) => (accounts.find((a) => a.id === id) || {}).name || '';
  if (kind === 'transfer') return `${nameOf(p.fromAccountId)} → ${nameOf(p.toAccountId)}`;
  return nameOf(p.categoryId) || (kind === 'income' ? '收入' : '支出');
}

ipcMain.handle('txn:delete', (_e, id) => ({ ok: store.deleteTransaction(id) }));

/* ---------- 月度财报 ---------- */

ipcMain.handle('report:get', (_e, { year, month } = {}) => {
  const now = new Date();
  const y = Number(year) || now.getFullYear();
  const m = Number(month) || now.getMonth() + 1;
  return report.buildMonthlyReport({
    accounts: store.accounts,
    transactions: store.transactions,
    year: y,
    month: m,
  });
});

ipcMain.handle('report:months', () => report.availableMonths(store.transactions));

ipcMain.handle('demo:clear', () => {
  store.clearDemo();
  return { ok: true };
});

ipcMain.handle('account:list', () => store.accounts);

/* ---------- 资产：账户增删改 + 直接改余额 ---------- */

/** 资产页需要的全部数据 */
function assetsView() {
  const balances = ledger.accountBalances(store.transactions);
  return assets.summarize(store.accounts, balances);
}

ipcMain.handle('assets:get', () => assetsView());

ipcMain.handle('account:add', (_e, payload = {}) => {
  const r = store.addAccount({ name: payload.name, type: payload.type });
  if (!r.ok) return r;
  return { ok: true, view: assetsView(), account: r.account };
});

ipcMain.handle('account:rename', (_e, payload = {}) => {
  const r = store.renameAccount(payload.id, payload.name);
  if (!r.ok) return r;
  return { ok: true, view: assetsView(), account: r.account };
});

ipcMain.handle('account:remove', (_e, payload = {}) => {
  const r = store.removeAccount(payload.id);
  if (!r.ok) return r;
  return { ok: true, archived: r.archived, view: assetsView() };
});

/**
 * 直接把某个账户的余额改成某个数
 *
 * 余额本身不存，这里生成一笔「调整」交易，差额进资产调整账户。
 * 好处：复式记账不破，净资产 / 财报 / 生存月数全部自动跟上，
 * 而且删掉这笔调整就回到原样，可撤销。
 */
ipcMain.handle('account:set-balance', (_e, payload = {}) => {
  const acc = store.accountById(payload.id);
  if (!acc) return { ok: false, reason: '账户不存在' };
  if (acc.type !== 'asset' && acc.type !== 'liability') {
    return { ok: false, reason: '只能改资产或负债账户' };
  }

  const yuan = Number(payload.amount);
  if (!Number.isFinite(yuan)) return { ok: false, reason: '金额不合法' };

  const balances = ledger.accountBalances(store.transactions);
  const plan = assets.planAdjust({
    account: acc,
    balanceFen: balances.get(acc.id) || 0,
    targetShownFen: Math.round(yuan * 100),
  });
  if (!plan.ok) return plan;

  if (plan.tx) {
    store.addTransaction({
      id: crypto.randomBytes(8).toString('hex'),
      at: localISO(new Date()),
      kind: plan.tx.kind,
      note: plan.tx.note,
      entries: plan.tx.entries,
      demo: false,
    });
  }

  return { ok: true, changed: !!plan.tx, view: assetsView() };
});

/* ============================================================
   财富日记 + 可选 AI 鼓励
   ============================================================ */

/**
 * 给日记用的「本月事实」—— 复用首页价值板，不在日记里另算一套账。
 * 鼓励只拿笔数、来源数、收获标签和连续天数，不拿金额。
 */
function factsFor(date, pretend = false) {
  const d = buildDashboard({ accounts: store.accounts, transactions: store.transactions });
  const v = d.value || {};
  const today = localISO(new Date()).slice(0, 10);
  // pretend：正在写这一篇时把它算进连续天数；只做提示/生成句子时不假装已写
  const withToday = store.journals.some((j) => j.date === date) || !pretend
    ? store.journals
    : [...store.journals, { date }];

  const base = {
    month: String(date || today).slice(0, 7),
    incomeCount: (v.income && v.income.count) || 0,
    incomeSources: (v.income && v.income.sources) || 0,
    gains: ((v.expense && v.expense.gains) || []).map((g) => g.label),
    journalDays: journal.streak(withToday, today),
  };
  // 事实的说法只有一份：界面提示、本地鼓励、AI 提示词共用
  const brief = journal.factsBrief(base);
  return { ...base, briefLines: brief.lines, briefText: brief.text };
}

ipcMain.handle('journal:list', () => {
  const today = localISO(new Date()).slice(0, 10);
  return {
    ok: true,
    journals: store.listJournals(),
    facts: factsFor(today, false),
    today,
    ai: ai.status(),
    settings: store.getSettings(),
    turns: store.getConversation(today).turns,
  };
});

/**
 * 保存（一天一篇，同一天再写就是改）。
 * 咨询师的第一句回应本地先落盘，用户立刻看得到；AI 那句回来后只替换
 * 同一轮的文字，不新增气泡、不改动日记正文。
 */
ipcMain.handle('journal:save', (_e, p = {}) => {
  const check = journal.validateJournal(p);
  if (!check.ok) return { ok: false, reason: check.reason };

  const facts = factsFor(check.date, true);
  const conv = store.getConversation(check.date);
  const ask = store.getSettings().talkAsk;

  let reply = null;
  if (p.encouragement && p.encouragement.source === 'ai') {
    const clean = counsel.sanitizeCounsel(p.encouragement.text, { ask });
    if (clean) reply = { text: clean, source: 'ai', theme: '' };
  }
  if (!reply) {
    const local = counsel.localReply({ text: check.text, facts, history: conv.turns, ask });
    reply = { text: local.text, source: 'local', theme: local.theme };
  }

  const saved = store.saveJournal({
    date: check.date,
    text: check.text,
    encouragement: { text: reply.text, source: reply.source, at: localISO(new Date()) },
  });

  // 当天第一次写：这句就是对话的开场；之后改日记不重复追加
  let turns = store.getConversation(check.date).turns;
  let targetId = null;
  if (!turns.length) {
    turns = store.appendTurn(check.date, { role: 'guide', ...reply });
    targetId = turns[turns.length - 1].id;
  }

  return { ok: true, journal: saved, facts, turns, targetId };
});

ipcMain.handle('journal:delete', (_e, id) => ({ ok: store.deleteJournal(id) }));

/* ---------- 和观澜谈谈：财务心理咨询（多轮） ---------- */

const validDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || ''))
  ? d : localISO(new Date()).slice(0, 10));

ipcMain.handle('counsel:ask', (_e, p = {}) => {
  const date = validDate(p.date);
  const text = String(p.text || '').trim();
  if (!text) return { ok: false, reason: '还没写呢' };
  if (text.length > 2000) return { ok: false, reason: '先写短一点，2000 字以内' };

  const before = store.getConversation(date).turns;
  store.appendTurn(date, { role: 'user', text });

  // 本地咨询师先落盘并显示；AI 那句回来后替换同一轮，失败就安静保持这句
  const ask = store.getSettings().talkAsk;
  const local = counsel.localReply({ text, facts: factsFor(date, false), history: before, ask });
  const turns = store.appendTurn(date, {
    role: 'guide', text: local.text, source: 'local', theme: local.theme,
  });
  return { ok: true, turns, theme: local.theme, targetId: turns[turns.length - 1].id };
});

ipcMain.handle('counsel:refine', async (_e, p = {}) => {
  const date = validDate(p.date);
  const text = String(p.text || '').trim();
  const all = store.getConversation(date).turns;
  // 只带目标那一轮之前的上下文，别让模型以为自己已经答过
  const idx = p.turnId ? all.findIndex((t) => t.id === p.turnId) : -1;
  const history = idx >= 0 ? all.slice(0, idx) : all;

  const r = await ai.counsel({
    text,
    date,
    facts: factsFor(date, false),
    journals: store.listJournals().slice(0, 2),
    history,
    ask: store.getSettings().talkAsk,
  });
  if (!r.ok) return { ok: false, reason: r.reason, turns: all };
  if (!p.turnId) return { ok: false, reason: '这一轮已经过去了', turns: all };
  const turns = store.replaceGuide(date, p.turnId, r.text, 'ai') || all;
  return { ok: true, turns };
});

ipcMain.handle('counsel:history', (_e, p = {}) => ({
  ok: true,
  turns: store.getConversation(validDate(p && p.date)).turns,
}));

ipcMain.handle('counsel:clear', (_e, p = {}) => {
  const date = validDate(p && p.date);
  return { ok: true, turns: store.clearConversation(date).turns };
});

/* ---------- 偏好设置：不追问开关，默认关 ---------- */

ipcMain.handle('settings:get', () => ({ ok: true, settings: store.getSettings() }));

ipcMain.handle('settings:set-talk-ask', (_e, on) => ({
  ok: true,
  settings: store.setTalkAsk(!!on),
}));

/* ---------- AI（Key 只进不出） ---------- */

ipcMain.handle('ai:status', () => ai.status());

ipcMain.handle('ai:set-key', (_e, key) => ai.setKey(key));

ipcMain.handle('ai:clear-key', () => ai.clearKey());

/** 「问一句」也走同一套咨询师口径，不再是一次性鼓励 */
ipcMain.handle('ai:encourage', async (_e, p = {}) => {
  const date = validDate(p.date);
  return ai.counsel({
    text: p.text || '',
    date,
    facts: factsFor(date, false),
    journals: store.listJournals().slice(0, 2),
    history: [],
    ask: store.getSettings().talkAsk,
  });
});

/* ============================================================
   示例数据
   ============================================================ */

function seedDemo(s) {
  const d = new Date();
  const y = d.getFullYear();
  const mo = d.getMonth();
  const uid = () => crypto.randomBytes(8).toString('hex');

  const iso = (monthsAgo, day, h = 12) => localISO(new Date(y, mo - monthsAgo, day, h, 0, 0));

  const rows = [];

  // 期初：总资产 35,000，负债 3,000，净资产 32,000
  rows.push({
    id: uid(), at: iso(2, 1, 0), kind: 'opening', note: '期初余额', demo: true,
    entries: [
      { accountId: 'bank',   amount:  2400000 },
      { accountId: 'alipay', amount:   400000 },
      { accountId: 'wechat', amount:   200000 },
      { accountId: 'cash',   amount:   100000 },
      { accountId: 'fund',   amount:   400000 },
      { accountId: 'credit', amount:  -300000 },
      { accountId: 'salary', amount: -3200000 },
    ],
  });

  // 三个月工资
  [2, 1, 0].forEach((m) => {
    rows.push({
      id: uid(), at: iso(m, 10, 9), kind: 'income', note: '工资 · 到账', demo: true,
      entries: [
        { accountId: 'bank',   amount:  850000 },
        { accountId: 'salary', amount: -850000 },
      ],
    });
  });

  // 每月开销（约 5,200 元，储蓄率 ~34%，接近真实）
  const monthly = [
    { d: 5,  cat: 'life',    amt: 350000, note: '房租',           acc: 'bank'   },
    { d: 8,  cat: 'food',    amt:   3800, note: '午饭 · 食堂',    acc: 'wechat' },
    { d: 9,  cat: 'traffic', amt:   1200, note: '地铁 · 通勤',    acc: 'alipay' },
    { d: 11, cat: 'food',    amt:   4500, note: '晚饭 · 外卖',    acc: 'wechat' },
    { d: 13, cat: 'life',    amt:  18000, note: '日用 · 超市',    acc: 'alipay' },
    { d: 15, cat: 'food',    amt:   5200, note: '午饭 · 食堂',    acc: 'wechat' },
    { d: 17, cat: 'traffic', amt:   1200, note: '地铁 · 通勤',    acc: 'alipay' },
    { d: 19, cat: 'growth',  amt:   8900, note: '买书',           acc: 'alipay' },
    { d: 20, cat: 'food',    amt:   2800, note: '早饭',           acc: 'wechat' },
    { d: 21, cat: 'life',    amt:  22000, note: '超市',           acc: 'alipay' },
    { d: 22, cat: 'food',    amt:   3500, note: '外卖',           acc: 'wechat' },
    { d: 23, cat: 'fun',     amt:   9800, note: '电影',           acc: 'wechat' },
    { d: 24, cat: 'life',    amt:  40000, note: '衣服',           acc: 'bank'   },
    { d: 25, cat: 'food',    amt:  28000, note: '朋友聚餐',       acc: 'wechat' },
    { d: 26, cat: 'traffic', amt:   1200, note: '地铁 · 通勤',    acc: 'alipay' },
    { d: 27, cat: 'food',    amt:   4200, note: '午饭',           acc: 'wechat' },
    { d: 28, cat: 'life',    amt:   3900, note: '话费',           acc: 'alipay' },
    { d: 28, cat: 'life',    amt:  12000, note: '水电',           acc: 'alipay' },
  ];

  const wave = [1.0, 1.08, 0.96];
  [2, 1, 0].forEach((m, i) => {
    monthly.forEach((e) => {
      // 取整到元，避免出现 25.76 这种碎数
      const amt = Math.round((e.amt * wave[i]) / 100) * 100;
      rows.push({
        id: uid(), at: iso(m, e.d), kind: 'expense', note: e.note, demo: true,
        entries: [
          { accountId: e.acc, amount: -amt },
          { accountId: e.cat, amount:  amt },
        ],
      });
    });
  });

  // 副业收入
  rows.push({
    id: uid(), at: iso(0, 13), kind: 'income', note: '稿费结算 · 头条', demo: true,
    entries: [
      { accountId: 'bank', amount:  32000 },
      { accountId: 'side', amount: -32000 },
    ],
  });

  // 信用卡还款
  rows.push({
    id: uid(), at: iso(0, 5), kind: 'transfer', note: '信用卡还款', demo: true,
    entries: [
      { accountId: 'bank',   amount: -60000 },
      { accountId: 'credit', amount:  60000 },
    ],
  });

  rows.forEach((t) => s.addTransaction(t));
}

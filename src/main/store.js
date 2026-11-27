'use strict';

const fs = require('fs');
const path = require('path');

/**
 * 本地存储
 *
 * V0.1 用 JSON 文件，理由：
 *   1. 零 native 依赖，装完即跑（better-sqlite3 在 Electron 里要 rebuild）
 *   2. 个人记账数据量小（几千条），全量序列化无压力
 *   3. 接口已抽象，后续换 SQLite 只改这个文件
 *
 * 写入用「临时文件 + rename」保证原子性，断电不会写坏。
 */

const EMPTY = () => ({
  version: 1,
  createdAt: new Date().toISOString(),
  accounts: [],
  transactions: [],
  journals: [],
  conversations: [],
  settings: { talkAsk: false },
  meta: { demo: false },
});

class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.data = null;
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        this.data = JSON.parse(raw);
        // 老数据补齐：资产调整账户 + 日记字段，补了就落盘，别每次开机重补
        let dirty = ensureAccounts(this.data);
        if (ensureJournals(this.data)) dirty = true;
        if (ensureConversations(this.data)) dirty = true;
        if (ensureSettings(this.data)) dirty = true;
        if (dirty) this.save();
      } else {
        this.data = EMPTY();
        this.data.accounts = defaultAccounts();
        this.save();
      }
    } catch (err) {
      // 文件损坏时先备份，再重建，绝不静默丢数据
      const bak = `${this.filePath}.broken-${Date.now()}`;
      try { fs.copyFileSync(this.filePath, bak); } catch (_) {}
      this.data = EMPTY();
      this.data.accounts = defaultAccounts();
      this.save();
    }
    return this.data;
  }

  save() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  get accounts() { return this.data.accounts; }
  get transactions() { return this.data.transactions; }
  get journals() { return this.data.journals; }
  get conversations() { return this.data.conversations; }

  /* ---------------- 偏好设置 ----------------
     默认不追问：观澜只接住用户写下的，不反问、不布置。 */

  getSettings() {
    const s = this.data.settings;
    return { talkAsk: !!(s && s.talkAsk) };
  }

  setTalkAsk(on) {
    if (!this.data.settings || typeof this.data.settings !== 'object') this.data.settings = {};
    this.data.settings.talkAsk = !!on;
    this.save();
    return this.getSettings();
  }

  addTransaction(tx) {
    this.data.transactions.push(tx);
    this.save();
    return tx;
  }

  deleteTransaction(id) {
    const i = this.data.transactions.findIndex(t => t.id === id);
    if (i >= 0) {
      this.data.transactions.splice(i, 1);
      this.save();
      return true;
    }
    return false;
  }

  /** 清空示例数据，但保留真实数据（日记永远不动） */
  clearDemo() {
    this.data.transactions = this.data.transactions.filter(t => !t.demo);
    this.data.meta.demo = false;
    this.save();
  }

  /* ---------------- 财富日记 ----------------
     日记不是交易，不进账目；一天一篇，同一天再写就是改。 */

  listJournals() {
    return [...(this.data.journals || [])].sort((a, b) => (
      b.date.localeCompare(a.date) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    ));
  }

  /** @returns 存下来的那篇日记 */
  saveJournal({ date, text, encouragement }) {
    const cur = (this.data.journals || []).find((j) => j.date === date);
    if (cur) {
      cur.text = text;
      cur.encouragement = encouragement || cur.encouragement || null;
      cur.updatedAt = now();
      this.save();
      return cur;
    }
    const j = {
      id: 'j' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
      date,
      text,
      encouragement: encouragement || null,
      createdAt: now(),
      updatedAt: now(),
    };
    this.data.journals.push(j);
    this.save();
    return j;
  }

  deleteJournal(id) {
    const i = (this.data.journals || []).findIndex((j) => j.id === id);
    if (i < 0) return false;
    this.data.journals.splice(i, 1);
    this.save();
    return true;
  }

  /* ---------------- 和观澜谈谈 ----------------
     咨询对话按天存，独立于日记正文；删日记不删对话。 */

  getConversation(date) {
    const c = (this.data.conversations || []).find((x) => x.date === date);
    return c || { date, turns: [] };
  }

  appendTurn(date, turn) {
    let c = (this.data.conversations || []).find((x) => x.date === date);
    if (!c) {
      c = { date, turns: [], createdAt: now() };
      this.data.conversations.push(c);
    }
    const t = {
      id: 't' + Date.now().toString(36) + Math.floor(Math.random() * 1e5).toString(36),
      role: turn.role === 'user' ? 'user' : 'guide',
      text: String(turn.text || ''),
      source: turn.source === 'ai' ? 'ai' : 'local',
      theme: turn.theme || '',
      at: now(),
    };
    c.turns.push(t);
    // 只留最近 60 轮，避免本地文件无限膨胀
    if (c.turns.length > 60) c.turns = c.turns.slice(-60);
    c.updatedAt = now();
    this.save();
    return c.turns;
  }

  /**
   * AI 那句回来后按 id 替换对应那一轮的本地回应。
   * 用 id 而不是「最后一条」：用户连说两句时两个请求并发，不能互相覆盖。
   */
  replaceGuide(date, turnId, text, source) {
    const c = (this.data.conversations || []).find((x) => x.date === date);
    if (!c) return null;
    const t = c.turns.find((x) => x.id === turnId && x.role === 'guide');
    if (!t) return null;
    t.text = String(text);
    t.source = source === 'ai' ? 'ai' : 'local';
    this.save();
    return c.turns;
  }

  clearConversation(date) {
    this.data.conversations = (this.data.conversations || []).filter((x) => x.date !== date);
    this.save();
    return { date, turns: [] };
  }

  /* ---------------- 账户 ---------------- */

  accountById(id) {
    return this.data.accounts.find((a) => a.id === id) || null;
  }

  /** 新增账户，id 由名字与时间生成，不依赖外部 */
  addAccount({ name, type }) {
    const clean = String(name || '').trim();
    if (!clean) return { ok: false, reason: '账户名不能为空' };
    if (clean.length > 20) return { ok: false, reason: '名字太长了' };
    if (type !== 'asset' && type !== 'liability') return { ok: false, reason: '类型不对' };

    const same = this.data.accounts.find(
      (a) => !a.archived && a.type === type && a.name === clean
    );
    if (same) return { ok: false, reason: '已经有一个同名账户了' };

    let id = 'a' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
    while (this.accountById(id)) id += 'x';

    const acc = {
      id,
      name: clean,
      type,
      subtype: null,
      isLiquid: type === 'asset',
      archived: false,
      createdAt: now(),
    };
    this.data.accounts.push(acc);
    this.save();
    return { ok: true, account: acc };
  }

  renameAccount(id, name) {
    const acc = this.accountById(id);
    if (!acc) return { ok: false, reason: '账户不存在' };
    const clean = String(name || '').trim();
    if (!clean) return { ok: false, reason: '账户名不能为空' };
    if (clean.length > 20) return { ok: false, reason: '名字太长了' };

    const dup = this.data.accounts.find(
      (a) => a.id !== id && !a.archived && a.type === acc.type && a.name === clean
    );
    if (dup) return { ok: false, reason: '已经有一个同名账户了' };

    acc.name = clean;
    this.save();
    return { ok: true, account: acc };
  }

  /** 账户被分录引用过就不能真删，否则历史账目会指向一个不存在的账户 */
  hasEntries(accountId) {
    return this.data.transactions.some(
      (t) => (t.entries || []).some((e) => e.accountId === accountId)
    );
  }

  removeAccount(id) {
    const acc = this.accountById(id);
    if (!acc) return { ok: false, reason: '账户不存在' };
    if (acc.type !== 'asset' && acc.type !== 'liability') {
      return { ok: false, reason: '这个账户不能删' };
    }

    // 至少留一个资产账户，否则记账时无处可记
    const aliveAssets = this.data.accounts.filter(
      (a) => a.type === 'asset' && !a.archived && a.id !== id
    );
    if (acc.type === 'asset' && aliveAssets.length === 0) {
      return { ok: false, reason: '至少保留一个资产账户' };
    }

    if (this.hasEntries(id)) {
      acc.archived = true;
      this.save();
      return { ok: true, archived: true, account: acc };
    }

    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    this.save();
    return { ok: true, archived: false, account: acc };
  }
}

/**
 * 老数据补齐：早期版本没有「资产调整」账户，
 * 缺了它就没法把余额改成任意数（差额无处可记）。
 */
function ensureAccounts(data) {
  if (!Array.isArray(data.accounts)) data.accounts = [];
  const has = (id) => data.accounts.some((a) => a.id === id);
  if (has('adjust')) return false;

  data.accounts.push({
    id: 'adjust',
    name: '资产调整',
    type: 'equity',
    subtype: null,
    system: true,
    isLiquid: false,
    archived: false,
    createdAt: now(),
  });
  return true;
}

/** 老数据没有 journals 字段，补齐但不覆盖已有内容 */
function ensureJournals(data) {
  if (Array.isArray(data.journals)) return false;
  data.journals = [];
  return true;
}

/** 老数据没有 conversations 字段，补齐但不覆盖已有内容 */
function ensureConversations(data) {
  if (Array.isArray(data.conversations)) return false;
  data.conversations = [];
  return true;
}

/** 老数据没有 settings 字段：补上，并默认「不追问」 */
function ensureSettings(data) {
  if (data.settings && typeof data.settings === 'object') {
    if (typeof data.settings.talkAsk !== 'boolean') {
      data.settings.talkAsk = false;
      return true;
    }
    return false;
  }
  data.settings = { talkAsk: false };
  return true;
}

/** 默认账户 */
function defaultAccounts() {
  return [
    { id: 'bank',   name: '银行卡',   type: 'asset',     subtype: 'bank',       isLiquid: true,  archived: false, createdAt: now() },
    { id: 'alipay', name: '支付宝',   type: 'asset',     subtype: 'wallet',     isLiquid: true,  archived: false, createdAt: now() },
    { id: 'wechat', name: '微信',     type: 'asset',     subtype: 'wallet',     isLiquid: true,  archived: false, createdAt: now() },
    { id: 'cash',   name: '现金',     type: 'asset',     subtype: 'cash',       isLiquid: true,  archived: false, createdAt: now() },
    { id: 'fund',   name: '基金',     type: 'asset',     subtype: 'investment', isLiquid: false, archived: false, createdAt: now() },
    { id: 'credit', name: '信用卡',   type: 'liability', subtype: 'credit',     isLiquid: false, archived: false, createdAt: now() },
    { id: 'salary', name: '工资',     type: 'income',    subtype: null,         isLiquid: false, archived: false, createdAt: now() },
    { id: 'side',   name: '副业收入', type: 'income',    subtype: null,         isLiquid: false, archived: false, createdAt: now() },
    { id: 'food',   name: '餐饮',     type: 'expense',   subtype: null,         isLiquid: false, archived: false, createdAt: now(), nature: 'living' },
    { id: 'traffic',name: '交通',     type: 'expense',   subtype: null,         isLiquid: false, archived: false, createdAt: now(), nature: 'living' },
    { id: 'life',   name: '日用',     type: 'expense',   subtype: null,         isLiquid: false, archived: false, createdAt: now(), nature: 'living' },
    { id: 'growth', name: '成长',     type: 'expense',   subtype: null,         isLiquid: false, archived: false, createdAt: now(), nature: 'growth' },
    { id: 'fun',    name: '娱乐',     type: 'expense',   subtype: null,         isLiquid: false, archived: false, createdAt: now(), nature: 'leisure' },
    // 只用来配平「直接把余额改成某个数」的差额，界面上不出现
    { id: 'adjust', name: '资产调整', type: 'equity',    subtype: null,         isLiquid: false, archived: false, createdAt: now(), system: true },
  ];
}

function now() { return new Date().toISOString(); }

module.exports = { Store, defaultAccounts };

'use strict';

const fs = require('fs');
const path = require('path');
const journal = require('../core/journal');
const counselCore = require('../core/counsel');

/**
 * 可选的 AI 财务心理咨询师 —— 智谱 GLM-4-Flash（免费、兼容 OpenAI 格式）
 *
 * Key 持久化（修「压根留不住」）：
 *   - 主存一份明文 ai-key.json，放在 app 的 userData 目录（不在仓库里，
 *     也不进账目数据 git 跟踪范围）；这个文件不依赖系统密钥环，换任何
 *     启动方式都读得回来。
 *   - 系统密钥环可用时，额外写一份加密副本 ai-key.bin；但**绝不删主存**。
 *   - 读取顺序：主存 → 旧明文 → 加密副本（解出来后顺手回写主存自愈）。
 *     任何一环失败都继续往下试，不再像之前那样解密一失败就返回空。
 *   - 渲染进程只能拿「配了没 / 存了多久」，永远拿不到 Key 本身。
 *
 * 边界：所有计算与事实由本地确定性代码给出；AI 只负责把话说得贴合人。
 * 没 Key、断网、超时、或输出触发语气守卫，一律回退本地咨询师回应。
 */

const ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const MODEL = 'glm-4-flash';

let dir = null;
let mainFile = null;      // 明文主存：ai-key.json
let legacyPlain = null;   // 旧版明文：ai-key.txt
let encFile = null;       // 加密副本：ai-key.bin
let safeStorage = null;
let lastError = '';

function init(userDataPath) {
  dir = userDataPath;
  mainFile = path.join(dir, 'ai-key.json');
  legacyPlain = path.join(dir, 'ai-key.txt');
  encFile = path.join(dir, 'ai-key.bin');
  try {
    const e = require('electron');
    if (e && e.safeStorage) safeStorage = e.safeStorage;
  } catch (_) { /* 纯 Node 测试环境 */ }
}

function encryptionOK() {
  try { return !!(safeStorage && safeStorage.isEncryptionAvailable()); }
  catch (_) { return false; }
}

function readJsonKey() {
  try {
    if (!fs.existsSync(mainFile)) return '';
    const o = JSON.parse(fs.readFileSync(mainFile, 'utf8'));
    return String(o.key || '').trim();
  } catch (_) { return ''; }
}

function readLegacyPlain() {
  try {
    return fs.existsSync(legacyPlain) ? fs.readFileSync(legacyPlain, 'utf8').trim() : '';
  } catch (_) { return ''; }
}

function readEncrypted() {
  try {
    if (!encryptionOK() || !fs.existsSync(encFile)) return '';
    return safeStorage.decryptString(fs.readFileSync(encFile)).trim();
  } catch (_) { return ''; }
}

/** 读 Key：三级回退，任何一步失败都不短路；加密副本解出来就自愈写回主存 */
function readKey() {
  const k = readJsonKey() || readLegacyPlain() || readEncrypted();
  if (k && !readJsonKey()) writeMain(k);   // 自愈：只有旧文件时补上主存
  return k;
}

function writeMain(key) {
  fs.writeFileSync(mainFile, JSON.stringify({
    key,
    savedAt: new Date().toISOString(),
  }, null, 2), 'utf8');
  try { fs.chmodSync(mainFile, 0o600); } catch (_) {}
}

function savedAt() {
  try {
    if (fs.existsSync(mainFile)) {
      return JSON.parse(fs.readFileSync(mainFile, 'utf8')).savedAt || '';
    }
  } catch (_) {}
  return '';
}

function status() {
  const configured = !!readKey();
  return {
    configured,
    encrypted: encryptionOK(),
    storage: configured ? (fs.existsSync(mainFile) ? '本机文件' : '系统密钥环') : 'none',
    savedAt: configured ? savedAt() : '',
    model: MODEL,
    lastError: lastError || '',
  };
}

/** 只写不读：渲染进程传进来的 Key 永远不会通过 IPC 回去 */
function setKey(key) {
  const k = String(key || '').trim();
  if (!k) return { ok: false, reason: 'Key 是空的' };

  try {
    // 主存优先，且必须成功；失败就直接报错，不再静默
    writeMain(k);
    lastError = '';

    // 加密副本只是增强，写不写成都无所谓
    try {
      if (encryptionOK()) fs.writeFileSync(encFile, safeStorage.encryptString(k));
    } catch (err) {
      lastError = '加密副本没写成（不影响保存）：' + err.message;
    }

    // 旧明文留着无害，但内容同步一下，避免以后读到过期的
    try { fs.writeFileSync(legacyPlain, k, 'utf8'); } catch (_) {}

    return { ok: true, ...status() };
  } catch (err) {
    lastError = err.message;
    return { ok: false, reason: '没存下：' + err.message };
  }
}

function clearKey() {
  for (const f of [mainFile, legacyPlain, encFile]) {
    try { if (f && fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
  }
  lastError = '';
  return { ok: true, ...status() };
}

/** 真正打一次模型；调用方负责在失败时回退本地咨询师 */
async function callGLM(messages, maxTokens = 420) {
  const key = readKey();
  if (!key) return { ok: false, reason: '还没接上' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        messages,
        temperature: 0.6,
        max_tokens: maxTokens,
        stream: false,
      }),
    });

    if (!res.ok) return { ok: false, reason: `服务返回 ${res.status}` };

    const data = await res.json();
    const raw = data && data.choices && data.choices[0]
      && data.choices[0].message && data.choices[0].message.content;
    return { ok: true, raw: String(raw == null ? '' : raw) };
  } catch (err) {
    return { ok: false, reason: err && err.name === 'AbortError' ? '超时了' : '连不上' };
  } finally {
    clearTimeout(timer);
  }
}

/** 多轮咨询：带对话历史与近期日记，输出过咨询师守卫 */
async function counsel({ text = '', date = '', facts = {}, journals = [], history = [], ask = false } = {}) {
  const r = await callGLM(counselCore.buildMessages({ text, date, facts, journals, history, ask }));
  if (!r.ok) return r;
  const clean = counselCore.sanitizeCounsel(r.raw, { ask });
  if (!clean) return { ok: false, reason: '这句没过边界守卫' };
  return { ok: true, text: clean, source: 'ai' };
}

/** 兼容旧的「试一句」入口：单轮，走同一套咨询师口径 */
async function encourage({ text = '', date = '', facts = {}, ask = false } = {}) {
  return counsel({ text, date, facts, journals: [], history: [], ask });
}

module.exports = {
  init, status, setKey, clearKey,
  counsel, encourage, callGLM,
  readKey,            // 仅供本地诊断脚本使用，不暴露给渲染进程
  ENDPOINT, MODEL,
};

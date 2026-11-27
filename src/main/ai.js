'use strict';

const fs = require('fs');
const path = require('path');
const journal = require('../core/journal');

/**
 * 可选的 AI 鼓励 —— 智谱 GLM-4-Flash（免费、兼容 OpenAI 格式）
 *
 * 边界（很重要）：
 *   - API Key 只存在主进程侧，用系统密钥环加密后落盘；
 *     渲染进程只能问「配了没有」，拿不到 Key 本身。
 *   - 所有计算、事实仍由本地确定性代码给出，AI 只负责把事实换一种说法。
 *   - AI 不可用 / 超时 / 说错话（触发语气守卫）时，一律回退本地鼓励，
 *     绝不把错误或空话摆到用户面前。
 */

const ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const MODEL = 'glm-4-flash';

let encFile = null;
let plainFile = null;
let safeStorage = null;

function init(userDataPath) {
  encFile = path.join(userDataPath, 'ai-key.bin');
  plainFile = path.join(userDataPath, 'ai-key.txt');
  try {
    // 测试/纯 Node 环境下 require('electron') 会给出路径字符串，容错处理
    const e = require('electron');
    if (e && e.safeStorage) safeStorage = e.safeStorage;
  } catch (_) { /* 忽略 */ }
}

function encryptionOK() {
  try {
    return !!(safeStorage && safeStorage.isEncryptionAvailable());
  } catch (_) { return false; }
}

function readKey() {
  if (encryptionOK() && fs.existsSync(encFile)) {
    try {
      return safeStorage.decryptString(fs.readFileSync(encFile)).trim();
    } catch (_) { return ''; }
  }
  if (fs.existsSync(plainFile)) {
    try { return fs.readFileSync(plainFile, 'utf8').trim(); } catch (_) { return ''; }
  }
  return '';
}

function status() {
  return {
    configured: !!readKey(),
    encrypted: encryptionOK(),
    model: MODEL,
  };
}

/** 只写不读：渲染进程传进来的 Key 永远不会通过 IPC 回去 */
function setKey(key) {
  const k = String(key || '').trim();
  if (!k) return { ok: false, reason: 'Key 是空的' };

  try {
    if (encryptionOK()) {
      fs.writeFileSync(encFile, safeStorage.encryptString(k));
      try { if (fs.existsSync(plainFile)) fs.unlinkSync(plainFile); } catch (_) {}
    } else {
      // 系统密钥环不可用时退明文，但单独一个文件、且不进账目数据
      fs.writeFileSync(plainFile, k, 'utf8');
    }
    return { ok: true, ...status() };
  } catch (err) {
    return { ok: false, reason: '没存下：' + err.message };
  }
}

function clearKey() {
  for (const f of [encFile, plainFile]) {
    try { if (f && fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
  }
  return { ok: true, ...status() };
}

/**
 * 生成一句鼓励。
 * @returns {{ok:boolean, text?:string, reason?:string}}
 */
async function encourage({ text = '', date = '', facts = {} } = {}) {
  const key = readKey();
  if (!key) return { ok: false, reason: '还没填 Key' };

  const prompt = journal.buildPrompt({ text, date, facts });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);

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
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        temperature: 0.7,
        max_tokens: 120,
        stream: false,
      }),
    });

    if (!res.ok) {
      return { ok: false, reason: `服务返回 ${res.status}` };
    }

    const data = await res.json();
    const raw = data && data.choices && data.choices[0]
      && data.choices[0].message && data.choices[0].message.content;
    const clean = journal.sanitizeAI(raw);
    if (!clean) return { ok: false, reason: '这句没过语气守卫' };

    return { ok: true, text: clean };
  } catch (err) {
    return { ok: false, reason: err && err.name === 'AbortError' ? '超时了' : '连不上' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { init, status, setKey, clearKey, encourage, ENDPOINT, MODEL };

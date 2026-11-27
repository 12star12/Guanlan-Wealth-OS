'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * 受限接口
 * 渲染进程拿不到 Node、拿不到文件系统、拿不到 API Key。
 */
contextBridge.exposeInMainWorld('api', {
  getDashboard: () => ipcRenderer.invoke('dashboard:get'),
  listTransactions: (opts) => ipcRenderer.invoke('txn:list', opts || {}),
  listAccounts: () => ipcRenderer.invoke('account:list'),

  /* 记账 */
  parseTxn: (text) => ipcRenderer.invoke('txn:parse', text),
  addQuick: (text) => ipcRenderer.invoke('txn:add-quick', text),
  addTxn: (payload) => ipcRenderer.invoke('txn:add', payload),
  deleteTransaction: (id) => ipcRenderer.invoke('txn:delete', id),

  /* 资产 */
  getAssets: () => ipcRenderer.invoke('assets:get'),
  addAccount: (payload) => ipcRenderer.invoke('account:add', payload),
  renameAccount: (payload) => ipcRenderer.invoke('account:rename', payload),
  removeAccount: (payload) => ipcRenderer.invoke('account:remove', payload),
  setBalance: (payload) => ipcRenderer.invoke('account:set-balance', payload),

  /* 财报 */
  getReport: (ym) => ipcRenderer.invoke('report:get', ym || {}),
  getReportMonths: () => ipcRenderer.invoke('report:months'),

  clearDemo: () => ipcRenderer.invoke('demo:clear'),

  /* 财富日记 */
  listJournals: () => ipcRenderer.invoke('journal:list'),
  saveJournal: (payload) => ipcRenderer.invoke('journal:save', payload),
  deleteJournal: (id) => ipcRenderer.invoke('journal:delete', id),

  /* 和观澜谈谈：财务心理咨询（多轮，本地先落盘，AI 回来再替换同一轮） */
  counselHistory: (date) => ipcRenderer.invoke('counsel:history', { date }),
  askCounsel: (payload) => ipcRenderer.invoke('counsel:ask', payload || {}),
  refineCounsel: (payload) => ipcRenderer.invoke('counsel:refine', payload || {}),
  clearCounsel: (date) => ipcRenderer.invoke('counsel:clear', { date }),

  /* 偏好设置：不追问开关，默认关 */
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setTalkAsk: (on) => ipcRenderer.invoke('settings:set-talk-ask', !!on),

  /* AI：status 只回「配了没」，Key 本身永远不回渲染进程 */
  aiStatus: () => ipcRenderer.invoke('ai:status'),
  aiSetKey: (key) => ipcRenderer.invoke('ai:set-key', key),
  aiClearKey: () => ipcRenderer.invoke('ai:clear-key'),
  aiEncourage: (payload) => ipcRenderer.invoke('ai:encourage', payload),

  /** 主进程通知数据变化 */
  onDataChanged: (cb) => ipcRenderer.on('data:changed', () => cb()),
});

'use strict';
const {decoder} = require('./room-patch');

const CONNECT_MS = 10000;
const HEARTBEAT_MS = 5000;
const STALE_MS = 7000;
const live = page => page.active || page.backgroundTracking;

function matchesViewer(view, roomId, viewer) {
  if (!viewer || (view.viewerId && view.viewerId !== viewer)) return false;
  if (view.roomId && view.roomId !== roomId) return false;
  const own = view.roster?.find(p => p.id === viewer);
  if (!own) return false;
  const match = view.match;
  if (!match) return true;
  if ((own.role ?? null) !== (match.myRole ?? null)) return false;
  return own.role === 'referee' || (own.status ?? null) === (match.myStatus ?? null);
}

// The lobby and the match page share the same socket lifecycle.
function create(api, wx, timers = globalThis) {
  const {setInterval, clearInterval, setTimeout, clearTimeout} = timers;

  function recover(page) {
    if (!live(page)) return;
    page.setData({connection: '轮询恢复中'});
    if (page.active) {
      page.startPolling();
      page.poll();
    }
    page.scheduleReconnect();
  }

  function startSocket() {
    if (!live(this) || this.socket || typeof wx.connectSocket !== 'function') return;
    const {wsUrl, mode, baseUrl} = api.config;
    const base = wsUrl || (mode === 'local' && baseUrl?.replace(/^http/, 'ws'));
    if (!base) return;

    let task, failed = false;
    // Some wx implementations call fail before connectSocket returns a task.
    const drop = () => {
      failed = true;
      if (task && this.socket === task) this.socketDropped(task);
    };
    try {
      const roomId = this.data.roomId;
      const viewer = wx.getStorageSync('v2UserId');
      const connection = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
      task = wx.connectSocket({
        url: base + '/api/v2/live?room=' + encodeURIComponent(roomId) + '&connection=' + connection + '&delta=1',
        header: {Authorization: 'Bearer ' + wx.getStorageSync('v2Token')},
        success() {},
        fail: drop
      });
      if (!task) return recover(this);
      this.socket = task;
      this.socketOpen = false;
      if (failed) return drop();

      const current = () => this.socket === task && live(this);
      const decode = decoder();
      clearTimeout(this.connectTimer);
      this.connectTimer = setTimeout(() => {
        if (!this.socketOpen) drop();
      }, CONNECT_MS);
      this.connectTimer?.unref?.();

      task.onOpen(() => {
        // A previous task may still deliver events after the next one starts.
        if (!current() || this.socketOpen) return;
        clearTimeout(this.connectTimer);
        clearTimeout(this.reconnectTimer);
        clearInterval(this.pollTimer);
        clearInterval(this.heartbeatTimer);
        this.connectTimer = this.reconnectTimer = this.pollTimer = null;
        this.socketOpen = true;
        this.reconnectAttempt = 0;
        this.lastFrameAt = Date.now();
        this.heartbeatTimer = setInterval(() => {
          if (!current()) return;
          // PONG alone cannot prove that authorized room snapshots are arriving.
          if (Date.now() - this.lastFrameAt > STALE_MS) return drop();
          try { task.send({data: 'PING', fail: drop}); } catch { drop(); }
        }, HEARTBEAT_MS);
        this.setData({connection: '实时连接'});
      });

      task.onMessage(event => {
        if (!current() || event.data === 'PONG') return;
        try {
          const view = decode(JSON.parse(event.data));
          if (!view) return;
          if (roomId !== this.data.roomId || viewer !== wx.getStorageSync('v2UserId') ||
              !matchesViewer(view, roomId, viewer)) return drop();
          this.lastFrameAt = Date.now();
          this.receiveSnapshot(view);
        } catch { drop(); }
      });
      task.onClose(drop);
      task.onError(drop);
    } catch {
      if (task) drop();
      else recover(this);
    }
  }

  function socketDropped(task) {
    if (!task || this.socket !== task) return;
    this.socket = null;
    this.socketOpen = false;
    clearTimeout(this.connectTimer);
    clearInterval(this.heartbeatTimer);
    this.connectTimer = this.heartbeatTimer = null;
    try { task.close(); } catch {}
    recover(this);
  }

  function scheduleReconnect() {
    if (!live(this) || this.socket || this.reconnectTimer != null) return;
    const attempt = this.reconnectAttempt || 0;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(attempt, 5)) + Math.floor(Math.random() * 300);
    this.reconnectAttempt = attempt + 1;
    const retry = setTimeout(() => {
      if (this.reconnectTimer !== retry) return;
      this.reconnectTimer = null;
      this.startSocket();
    }, delay);
    this.reconnectTimer = retry;
  }
  return {startSocket, socketDropped, scheduleReconnect};
}

module.exports = {create};

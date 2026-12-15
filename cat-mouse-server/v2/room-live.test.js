'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {create} = require('../../utils/room-live');
const {encoder} = require('./snapshot-stream');

function fixture({failEarly = false} = {}) {
  const tasks = [], timers = new Map(), frames = [];
  let id = 0, polls = 0;
  const clock = {
    setTimeout(fn, ms) { timers.set(++id, {fn, ms}); return id; },
    setInterval(fn, ms) { return clock.setTimeout(fn, ms); },
    clearTimeout(key) { timers.delete(key); },
    clearInterval(key) { timers.delete(key); }
  };
  const wx = {
    getStorageSync: key => key === 'v2UserId' ? 'u' : 'test-token',
    connectSocket(options) {
      const task = {
        options, closes: 0,
        onOpen(fn) { this.open = fn; },
        onMessage(fn) { this.message = fn; },
        onClose(fn) { this.closed = fn; },
        onError(fn) { this.error = fn; },
        close() { this.closes++; this.closed?.(); }
      };
      tasks.push(task);
      if (failEarly) options.fail();
      return task;
    }
  };
  const page = {
    ...create({config:{wsUrl:'ws://localhost'}}, wx, clock),
    active: true, data: {roomId:'r'}, setData() {}, startPolling() {},
    poll() { polls++; }, receiveSnapshot(view) { frames.push(view); }
  };
  function fire(key) {
    const t = timers.get(key);
    assert.ok(t, 'expected a pending timer');
    timers.delete(key);
    t.fn();
  }
  page.startSocket();
  return {page, tasks, timers, frames, fire, polls: () => polls};
}

test('late open and error from a closed socket cannot cancel the new watchdog', () => {
  const {page, tasks, timers, fire, polls} = fixture();
  const first = tasks[0];
  first.closed();
  fire(page.reconnectTimer);
  const next = tasks[1], guard = page.connectTimer;
  first.open();
  first.error();
  assert.equal(page.connectTimer, guard);
  assert.equal(timers.get(guard).ms, 10000);
  assert.equal(first.closes, 1);
  fire(guard);
  assert.equal(next.closes, 1);
  assert.equal(polls(), 2);
  assert.equal(timers.size, 1);
});

test('opening failure, error and close produce one recovery and one reconnect', () => {
  const {page, tasks, timers, polls} = fixture();
  const task = tasks[0];
  task.options.fail();
  assert.equal(polls(), 1);
  task.error();
  task.closed();
  assert.equal(task.closes, 1);
  assert.equal(polls(), 1);
  assert.equal(timers.size, 1);
  assert.ok(timers.has(page.reconnectTimer));
});

test('synchronous startup failure does not leave a half-open socket', () => {
  const {page, tasks, timers, polls} = fixture({failEarly:true});
  assert.equal(page.socket, null);
  assert.equal(tasks[0].closes, 1);
  assert.equal(polls(), 1);
  assert.equal(timers.size, 1);
  assert.ok(timers.has(page.reconnectTimer));
});

test('an authorized user in two rooms cannot feed the other room to this page', () => {
  const {tasks, frames, polls} = fixture();
  tasks[0].open();
  tasks[0].message({data:encoder()({
    version:1, serverTime:123, roomId:'other', viewerId:'u', roster:[{id:'u'}]
  })});
  assert.equal(frames.length, 0);
  assert.equal(polls(), 1);
});

test('a failed heartbeat closes once, and a background page never starts foreground polling', () => {
  const {page, tasks, timers, polls} = fixture();
  const task = tasks[0];
  task.open();
  page.backgroundTracking = true;
  page.active = false;
  task.send = ({fail}) => fail();
  timers.get(page.heartbeatTimer).fn();
  task.error();
  assert.equal(task.closes, 1);
  assert.equal(polls(), 0);
  assert.equal(timers.size, 1);
  assert.ok(timers.has(page.reconnectTimer));
});

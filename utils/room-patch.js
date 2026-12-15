'use strict';
// A socket owns one private baseline. Only commit a patch after validating every row.
const lists = new Set(['roster', 'visiblePositions', 'allPositions']);
const reserved = new Set(['__proto__', 'constructor', 'prototype']);
const copy = value => JSON.parse(JSON.stringify(value));

function apply(target, set, unset) {
  if (!set || typeof set !== 'object' || Array.isArray(set) || !Array.isArray(unset)) {
    throw Error('INVALID_FIELD');
  }
  for (const key of unset) {
    if (typeof key !== 'string' || reserved.has(key) || key in set) throw Error('INVALID_FIELD');
    delete target[key];
  }
  for (const key of Object.keys(set)) {
    if (reserved.has(key)) throw Error('INVALID_FIELD');
    target[key] = set[key];
  }
}

function updateRows(list, updates) {
  const result = list.slice();
  const touched = new Set();
  for (const [index, set, unset] of updates) {
    const old = list[index];
    if (!Number.isInteger(index) || !old || touched.has(index)) throw Error('BAD_ROW');
    touched.add(index);
    const row = {...old};
    apply(row, set, unset);
    if (!old.id || row.id !== old.id) throw Error('BAD_ID');
    result[index] = row;
  }
  return result;
}

function merge(state, frame) {
  const next = {...state};
  apply(next, frame.set, frame.unset);
  for (const [name, updates] of Object.entries(frame.rows)) {
    if (!lists.has(name) || name in frame.set || !Array.isArray(next[name]) || !Array.isArray(updates)) {
      throw Error('BAD_LIST');
    }
    next[name] = updateRows(next[name], updates);
  }
  if (next.roomId !== state.roomId || next.viewerId !== state.viewerId ||
      !Number.isSafeInteger(next.version) || next.version < state.version ||
      !Number.isFinite(next.serverTime) || next.serverTime < state.serverTime) {
    throw Error('BAD_SCOPE');
  }
  return next;
}

function decoder() {
  let state = null, seq = 0;
  return frame => {
    if (frame.type === 'SNAPSHOT') {
      if (frame.seq === undefined && !state) return frame.payload; // Full-snapshot servers.
      if (!Number.isSafeInteger(frame.seq) || frame.seq <= seq || !frame.payload) throw Error('BAD_BASELINE');
      state = copy(frame.payload);
      seq = frame.seq;
      return frame.payload;
    }
    if (frame.type !== 'ROOM_DELTA') return null;
    if (!state || frame.base !== seq || frame.seq !== seq + 1) throw Error('BASELINE_MISSING');
    state = merge(state, frame);
    seq = frame.seq;
    return copy(state);
  };
}
module.exports = {decoder};

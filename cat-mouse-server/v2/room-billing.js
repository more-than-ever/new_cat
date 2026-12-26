'use strict';

const { nextRoundRules } = require('./rules');

const HOUR = 3600000, MAX_HOURS = 12, FREE_MS = 15 * 60000;
const CAPACITIES = [15, 30, 60];
const PRICE_FEN = { 15: 1000, 30: 2000, 60: 4000 };
const live = match => match && !['FINISHED', 'CANCELLED'].includes(match.phase);
const fail = code => { throw Object.assign(new Error(code), { code }); };

// Count the seats that start() will actually allocate, including late-ready
// members. A reconnect uses the same seat. A captured participant keeps theirs
// until they leave. Desk permissions by themselves do not free a player's seat.
function seats(room) {
  const s = room.state, m = s.match;
  const people = live(m)
    ? m.participants.filter(p => (p.role === 'cat' || p.role === 'mouse') && p.status !== 'left' && !p.leftRoom)
    : s.members.filter(p => s.hostMode !== 'referee' || s.refereeId !== p.id);
  const real = people.filter(p => !p.simulated);
  const solo = people.length > real.length && (!real.length || (real.length === 1 && real[0].id === room.owner_id));
  return { players: real.length, solo };
}

// Use the same phase deadlines as the match, never wall time since creation.
// A pause (including restart recovery) freezes remainingMs. Changing a deadline
// adds the same delta to the plan and the remainder, so elapsed time is stable.
function clock(s, now) {
  const m = s.match;
  if (!live(m)) {
    const rules = nextRoundRules(s.rules);
    return { planned: rules.hidingMs + rules.chasingMs, elapsed: 0 };
  }
  const chase = s.rules.chasingMs + (m.extendedMs || 0);
  const planned = (m.hidingMs ?? s.rules.hidingMs) + chase;
  const paused = m.phase === 'PAUSED';
  const phase = paused ? m.resumePhase : m.phase;
  const left = (paused ? m.remainingMs : m.endsAt - now) + (phase === 'HIDING' ? chase : 0);
  return { planned, elapsed: Math.min(planned, Math.max(0, planned - left)) };
}

function assess(room, now, extraMs = 0) {
  const s = room.state, b = s.billing || {};
  const { capacity = 0, totalHours = 0, revision = 'v1-0' } = b;
  const { players, solo } = seats(room);
  const { planned, elapsed } = clock(s, now);
  // A practice session becomes metered upon admitting a real guest. Leaving
  // during an already metered round cannot retroactively make it free.
  const meter = live(s.match) && b.round;
  const rehearsal = meter ? meter.practice && solo : solo;
  const from = meter?.practice ? elapsed : (meter?.fromMs ?? 0);
  const roomUsed = (b.roomUsedMs || 0) + (rehearsal ? 0 : Math.max(0, elapsed - from));
  const used = (b.usedMs || 0) + (!capacity || rehearsal ? 0 : Math.max(0, elapsed - Math.max(from, meter?.paidFromMs ?? 0)));
  const roomLeft = Math.max(0, MAX_HOURS * HOUR - roomUsed);
  const left = Math.max(0, totalHours * HOUR - used);
  const round = planned + extraMs;
  const required = !rehearsal && (players > 8 || round > FREE_MS)
    ? CAPACITIES.find(n => n >= players) || 60 : 0;
  const needed = rehearsal ? 0 : round - elapsed;

  // Reserve the remainder of an ongoing free round before selling the first
  // package. A fresh GPS update/tick must not invalidate a pending order.
  const roomForSale = roomLeft - left - (!capacity && live(s.match) ? needed : 0);
  const maxAddHours = capacity
    ? Math.max(0, Math.min(MAX_HOURS - totalHours, Math.floor(roomForSale / HOUR)))
    : roomForSale >= 2 * HOUR ? 2 : 0;
  let blockCode = null;
  if (players > 60 || needed > roomLeft) blockCode = 'BILLING_LIMIT_REACHED';
  else if (required > capacity) {
    if (!capacity && maxAddHours === 0) blockCode = 'BILLING_LIMIT_REACHED';
    else blockCode = players > (capacity || 8) ? 'BILLING_CAPACITY_REQUIRED' : 'BILLING_TIME_REQUIRED';
  } else if (capacity && needed > left) {
    blockCode = needed > left + maxAddHours * HOUR ? 'BILLING_LIMIT_REACHED' : 'BILLING_TIME_REQUIRED';
  }
  return { capacity, totalHours, revision, players, round, elapsed, rehearsal, required, used, left, roomUsed, roomLeft, maxAddHours, blockCode };
}

function describe(room, now, mode, paymentReady) {
  const a = assess(room, now);
  return {
    mode, paymentReady: paymentReady === true, capacity: a.capacity, totalHours: a.totalHours,
    usedSeconds: Math.ceil(a.used / 1000), remainingSeconds: Math.floor(a.left / 1000),
    roomUsedSeconds: Math.ceil(a.roomUsed / 1000), roomRemainingSeconds: Math.floor(a.roomLeft / 1000),
    players: a.players, rehearsal: a.rehearsal, roundSeconds: Math.ceil(a.round / 1000),
    requiredCapacity: a.required, maxAddHours: a.maxAddHours, revision: a.revision, blockCode: a.blockCode
  };
}

// Evaluate in the same transaction/room lock as the real action. Observe
// exposes the same decision to the host without refusing any operation.
function check(room, now, mode, extraMs = 0) {
  if (mode !== 'observe' && mode !== 'enforce') return;
  const a = assess(room, now, extraMs);
  if (mode === 'enforce' && a.blockCode) fail(a.blockCode);
  const b = room.state.billing ||= {};
  if (!live(room.state.match)) b.round = { practice: a.rehearsal, fromMs: 0 };
  else if (b.round?.practice && !a.rehearsal) b.round = { practice: false, fromMs: a.elapsed };
}

// Called before changing phase to FINISHED/CANCELLED. Later reads, retries or
// archive writes cannot accumulate the same match twice.
function settle(room, now) {
  const b = room.state.billing;
  if (!b?.round || !live(room.state.match)) return;
  const a = assess(room, now);
  b.roomUsedMs = a.roomUsed;
  b.usedMs = a.used;
  delete b.round;
}

const extraCost = hours => Math.floor(hours / 2) * 1000 + (hours % 2) * 600;

function quote(room, plan, now) {
  const { capacity, addHours = 0 } = plan || {};
  if (!CAPACITIES.includes(capacity) || !Number.isSafeInteger(addHours) || addHours < 0) fail('BILLING_INVALID_PLAN');
  const a = assess(room, now);
  let amountFen, productId, totalHours = a.totalHours;
  if (!a.capacity) {
    if (addHours !== 0) fail('BILLING_INVALID_PLAN');
    if (a.maxAddHours < 2) fail('BILLING_LIMIT_REACHED');
    totalHours = 2;
    amountFen = PRICE_FEN[capacity];
    productId = 'cm_room_' + capacity;
  } else if (!addHours) {
    if (capacity <= a.capacity) fail('BILLING_INVALID_PLAN');
    if (!a.left && !a.maxAddHours) fail('BILLING_LIMIT_REACHED');
    amountFen = PRICE_FEN[capacity] - PRICE_FEN[a.capacity];
    productId = 'cm_upgrade_' + a.capacity + '_' + capacity;
  } else {
    if (capacity !== a.capacity) fail('BILLING_INVALID_PLAN');
    if (addHours > a.maxAddHours) fail('BILLING_LIMIT_REACHED');
    totalHours += addHours;
    amountFen = extraCost(totalHours - 2) - extraCost(a.totalHours - 2);
    productId = 'cm_extend_' + addHours + '_' + amountFen;
  }
  return { capacity, addHours, revision: a.revision, amountFen, totalHours, productId };
}

// The caller validates the paid order (room, payer and merchant receipt),
// deduplicates it and saves this mutation in that same locked transaction.
function apply(room, order, now) {
  const b = room.state.billing || {};
  if (!order || order.revision !== (b.revision || 'v1-0')) fail('BILLING_CHANGED');
  const expected = quote(room, order, now);
  if (Object.keys(expected).some(key => expected[key] !== order[key])) fail('BILLING_CHANGED');
  if (!b.capacity && live(room.state.match)) {
    b.round ||= { practice: seats(room).solo, fromMs: 0 };
    b.round.paidFromMs = clock(room.state, now).elapsed;
  }
  b.capacity = expected.capacity;
  b.totalHours = expected.totalHours;
  b.revision = 'v1-' + b.capacity + '-' + b.totalHours;
  room.state.billing = b;
}

module.exports = { describe, quote, apply, check, settle };

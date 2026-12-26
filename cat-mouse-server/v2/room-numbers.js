'use strict';

const { randomInt } = require('node:crypto');
const { short, uuid } = require('../shared/qr-protocol');

const SIZE = 10000;
const COOLDOWN_MS = 15 * 60000;
const format = n => String(n).padStart(4, '0');

// Only transitions into or out of the pool take this lock. Never lock another
// existing room afterwards. PGlite serializes the complete transaction already.
// The one-bigint namespace is distinct from commandLock's two-int namespace.
async function lock(db, embedded) {
  if (!embedded) await db.query('SELECT pg_advisory_xact_lock(90427731004::bigint)');
}

async function allocate(db, embedded, now, random = randomInt) {
  await lock(db, embedded);
  for (let i = 0; i < 6; i++) {
    const code = format(random(SIZE));
    const used = await db.query(
      'SELECT 1 FROM rooms WHERE code=$1 UNION ALL SELECT 1 FROM room_number_cooldown WHERE code=$1 AND reusable_at>$2',
      [code, now]);
    if (!used.rows.length) return code;
  }
  // Dense pools must not report exhaustion due to a random collision.
  const rows = await db.query(
    'SELECT code FROM rooms WHERE length(code)=4 UNION ALL SELECT code FROM room_number_cooldown WHERE reusable_at>$1',
    [now]);
  const used = new Set(rows.rows.map(row => row.code));
  const free = [];
  for (let i = 0; i < SIZE; i++) {
    const candidate = format(i);
    if (!used.has(candidate)) free.push(candidate);
  }
  if (!free.length) throw Object.assign(Error('ROOM_CODE_EXHAUSTED'), {code:'ROOM_CODE_EXHAUSTED'});
  return free[random(free.length)];
}

// Cooldown protects recent handwritten codes. Invitations and QR payloads
// independently bind the UUID, even long after the same digits are recycled.
async function release(db, embedded, code, now) {
  if (!short(code)) return;
  await lock(db, embedded);
  await db.query(
    'INSERT INTO room_number_cooldown (code,reusable_at) VALUES ($1,$2) ON CONFLICT(code) DO UPDATE SET reusable_at=excluded.reusable_at',
    [code, now + COOLDOWN_MS]);
}

function checkInvite(room, roomRef) {
  if (roomRef === undefined) return;
  if (!uuid(roomRef) || !short(room?.code) || room.id !== roomRef.toLowerCase()) {
    throw Object.assign(Error('INVITE_EXPIRED'), {code:'INVITE_EXPIRED'});
  }
}

module.exports = {short, allocate, release, checkInvite, COOLDOWN_MS};

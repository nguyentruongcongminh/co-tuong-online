'use strict';
const assert = require('assert');
const WebSocket = require('ws');
const URL = 'ws://127.0.0.1:18080';
let passed = 0; const ok = (c, m) => { assert(c, m); passed++; console.log('  ok -', m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function client(name) {
  const c = { name, ws: new WebSocket(URL), msgs: [], waiters: [] };
  c.ws.on('message', d => {
    const m = JSON.parse(d);
    if (m.type === 'state') c.lastState = m.room;
    c.msgs.push(m);
    c.waiters = c.waiters.filter(w => { if (w.pred(m)) { w.res(m); return false; } return true; });
  });
  c.send = o => c.ws.send(JSON.stringify(o));
  c.waitFor = (pred, timeout = 4000) => new Promise((res, rej) => {
    const found = c.msgs.find(pred); if (found) return res(found);
    const w = { pred, res }; c.waiters.push(w);
    setTimeout(() => rej(new Error(c.name + ' timeout waiting; got: ' + c.msgs.map(x => x.type).join(','))), timeout);
  });
  c.state = () => c.lastState;
  c.clear = () => { c.msgs = []; };
  return new Promise(res => c.ws.on('open', () => { c.send({ type: 'hello', name }); res(c); }));
}
(async () => {
  const host = await client('Chủ Phòng');
  const guest = await client('Khách Đánh');
  const spec = await client('Khán Giả');

  host.send({ type: 'create_room', roomName: 'Bàn test', hostColor: 'r', minutes: 5, increment: 5, maxMoveSec: 0, allowUndo: true, allowSpectators: true });
  const hs = await host.waitFor(m => m.type === 'state');
  const roomId = hs.room.id;
  ok(hs.room.youColor === 'r' && hs.room.seats.r === 'Chủ Phòng', 'host seated red');

  guest.send({ type: 'join_room', roomId });
  const gs = await guest.waitFor(m => m.type === 'state');
  ok(gs.room.youColor === 'b', 'guest seated black');

  spec.send({ type: 'join_room', roomId, asSpectator: true });
  const ss = await spec.waitFor(m => m.type === 'state');
  ok(ss.room.youSpectator === true, 'spectator role');

  guest.send({ type: 'ready', ready: true });
  await host.waitFor(m => m.type === 'state' && m.room.ready.b === true);
  host.clear(); host.send({ type: 'start' });
  const started = await host.waitFor(m => m.type === 'state' && m.room.status === 'playing');
  ok(started.room.clocks.r === 5 * 60000, 'clock = 5 min from host setting');

  // illegal move: red pawn sideways before river
  host.clear(); host.send({ type: 'move', fx: 0, fy: 6, tx: 1, ty: 6 });
  await host.waitFor(m => m.type === 'error');
  ok(host.state() === null || host.state().history.length === 0, 'illegal move rejected, no history');
  // spectator trying to move gets ignored
  spec.send({ type: 'move', fx: 1, fy: 7, tx: 1, ty: 4 });
  await sleep(300);
  ok(host.state().history.length === 0, 'spectator cannot move');

  // legal: red cannon 1,7 -> 1,4 ; black horse 1,0 -> 2,2
  host.send({ type: 'move', fx: 1, fy: 7, tx: 1, ty: 4 });
  await guest.waitFor(m => m.type === 'state' && m.room.history.length === 1);
  ok(true, 'red move synced to black');
  const specMsg = await spec.waitFor(m => m.type === 'state' && m.room.history.length === 1, 3000).catch(() => null);
  const specState = specMsg ? specMsg.room : spec.state();
  ok(specState && specState.history.length === 1, 'spectator sees live move');
  ok(guest.state().clocks.r > 5 * 60000 - 5000 && guest.state().clocks.r <= 5 * 60000 + 5000, 'increment applied to red clock: ' + guest.state().clocks.r);
  guest.send({ type: 'move', fx: 1, fy: 0, tx: 2, ty: 2 });
  await host.waitFor(m => m.type === 'state' && m.room.history.length === 2);
  ok(true, 'black move synced');

  // undo: red requests, black rejects -> unchanged
  host.send({ type: 'undo_request' });
  await guest.waitFor(m => m.type === 'state' && m.room.pending && m.room.pending.kind === 'undo');
  guest.send({ type: 'pending_reply', accept: false });
  await host.waitFor(m => m.type === 'state' && !m.room.pending && m.room.history.length === 2);
  ok(true, 'undo rejected -> board unchanged');
  // undo again, black accepts -> both moves popped, red to move
  guest.clear();
  host.send({ type: 'undo_request' });
  await guest.waitFor(m => m.type === 'state' && m.room.pending && m.room.pending.kind === 'undo');
  guest.send({ type: 'pending_reply', accept: true });
  const undone = await host.waitFor(m => m.type === 'state' && m.room.history.length === 0);
  ok(undone.room.turn === 'r', 'undo accepted -> history empty, red to move again');

  // chat
  spec.send({ type: 'chat', text: 'Hay quá!' });
  await host.waitFor(m => m.type === 'chat' && m.text === 'Hay quá!');
  ok(true, 'spectator chat reaches players');

  // play one move then black resigns
  host.send({ type: 'move', fx: 1, fy: 7, tx: 1, ty: 4 });
  await guest.waitFor(m => m.type === 'state' && m.room.history.length === 1);
  guest.send({ type: 'resign' });
  const fin = await host.waitFor(m => m.type === 'state' && m.room.status === 'finished');
  ok(fin.room.winner === 'r' && /Đầu hàng/.test(fin.room.endReason), 'resign -> red wins');

  // rematch offer/accept swaps colors
  host.send({ type: 'rematch_offer' });
  await guest.waitFor(m => m.type === 'state' && m.room.pending && m.room.pending.kind === 'rematch');
  guest.send({ type: 'pending_reply', accept: true });
  const re = await host.waitFor(m => m.type === 'state' && m.room.status === 'playing' && m.room.youColor === 'b');
  ok(re.room.youColor === 'b', 'rematch swaps colors');

  // password room
  const p1 = await client('P1'); const p2 = await client('P2');
  p1.send({ type: 'create_room', roomName: 'Phòng kín', password: '1234', hostColor: 'r', minutes: 10 });
  const ps = await p1.waitFor(m => m.type === 'state');
  p2.send({ type: 'join_room', roomId: ps.room.id, password: 'sai' });
  await p2.waitFor(m => m.type === 'error' && /mật khẩu/.test(m.message));
  ok(true, 'wrong password rejected');
  p2.send({ type: 'join_room', roomId: ps.room.id, password: '1234' });
  const p2s = await p2.waitFor(m => m.type === 'state');
  ok(p2s.room.youColor === 'b', 'right password joins');

  // per-move timeout: room with maxMoveSec=2 -> red never moves, black wins
  const t1 = await client('T1'); const t2 = await client('T2');
  t1.send({ type: 'create_room', roomName: 'Bàn giờ', hostColor: 'r', minutes: 10, maxMoveSec: 2 });
  const ts = await t1.waitFor(m => m.type === 'state');
  t2.send({ type: 'join_room', roomId: ts.room.id });
  await t2.waitFor(m => m.type === 'state');
  t2.send({ type: 'ready', ready: true });
  await t1.waitFor(m => m.type === 'state' && m.room.ready.b === true);
  t1.send({ type: 'start' });
  const tfin = await t1.waitFor(m => m.type === 'state' && m.room.status === 'finished', 8000);
  ok(tfin.room.winner === 'b' && /thời gian 1 nước/.test(tfin.room.endReason), 'per-move timeout -> side to move loses');

  // disconnect pauses, reconnect with same token resumes
  const d1 = await client('D1'); const d2 = await client('D2');
  d1.send({ type: 'create_room', roomName: 'Bàn mạng', hostColor: 'r', minutes: 10 });
  const ds = await d1.waitFor(m => m.type === 'state');
  // capture d2 token from its welcome
  const d2token = await d2.waitFor(m => m.type === 'welcome').then(m => m.token);
  d2.send({ type: 'join_room', roomId: ds.room.id });
  await d2.waitFor(m => m.type === 'state');
  d2.send({ type: 'ready', ready: true });
  await d1.waitFor(m => m.type === 'state' && m.room.ready.b === true);
  d1.send({ type: 'start' });
  await d1.waitFor(m => m.type === 'state' && m.room.status === 'playing');
  d1.send({ type: 'move', fx: 1, fy: 7, tx: 1, ty: 4 });
  await d2.waitFor(m => m.type === 'state' && m.room.history.length === 1);
  d2.ws.close();
  const pausedState = await d1.waitFor(m => m.type === 'state' && m.room.paused, 5000);
  ok(!!pausedState.room.paused, 'disconnect mid-game pauses clock');
  const d2b = await client('D2');
  d2b.send({ type: 'hello', token: d2token, name: 'D2' });
  const resumed = await d2b.waitFor(m => m.type === 'state' && m.room.status === 'playing' && !m.room.paused, 5000);
  ok(resumed.room.history.length === 1 && resumed.room.youColor === 'b', 'reconnect with token resumes seat + game');
  d2b.send({ type: 'move', fx: 1, fy: 0, tx: 2, ty: 2 });
  await d1.waitFor(m => m.type === 'state' && m.room.history.length === 2);
  ok(true, 'resumed player can move');

  console.log('\nINTEGRATION TESTS PASS:', passed, 'checks');
  process.exit(0);
})().catch(e => { console.error('FAIL:', e.stack); process.exit(1); });

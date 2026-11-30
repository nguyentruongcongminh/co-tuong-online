'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const Rules = require('./rules');

const PORT = process.env.PORT || 8080;
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const httpServer = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  if (p === '/health') { res.writeHead(200); return res.end('ok'); }
  if (p === '/rules.js') { res.writeHead(200, { 'Content-Type': MIME['.js'] }); return fs.createReadStream(path.join(__dirname, 'rules.js')).pipe(res); }
  const file = path.join(__dirname, 'public', p);
  if (!file.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const wss = new WebSocketServer({ server: httpServer });

const sessions = new Map(); // token -> {token, name, ws, roomId}
const rooms = new Map();    // id -> room
const rid = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => Date.now();

function send(sess, obj) { if (sess && sess.ws && sess.ws.readyState === 1) sess.ws.send(JSON.stringify(obj)); }
function roomMembers(room) { return [...sessions.values()].filter(s => s.roomId === room.id); }
function broadcast(room, obj) { for (const s of roomMembers(room)) send(s, obj); }
function lobbyList() {
  return [...rooms.values()].map(r => ({
    id: r.id, name: r.name, host: nameOf(r.hostToken),
    status: r.status, hasPassword: !!r.passHash, spectators: roomMembers(r).filter(s => !isPlayer(r, s)).length,
    players: [seatName(r, 'r'), seatName(r, 'b')], minutes: r.settings.minutes, increment: r.settings.increment,
    allowSpectators: r.settings.allowSpectators,
  }));
}
function broadcastLobby() { for (const s of sessions.values()) if (!s.roomId) send(s, { type: 'lobby', rooms: lobbyList() }); }
function nameOf(token) { const s = sessions.get(token); return s ? s.name : null; }
function seatName(r, c) { const t = r.seats[c]; return t ? nameOf(t) : null; }
function isPlayer(r, s) { return r.seats.r === s.token || r.seats.b === s.token; }
function colorOf(r, s) { return r.seats.r === s.token ? 'r' : r.seats.b === s.token ? 'b' : null; }

function publicState(room, sess) {
  return {
    type: 'state', room: {
      id: room.id, name: room.name, status: room.status,
      host: room.hostToken === sess.token, youColor: colorOf(room, sess),
      youSpectator: !isPlayer(room, sess),
      seats: { r: seatName(room, 'r'), b: seatName(room, 'b') },
      ready: room.ready, settings: { minutes: room.settings.minutes, increment: room.settings.increment, maxMoveSec: room.settings.maxMoveSec, allowUndo: room.settings.allowUndo, allowSpectators: room.settings.allowSpectators },
      board: room.board, turn: room.turn, history: room.history.map(h => h.move),
      clocks: room.clocks, moveClock: room.moveClock, inCheck: room.status === 'playing' ? Rules.isInCheck(room.board, room.turn) : false,
      winner: room.winner, endReason: room.endReason,
      spectators: roomMembers(room).filter(s => !isPlayer(room, s)).map(s => s.name),
      pending: room.pending ? { kind: room.pending.kind, from: nameOf(room.pending.fromToken), expiresAt: room.pending.expiresAt, yours: room.pending.fromToken === sess.token } : null,
      paused: room.paused ? { who: nameOf(room.pausedToken), until: room.pausedUntil } : false,
      lastMove: room.history.length ? room.history[room.history.length - 1].move : null,
    },
  };
}
function syncRoom(room) { for (const s of roomMembers(room)) send(s, publicState(room, s)); }

function newRoom(host, msg) {
  const id = rid();
  const settings = {
    minutes: Math.min(120, Math.max(1, +msg.minutes || 15)),
    increment: Math.min(60, Math.max(0, +msg.increment || 0)),
    maxMoveSec: Math.min(600, Math.max(0, +msg.maxMoveSec || 0)),
    allowUndo: msg.allowUndo !== false,
    allowSpectators: msg.allowSpectators !== false,
  };
  let hostColor = msg.hostColor === 'b' ? 'b' : msg.hostColor === 'random' ? (Math.random() < 0.5 ? 'r' : 'b') : 'r';
  const room = {
    id, name: String(msg.roomName || 'Phòng cờ').slice(0, 40), hostToken: host.token,
    passHash: msg.password ? hash(msg.password) : null,
    settings, seats: { r: null, b: null }, ready: { r: false, b: false },
    status: 'waiting', board: Rules.initialBoard(), turn: 'r', history: [], posCounts: {},
    clocks: { r: settings.minutes * 60000, b: settings.minutes * 60000 }, moveClock: settings.maxMoveSec * 1000,
    lastTick: null, winner: null, endReason: null, pending: null, paused: false, pausedToken: null, pausedUntil: 0,
    emptyAt: null, createdAt: now(),
  };
  room.seats[hostColor] = host.token;
  rooms.set(id, room);
  host.roomId = id;
  return room;
}
function resetGame(room, swap) {
  if (swap) { const t = room.seats.r; room.seats.r = room.seats.b; room.seats.b = t; }
  room.board = Rules.initialBoard(); room.turn = 'r'; room.history = [];
  room.posCounts = { [Rules.boardKey(room.board, 'r')]: 1 };
  room.clocks = { r: room.settings.minutes * 60000, b: room.settings.minutes * 60000 };
  room.moveClock = room.settings.maxMoveSec * 1000;
  room.status = 'playing'; room.winner = null; room.endReason = null; room.pending = null;
  room.paused = false; room.lastTick = now();
}
function endGame(room, winner, reason) {
  room.status = 'finished'; room.winner = winner; room.endReason = reason; room.pending = null; room.lastTick = null;
  syncRoom(room);
}
function tickRoom(room) {
  if (room.status !== 'playing') return;
  const t = now();
  if (room.paused) {
    if (t > room.pausedUntil) {
      const loser = room.seats.r === room.pausedToken ? 'r' : 'b';
      endGame(room, loser === 'r' ? 'b' : 'r', 'Đối thủ mất kết nối quá 60 giây');
    }
    return;
  }
  if (room.pending && t > room.pending.expiresAt) { room.pending = null; syncRoom(room); }
  if (!room.lastTick) { room.lastTick = t; return; }
  const dt = t - room.lastTick; room.lastTick = t;
  room.clocks[room.turn] -= dt;
  if (room.settings.maxMoveSec) {
    room.moveClock -= dt;
    if (room.moveClock <= 0) return endGame(room, room.turn === 'r' ? 'b' : 'r', 'Quá thời gian 1 nước đi');
  }
  if (room.clocks[room.turn] <= 0) { room.clocks[room.turn] = 0; return endGame(room, room.turn === 'r' ? 'b' : 'r', 'Hết giờ'); }
  syncRoom(room);
}
setInterval(() => {
  for (const room of rooms.values()) {
    tickRoom(room);
    const members = roomMembers(room);
    if (members.length === 0) { if (!room.emptyAt) room.emptyAt = now(); if (now() - room.emptyAt > 30 * 60000) rooms.delete(room.id); }
    else room.emptyAt = null;
  }
  broadcastLobby();
}, 500);

function leaveRoom(sess, explicit) {
  const room = rooms.get(sess.roomId);
  if (!room) { sess.roomId = null; return; }
  const c = colorOf(room, sess);
  if (!explicit) {
    // disconnect: keep seat + roomId so the same session token can rejoin; pause the clock if mid-game
    if (room.status === 'playing' && c) {
      room.paused = true; room.pausedToken = sess.token; room.pausedUntil = now() + 60000; room.lastTick = now();
      syncRoom(room);
    }
    return;
  }
  sess.roomId = null;
  if (room.status === 'playing' && c) {
    endGame(room, c === 'r' ? 'b' : 'r', 'Đối thủ rời phòng'); room.seats[c] = null;
  } else if (c) { room.seats[c] = null; room.ready[c] = false; }
  if (room.hostToken === sess.token) {
    const other = room.seats.r || room.seats.b;
    if (other) room.hostToken = other;
  }
  syncRoom(room); broadcastLobby();
}

wss.on('connection', ws => {
  let sess = null;
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'hello') {
      const token = msg.token && sessions.has(msg.token) ? msg.token : crypto.randomBytes(8).toString('hex');
      sess = sessions.get(token) || { token, roomId: null };
      sess.ws = ws; sess.name = String(msg.name || 'Khách').slice(0, 24) || 'Khách';
      sessions.set(token, sess);
      send(sess, { type: 'welcome', token, name: sess.name });
      if (sess.roomId && rooms.has(sess.roomId)) {
        const room = rooms.get(sess.roomId);
        if (room.paused && room.pausedToken === token) { room.paused = false; room.lastTick = now(); }
        send(sess, publicState(room, sess));
      } else { sess.roomId = null; send(sess, { type: 'lobby', rooms: lobbyList() }); }
      return;
    }
    if (!sess) return;
    const room = sess.roomId ? rooms.get(sess.roomId) : null;
    switch (msg.type) {
      case 'create_room': {
        if (room) leaveRoom(sess, true);
        const r = newRoom(sess, msg); syncRoom(r); broadcastLobby(); break;
      }
      case 'join_room': {
        const r = rooms.get(String(msg.roomId || '').toUpperCase());
        if (!r) { send(sess, { type: 'error', message: 'Không thấy phòng này' }); break; }
        if (r.passHash && r.passHash !== hash(msg.password || '')) { send(sess, { type: 'error', message: 'Sai mật khẩu phòng' }); break; }
        if (room) leaveRoom(sess, true);
        const freeSeat = !r.seats.r || !r.seats.b;
        if (!freeSeat && !r.settings.allowSpectators) { send(sess, { type: 'error', message: 'Phòng đã đủ 2 người và không cho khán giả' }); break; }
        sess.roomId = r.id;
        if (freeSeat && msg.asSpectator !== true) r.seats[!r.seats.r ? 'r' : 'b'] = sess.token;
        syncRoom(r); broadcastLobby(); break;
      }
      case 'leave_room': leaveRoom(sess, true); send(sess, { type: 'lobby', rooms: lobbyList() }); break;
      case 'sit': {
        if (!room || isPlayer(room, sess)) break;
        const want = msg.color === 'b' ? 'b' : 'r';
        if (!room.seats[want]) room.seats[want] = sess.token;
        else if (!room.seats[want === 'r' ? 'b' : 'r']) room.seats[want === 'r' ? 'b' : 'r'] = sess.token;
        syncRoom(room); broadcastLobby(); break;
      }
      case 'ready': {
        if (!room) break; const c = colorOf(room, sess); if (!c) break;
        room.ready[c] = !!msg.ready; syncRoom(room); break;
      }
      case 'start': {
        if (!room || room.hostToken !== sess.token) break;
        if (!room.seats.r || !room.seats.b) { send(sess, { type: 'error', message: 'Chưa đủ 2 người chơi' }); break; }
        const foe = colorOf(room, sess) === 'r' ? 'b' : 'r';
        if (!room.ready[foe]) { send(sess, { type: 'error', message: 'Đối thủ chưa sẵn sàng' }); break; }
        resetGame(room, false); syncRoom(room); broadcastLobby(); break;
      }
      case 'move': {
        if (!room || room.status !== 'playing' || room.paused) break;
        const c = colorOf(room, sess); if (!c || c !== room.turn) break;
        const m = { fx: +msg.fx, fy: +msg.fy, tx: +msg.tx, ty: +msg.ty };
        const legal = Rules.legalMoves(room.board, m.fx, m.fy).some(x => x.tx === m.tx && x.ty === m.ty);
        if (!legal) { send(sess, { type: 'error', message: 'Nước đi không hợp lệ' }); break; }
        room.history.push({ move: m, boardBefore: room.board, clocksBefore: { ...room.clocks }, moveClockBefore: room.moveClock, by: c });
        room.board = Rules.applyMove(room.board, m);
        if (room.settings.increment) room.clocks[c] += room.settings.increment * 1000;
        room.moveClock = room.settings.maxMoveSec * 1000;
        room.turn = c === 'r' ? 'b' : 'r'; room.lastTick = now();
        const key = Rules.boardKey(room.board, room.turn);
        room.posCounts[key] = (room.posCounts[key] || 0) + 1;
        if (Rules.allLegalMoves(room.board, room.turn).length === 0) {
          endGame(room, c, Rules.isInCheck(room.board, room.turn) ? 'Chiếu bí' : 'Hết nước đi'); break;
        }
        if (room.posCounts[key] >= 3) broadcast(room, { type: 'notice', message: 'Thế cờ lặp lại 3 lần — hai bên nên hòa' });
        syncRoom(room); break;
      }
      case 'undo_request': {
        if (!room || room.status !== 'playing' || !room.settings.allowUndo) break;
        const c = colorOf(room, sess); if (!c || room.pending || room.history.length === 0) break;
        room.pending = { kind: 'undo', fromToken: sess.token, expiresAt: now() + 15000 };
        syncRoom(room); break;
      }
      case 'draw_offer': {
        if (!room || room.status !== 'playing' || room.pending) break;
        if (!isPlayer(room, sess)) break;
        room.pending = { kind: 'draw', fromToken: sess.token, expiresAt: now() + 15000 };
        syncRoom(room); break;
      }
      case 'rematch_offer': {
        if (!room || room.status !== 'finished' || room.pending) break;
        if (!isPlayer(room, sess)) break;
        room.pending = { kind: 'rematch', fromToken: sess.token, expiresAt: now() + 20000 };
        syncRoom(room); break;
      }
      case 'pending_reply': {
        if (!room || !room.pending || room.pending.fromToken === sess.token) break;
        if (!isPlayer(room, sess)) break;
        const p = room.pending; room.pending = null;
        if (msg.accept) {
          if (p.kind === 'undo') {
            const requesterColor = colorOf(room, sessions.get(p.fromToken) || {});
            let pops = 0;
            while (room.history.length && pops < 2) {
              const h = room.history.pop(); pops++;
              room.board = h.boardBefore; room.clocks = { ...h.clocksBefore }; room.moveClock = h.moveClockBefore;
              if (h.by === requesterColor) break;
            }
            room.turn = requesterColor; room.lastTick = now();
          } else if (p.kind === 'draw') { endGame(room, null, 'Hòa theo thỏa thuận'); break; }
          else if (p.kind === 'rematch') { resetGame(room, true); syncRoom(room); break; }
        }
        syncRoom(room); break;
      }
      case 'resign': {
        if (!room || room.status !== 'playing') break;
        const c = colorOf(room, sess); if (!c) break;
        endGame(room, c === 'r' ? 'b' : 'r', 'Đầu hàng'); break;
      }
      case 'chat': {
        if (!room) break;
        const text = String(msg.text || '').slice(0, 300); if (!text.trim()) break;
        broadcast(room, { type: 'chat', name: sess.name, text, at: now() });
        break;
      }
    }
  });
  ws.on('close', () => { if (sess) { sess.ws = null; leaveRoom(sess, false); broadcastLobby(); } });
});

httpServer.listen(PORT, () => console.log('Xiangqi server listening on ' + PORT));

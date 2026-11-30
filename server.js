'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const Rules = require('./rules');

const PORT = process.env.PORT || 8080;
const PUBLIC_DIR = path.resolve(__dirname, 'public');
const WAIT_GRACE_MS = 20000;
const PLAY_GRACE_MS = 60000;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const httpServer = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Method Not Allowed');
  }
  let p;
  try {
    p = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad Request');
  }
  if (p === '/') p = '/index.html';
  if (p === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(req.method === 'HEAD' ? undefined : 'ok');
  }
  if (p === '/rules.js') {
    res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(path.join(__dirname, 'rules.js')).pipe(res);
  }
  const rel = p.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(404);
    return res.end('not found');
  }
  let stat;
  try { stat = fs.statSync(file); } catch { stat = null; }
  if (!stat || !stat.isFile()) {
    res.writeHead(404);
    return res.end('not found');
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server: httpServer, maxPayload: 16 * 1024 });

const sessions = new Map(); // token -> {token, name, ws, roomId, lastSeen, chatTimes}
const rooms = new Map();    // id -> room
let lastLobbyJson = '';

const rid = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const hash = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => Date.now();
const cleanName = s => String(s || '').trim().slice(0, 24) || 'Khách';
const clampInt = (val, min, max, fallback) => {
  const n = Number(val);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

function isOnline(token) {
  if (!token) return false;
  const s = sessions.get(token);
  return !!(s && s.ws && s.ws.readyState === 1);
}
function send(sess, obj) {
  if (sess && sess.ws && sess.ws.readyState === 1) {
    try { sess.ws.send(JSON.stringify(obj)); } catch {}
  }
}
function roomMembers(room) { return [...sessions.values()].filter(s => s.roomId === room.id); }
function broadcast(room, obj) {
  const payload = JSON.stringify(obj);
  for (const s of roomMembers(room)) {
    if (s.ws && s.ws.readyState === 1) {
      try { s.ws.send(payload); } catch {}
    }
  }
}
function nameOf(token) { const s = sessions.get(token); return s ? s.name : null; }
function seatName(r, c) { const t = r.seats[c]; return t ? nameOf(t) : null; }
function isPlayer(r, s) { return r.seats.r === s.token || r.seats.b === s.token; }
function colorOf(r, s) { return r.seats.r === s.token ? 'r' : r.seats.b === s.token ? 'b' : null; }

function lobbyList() {
  return [...rooms.values()].map(r => ({
    id: r.id,
    name: r.name,
    host: nameOf(r.hostToken),
    status: r.status,
    hasPassword: !!r.passHash,
    spectators: roomMembers(r).filter(s => !isPlayer(r, s) && isOnline(s.token)).length,
    players: [seatName(r, 'r'), seatName(r, 'b')],
    online: [isOnline(r.seats.r), isOnline(r.seats.b)],
    minutes: r.settings.minutes,
    increment: r.settings.increment,
    allowSpectators: r.settings.allowSpectators,
  }));
}
function broadcastLobby(force = false) {
  const payload = JSON.stringify({ type: 'lobby', rooms: lobbyList() });
  if (!force && payload === lastLobbyJson) return;
  lastLobbyJson = payload;
  for (const s of sessions.values()) {
    if (!s.roomId && s.ws && s.ws.readyState === 1) {
      try { s.ws.send(payload); } catch {}
    }
  }
}
function sendLobby(sess) {
  send(sess, { type: 'lobby', rooms: lobbyList() });
}

function publicState(room, sess) {
  const youColor = colorOf(room, sess);
  return {
    type: 'state',
    room: {
      id: room.id,
      name: room.name,
      status: room.status,
      host: room.hostToken === sess.token,
      hostColor: room.hostToken === room.seats.r ? 'r' : room.hostToken === room.seats.b ? 'b' : null,
      youColor,
      youSpectator: !youColor,
      seats: { r: seatName(room, 'r'), b: seatName(room, 'b') },
      online: { r: isOnline(room.seats.r), b: isOnline(room.seats.b) },
      ready: room.ready,
      settings: { ...room.settings },
      board: room.board,
      turn: room.turn,
      history: room.history.map(h => h.move),
      clocks: room.clocks,
      moveClock: room.moveClock,
      inCheck: room.status === 'playing' ? Rules.isInCheck(room.board, room.turn) : false,
      winner: room.winner,
      endReason: room.endReason,
      spectators: roomMembers(room).filter(s => !isPlayer(room, s) && isOnline(s.token)).map(s => s.name),
      pending: room.pending ? {
        kind: room.pending.kind,
        from: nameOf(room.pending.fromToken),
        expiresAt: room.pending.expiresAt,
        yours: room.pending.fromToken === sess.token,
      } : null,
      paused: room.paused ? { who: nameOf(room.pausedToken), until: room.pausedUntil } : false,
      lastMove: room.history.length ? room.history[room.history.length - 1].move : null,
      serverNow: now(),
    },
  };
}
function syncRoom(room) {
  for (const s of roomMembers(room)) {
    if (s.ws && s.ws.readyState === 1) send(s, publicState(room, s));
  }
}

function ensureHost(room) {
  if (room.hostToken && (room.hostToken === room.seats.r || room.hostToken === room.seats.b)) return;
  room.hostToken = room.seats.r || room.seats.b || null;
}
function resetToWaiting(room) {
  room.board = Rules.initialBoard();
  room.turn = 'r';
  room.history = [];
  room.posCounts = {};
  room.clocks = { r: room.settings.minutes * 60000, b: room.settings.minutes * 60000 };
  room.moveClock = room.settings.maxMoveSec * 1000;
  room.status = 'waiting';
  room.winner = null;
  room.endReason = null;
  room.pending = null;
  room.paused = false;
  room.pausedToken = null;
  room.pausedUntil = 0;
  room.lastTick = null;
  room.ready = { r: false, b: false };
}
function newRoom(host, msg) {
  let id = rid();
  while (rooms.has(id)) id = rid();
  const minutes = clampInt(msg.minutes, 1, 120, 15);
  const increment = clampInt(msg.increment, 0, 60, 0);
  const maxMoveSec = clampInt(msg.maxMoveSec, 0, 600, 0);
  const settings = {
    minutes,
    increment,
    maxMoveSec,
    allowUndo: msg.allowUndo !== false,
    allowSpectators: msg.allowSpectators !== false,
  };
  const hostColor = msg.hostColor === 'b' ? 'b' : msg.hostColor === 'random' ? (Math.random() < 0.5 ? 'r' : 'b') : 'r';
  const roomName = String(msg.roomName || '').trim().slice(0, 40) || 'Phòng cờ';
  const room = {
    id,
    name: roomName,
    hostToken: host.token,
    passHash: msg.password ? hash(msg.password) : null,
    settings,
    seats: { r: null, b: null },
    ready: { r: false, b: false },
    offlineSince: { r: null, b: null },
    status: 'waiting',
    board: Rules.initialBoard(),
    turn: 'r',
    history: [],
    posCounts: {},
    clocks: { r: minutes * 60000, b: minutes * 60000 },
    moveClock: maxMoveSec * 1000,
    lastTick: null,
    lastClockSync: 0,
    winner: null,
    endReason: null,
    pending: null,
    paused: false,
    pausedToken: null,
    pausedUntil: 0,
    emptyAt: null,
    createdAt: now(),
  };
  room.seats[hostColor] = host.token;
  rooms.set(id, room);
  host.roomId = id;
  return room;
}
function resetGame(room, swap) {
  if (swap) {
    const t = room.seats.r; room.seats.r = room.seats.b; room.seats.b = t;
    const o = room.offlineSince.r; room.offlineSince.r = room.offlineSince.b; room.offlineSince.b = o;
  }
  room.board = Rules.initialBoard();
  room.turn = 'r';
  room.history = [];
  room.posCounts = { [Rules.boardKey(room.board, 'r')]: 1 };
  room.clocks = { r: room.settings.minutes * 60000, b: room.settings.minutes * 60000 };
  room.moveClock = room.settings.maxMoveSec * 1000;
  room.status = 'playing';
  room.ready = { r: false, b: false };
  room.winner = null;
  room.endReason = null;
  room.pending = null;
  room.paused = false;
  room.pausedToken = null;
  room.pausedUntil = 0;
  room.lastTick = now();
  room.lastClockSync = room.lastTick;
}
function endGame(room, winner, reason) {
  room.status = 'finished';
  room.winner = winner;
  room.endReason = reason;
  room.pending = null;
  room.paused = false;
  room.pausedToken = null;
  room.pausedUntil = 0;
  room.lastTick = null;
  syncRoom(room);
  broadcastLobby();
}

function updatePauseState(room) {
  if (room.status !== 'playing') return;
  const offCols = ['r', 'b'].filter(c => room.seats[c] && room.offlineSince[c]);
  if (offCols.length === 0) {
    if (room.paused) {
      room.paused = false;
      room.pausedToken = null;
      room.pausedUntil = 0;
      room.lastTick = now();
    }
    return;
  }
  // Pick the player who has been offline longest so their 60s timeout triggers accurately.
  offCols.sort((a, b) => room.offlineSince[a] - room.offlineSince[b]);
  const c = offCols[0];
  room.paused = true;
  room.pausedToken = room.seats[c];
  room.pausedUntil = room.offlineSince[c] + PLAY_GRACE_MS;
}

function tickRoom(room) {
  const t = now();
  if (room.status !== 'playing') {
    let changed = false;
    for (const c of ['r', 'b']) {
      const tok = room.seats[c];
      if (tok && !isOnline(tok) && room.offlineSince[c] && t - room.offlineSince[c] > WAIT_GRACE_MS) {
        const oldSess = sessions.get(tok);
        if (oldSess && oldSess.roomId === room.id) oldSess.roomId = null;
        room.seats[c] = null;
        room.ready[c] = false;
        room.offlineSince[c] = null;
        room.pending = null;
        if (room.hostToken === tok) room.hostToken = null;
        changed = true;
      }
    }
    if (changed) {
      ensureHost(room);
      if (room.status === 'finished' && (!room.seats.r || !room.seats.b)) resetToWaiting(room);
      if (!room.seats.r && !room.seats.b && roomMembers(room).filter(m => isOnline(m.token)).length === 0) {
        rooms.delete(room.id);
        return true;
      }
      syncRoom(room);
      return true;
    }
    if (room.pending && t > room.pending.expiresAt) {
      room.pending = null;
      syncRoom(room);
    }
    return false;
  }

  if (room.paused) {
    for (const c of ['r', 'b']) {
      if (room.seats[c] && room.offlineSince[c] && t - room.offlineSince[c] >= PLAY_GRACE_MS) {
        endGame(room, c === 'r' ? 'b' : 'r', 'Đối thủ mất kết nối quá 60 giây');
        return true;
      }
    }
    return false;
  }

  if (room.pending && t > room.pending.expiresAt) {
    room.pending = null;
    syncRoom(room);
  }
  if (!room.lastTick) { room.lastTick = t; return false; }
  const dt = Math.max(0, t - room.lastTick);
  room.lastTick = t;
  room.clocks[room.turn] -= dt;
  if (room.settings.maxMoveSec) {
    room.moveClock -= dt;
    if (room.moveClock <= 0) {
      room.moveClock = 0;
      endGame(room, room.turn === 'r' ? 'b' : 'r', 'Quá thời gian 1 nước đi');
      return true;
    }
  }
  if (room.clocks[room.turn] <= 0) {
    room.clocks[room.turn] = 0;
    endGame(room, room.turn === 'r' ? 'b' : 'r', 'Hết giờ');
    return true;
  }
  if (t - room.lastClockSync >= 2000) {
    room.lastClockSync = t;
    broadcast(room, { type: 'clock', clocks: room.clocks, moveClock: room.moveClock, turn: room.turn, serverNow: t });
  }
  return false;
}

setInterval(() => {
  let lobbyDirty = false;
  const t = now();
  for (const room of [...rooms.values()]) {
    if (tickRoom(room)) lobbyDirty = true;
    if (!rooms.has(room.id)) continue;
    const onlineCount = roomMembers(room).filter(s => isOnline(s.token)).length;
    if (onlineCount === 0 && !room.seats.r && !room.seats.b) {
      if (!room.emptyAt) room.emptyAt = t;
      if (t - room.emptyAt > 30 * 60000) {
        rooms.delete(room.id);
        lobbyDirty = true;
      }
    } else if (roomMembers(room).length === 0) {
      if (!room.emptyAt) room.emptyAt = t;
      if (t - room.emptyAt > 30 * 60000) {
        rooms.delete(room.id);
        lobbyDirty = true;
      }
    } else {
      room.emptyAt = null;
    }
  }
  // Prune stale disconnected sessions not in any room after 60 minutes.
  for (const [tok, s] of sessions.entries()) {
    if (!s.ws && !s.roomId && t - s.lastSeen > 60 * 60000) sessions.delete(tok);
  }
  if (lobbyDirty) broadcastLobby();
}, 500);

// WebSocket protocol heartbeat to keep proxies (e.g. Render) alive and reap dead sockets.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      try { ws.terminate(); } catch {}
      continue;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 15000);

function leaveRoom(sess, explicit) {
  const room = rooms.get(sess.roomId);
  if (!room) { sess.roomId = null; return; }
  const c = colorOf(room, sess);
  if (!explicit) {
    if (c) {
      room.offlineSince[c] = room.offlineSince[c] || now();
      if (room.status === 'playing') {
        updatePauseState(room);
        room.lastTick = now();
      }
    }
    syncRoom(room);
    broadcastLobby();
    return;
  }
  sess.roomId = null;
  if (c) {
    room.offlineSince[c] = null;
    if (room.status === 'playing') {
      endGame(room, c === 'r' ? 'b' : 'r', 'Đối thủ rời phòng');
      room.seats[c] = null;
      room.ready[c] = false;
    } else {
      room.seats[c] = null;
      room.ready[c] = false;
      if (room.status === 'finished') resetToWaiting(room);
    }
    room.pending = null;
  }
  if (room.hostToken === sess.token) {
    room.hostToken = null;
    ensureHost(room);
  }
  const onlineMembers = roomMembers(room).filter(s => isOnline(s.token));
  if (!room.seats.r && !room.seats.b && onlineMembers.length === 0) {
    rooms.delete(room.id);
    broadcastLobby();
    return;
  }
  syncRoom(room);
  broadcastLobby();
}

wss.on('connection', ws => {
  let sess = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {});

  ws.on('message', raw => {
    ws.isAlive = true;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') {
      if (ws.readyState === 1) {
        try { ws.send(JSON.stringify({ type: 'pong', t: now() })); } catch {}
      }
      return;
    }

    if (msg.type === 'hello') {
      const token = (typeof msg.token === 'string' && sessions.has(msg.token))
        ? msg.token
        : crypto.randomBytes(8).toString('hex');
      const existing = sessions.get(token);
      if (existing && existing.ws && existing.ws !== ws && existing.ws.readyState === 1) {
        try { existing.ws.close(4001, 'replaced'); } catch {}
      }
      sess = existing || { token, roomId: null, chatTimes: [] };
      const prevName = sess.name;
      sess.ws = ws;
      sess.name = cleanName(msg.name);
      sess.lastSeen = now();
      sessions.set(token, sess);
      send(sess, { type: 'welcome', token, name: sess.name });
      if (sess.roomId && rooms.has(sess.roomId)) {
        const room = rooms.get(sess.roomId);
        const c = colorOf(room, sess);
        if (c) room.offlineSince[c] = null;
        if (room.status === 'playing') updatePauseState(room);
        syncRoom(room);
        broadcastLobby();
      } else {
        sess.roomId = null;
        sendLobby(sess);
        if (prevName !== sess.name) broadcastLobby();
      }
      return;
    }

    if (!sess) return;
    if (sess.ws && sess.ws !== ws) return;
    sess.lastSeen = now();
    if (typeof msg.name === 'string' && msg.name.trim()) {
      const nextName = cleanName(msg.name);
      if (nextName !== sess.name) sess.name = nextName;
    }

    const room = sess.roomId ? rooms.get(sess.roomId) : null;
    switch (msg.type) {
      case 'get_lobby': {
        if (!room) sendLobby(sess);
        else send(sess, publicState(room, sess));
        break;
      }
      case 'create_room': {
        if (room) leaveRoom(sess, true);
        const r = newRoom(sess, msg);
        syncRoom(r);
        broadcastLobby();
        break;
      }
      case 'join_room': {
        const id = String(msg.roomId || '').trim().toUpperCase();
        const r = rooms.get(id);
        if (!r) { send(sess, { type: 'error', message: 'Không thấy phòng này' }); break; }
        if (room && room.id === r.id) {
          send(sess, publicState(r, sess));
          break;
        }
        if (r.passHash && r.passHash !== hash(msg.password || '')) {
          send(sess, { type: 'error', message: 'Sai mật khẩu phòng' });
          break;
        }
        const freeSeat = !r.seats.r || !r.seats.b;
        const asSpec = msg.asSpectator === true;
        if ((!freeSeat || asSpec) && !r.settings.allowSpectators) {
          send(sess, { type: 'error', message: freeSeat ? 'Phòng không cho khán giả xem' : 'Phòng đã đủ 2 người và không cho khán giả' });
          break;
        }
        if (room) leaveRoom(sess, true);
        sess.roomId = r.id;
        if (freeSeat && !asSpec) {
          if (r.status === 'finished') resetToWaiting(r);
          const seat = !r.seats.r ? 'r' : 'b';
          r.seats[seat] = sess.token;
          r.ready[seat] = false;
          r.offlineSince[seat] = null;
          ensureHost(r);
        }
        syncRoom(r);
        broadcastLobby();
        break;
      }
      case 'leave_room': {
        leaveRoom(sess, true);
        sendLobby(sess);
        break;
      }
      case 'sit': {
        if (!room || isPlayer(room, sess) || room.status === 'playing') break;
        const want = msg.color === 'b' ? 'b' : 'r';
        const seat = !room.seats[want] ? want : (!room.seats[want === 'r' ? 'b' : 'r'] ? (want === 'r' ? 'b' : 'r') : null);
        if (!seat) { send(sess, { type: 'error', message: 'Bàn đã đủ 2 người chơi' }); break; }
        if (room.status === 'finished') resetToWaiting(room);
        room.seats[seat] = sess.token;
        room.ready[seat] = false;
        room.offlineSince[seat] = null;
        ensureHost(room);
        syncRoom(room);
        broadcastLobby();
        break;
      }
      case 'swap_side': {
        if (!room || room.status !== 'waiting') break;
        const c = colorOf(room, sess);
        if (!c) break;
        const other = c === 'r' ? 'b' : 'r';
        if (room.seats[other]) { send(sess, { type: 'error', message: 'Ghế kia đã có người ngồi' }); break; }
        room.seats[other] = sess.token;
        room.seats[c] = null;
        room.ready[other] = room.ready[c];
        room.ready[c] = false;
        room.offlineSince[other] = null;
        room.offlineSince[c] = null;
        syncRoom(room);
        broadcastLobby();
        break;
      }
      case 'ready': {
        if (!room || room.status !== 'waiting') break;
        const c = colorOf(room, sess);
        if (!c) break;
        room.ready[c] = !!msg.ready;
        syncRoom(room);
        break;
      }
      case 'start': {
        if (!room || room.status !== 'waiting' || room.hostToken !== sess.token) break;
        if (!room.seats.r || !room.seats.b) {
          send(sess, { type: 'error', message: 'Chưa đủ 2 người chơi' });
          break;
        }
        const hostColor = colorOf(room, sess);
        const foe = hostColor === 'r' ? 'b' : 'r';
        if (!isOnline(room.seats[foe])) {
          send(sess, { type: 'error', message: 'Đối thủ đang mất kết nối' });
          break;
        }
        if (!room.ready[foe]) {
          send(sess, { type: 'error', message: 'Đối thủ chưa sẵn sàng' });
          break;
        }
        resetGame(room, false);
        syncRoom(room);
        broadcastLobby();
        break;
      }
      case 'move': {
        if (!room || room.status !== 'playing' || room.paused) break;
        const c = colorOf(room, sess);
        if (!c || c !== room.turn) break;
        const m = { fx: Number(msg.fx), fy: Number(msg.fy), tx: Number(msg.tx), ty: Number(msg.ty) };
        if (![m.fx, m.fy, m.tx, m.ty].every(Number.isInteger)) {
          send(sess, { type: 'error', message: 'Nước đi không hợp lệ' });
          break;
        }
        const t = now();
        if (room.lastTick) {
          const dt = Math.max(0, t - room.lastTick);
          room.lastTick = t;
          room.clocks[c] -= dt;
          if (room.settings.maxMoveSec) {
            room.moveClock -= dt;
            if (room.moveClock <= 0) {
              room.moveClock = 0;
              endGame(room, c === 'r' ? 'b' : 'r', 'Quá thời gian 1 nước đi');
              break;
            }
          }
          if (room.clocks[c] <= 0) {
            room.clocks[c] = 0;
            endGame(room, c === 'r' ? 'b' : 'r', 'Hết giờ');
            break;
          }
        }
        const piece = room.board[m.fy] && room.board[m.fy][m.fx];
        const legal = !!(piece && piece.c === c && Rules.legalMoves(room.board, m.fx, m.fy).some(x => x.tx === m.tx && x.ty === m.ty));
        if (!legal) {
          send(sess, { type: 'error', message: 'Nước đi không hợp lệ' });
          break;
        }
        const captured = room.board[m.ty] && room.board[m.ty][m.tx];
        const moveRec = {
          fx: m.fx,
          fy: m.fy,
          tx: m.tx,
          ty: m.ty,
          piece: piece.t,
          color: c,
          captured: captured ? captured.t : null,
        };
        const boardBefore = room.board;
        const clocksBefore = { ...room.clocks };
        const moveClockBefore = room.moveClock;
        room.board = Rules.applyMove(room.board, m);
        if (room.settings.increment) room.clocks[c] += room.settings.increment * 1000;
        room.moveClock = room.settings.maxMoveSec * 1000;
        room.turn = c === 'r' ? 'b' : 'r';
        room.lastTick = t;
        room.lastClockSync = t;
        room.pending = null;
        const key = Rules.boardKey(room.board, room.turn);
        room.posCounts[key] = (room.posCounts[key] || 0) + 1;
        room.history.push({ move: moveRec, boardBefore, clocksBefore, moveClockBefore, by: c, posKey: key });
        if (Rules.allLegalMoves(room.board, room.turn).length === 0) {
          endGame(room, c, Rules.isInCheck(room.board, room.turn) ? 'Chiếu bí' : 'Hết nước đi');
          break;
        }
        if (room.posCounts[key] >= 3) {
          broadcast(room, { type: 'notice', message: 'Thế cờ lặp lại 3 lần — hai bên nên hòa' });
        }
        syncRoom(room);
        break;
      }
      case 'undo_request': {
        if (!room || room.status !== 'playing' || room.paused || !room.settings.allowUndo) break;
        const c = colorOf(room, sess);
        if (!c || room.pending || !room.history.some(h => h.by === c)) break;
        room.pending = { kind: 'undo', fromToken: sess.token, expiresAt: now() + 15000 };
        syncRoom(room);
        break;
      }
      case 'draw_offer': {
        if (!room || room.status !== 'playing' || room.paused || room.pending) break;
        if (!isPlayer(room, sess)) break;
        room.pending = { kind: 'draw', fromToken: sess.token, expiresAt: now() + 15000 };
        syncRoom(room);
        break;
      }
      case 'rematch_offer': {
        if (!room || room.status !== 'finished' || room.pending) break;
        if (!isPlayer(room, sess) || !room.seats.r || !room.seats.b) break;
        room.pending = { kind: 'rematch', fromToken: sess.token, expiresAt: now() + 20000 };
        syncRoom(room);
        break;
      }
      case 'pending_cancel': {
        if (!room || !room.pending || room.pending.fromToken !== sess.token) break;
        room.pending = null;
        syncRoom(room);
        break;
      }
      case 'pending_reply': {
        if (!room || !room.pending || room.pending.fromToken === sess.token) break;
        if (!isPlayer(room, sess)) break;
        const p = room.pending;
        room.pending = null;
        if (msg.accept) {
          if (p.kind === 'undo' && room.status === 'playing') {
            const requesterColor = colorOf(room, sessions.get(p.fromToken) || {});
            if (requesterColor && room.history.some(h => h.by === requesterColor)) {
              let pops = 0;
              while (room.history.length && pops < 2) {
                const h = room.history.pop();
                pops++;
                if (h.posKey && room.posCounts[h.posKey]) {
                  room.posCounts[h.posKey]--;
                  if (room.posCounts[h.posKey] <= 0) delete room.posCounts[h.posKey];
                }
                room.board = h.boardBefore;
                room.clocks = { ...h.clocksBefore };
                room.moveClock = h.moveClockBefore;
                if (h.by === requesterColor) break;
              }
              room.turn = requesterColor;
              room.lastTick = now();
              room.lastClockSync = room.lastTick;
            }
          } else if (p.kind === 'draw' && room.status === 'playing') {
            endGame(room, null, 'Hòa theo thỏa thuận');
            break;
          } else if (p.kind === 'rematch' && room.status === 'finished' && room.seats.r && room.seats.b) {
            resetGame(room, true);
            syncRoom(room);
            broadcastLobby();
            break;
          }
        }
        syncRoom(room);
        break;
      }
      case 'resign': {
        if (!room || room.status !== 'playing') break;
        const c = colorOf(room, sess);
        if (!c) break;
        endGame(room, c === 'r' ? 'b' : 'r', 'Đầu hàng');
        break;
      }
      case 'chat': {
        if (!room) break;
        const text = String(msg.text || '').trim().slice(0, 300);
        if (!text) break;
        const t = now();
        sess.chatTimes = (sess.chatTimes || []).filter(ts => t - ts < 3000);
        if (sess.chatTimes.length >= 5) {
          send(sess, { type: 'error', message: 'Bạn nhắn hơi nhanh, chờ một chút nhé' });
          break;
        }
        sess.chatTimes.push(t);
        broadcast(room, { type: 'chat', name: sess.name, text, at: t });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (sess && sess.ws === ws) {
      sess.ws = null;
      leaveRoom(sess, false);
    }
  });
});

httpServer.listen(PORT, () => console.log('Xiangqi server listening on ' + PORT));

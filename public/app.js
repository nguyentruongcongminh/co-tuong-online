'use strict';
const $ = id => document.getElementById(id);
const CH = {
  r: { K: '帥', A: '仕', E: '相', H: '傌', R: '俥', C: '炮', P: '兵' },
  b: { K: '將', A: '士', E: '象', H: '馬', R: '車', C: '炮', P: '卒' },
};
const NM = { K: 'Tướng', A: 'Sĩ', E: 'Tượng', H: 'Mã', R: 'Xe', C: 'Pháo', P: 'Tốt' };

let ws = null;
let myToken = sessionStorage.getItem('xq_token') || null;
let welcomed = false;
let state = null;
let stateAt = 0;
let serverSkewMs = 0;
let selected = null;
let legalCache = [];
let reconnectAttempt = 0;
let reconnectTimer = null;
let pingTimer = null;
let pongTimer = null;
let coldStartTimer = null;
let queuedAction = null;
let autoJoinRoomId = new URLSearchParams(location.search).get('room');
let soundOn = localStorage.getItem('xq_sound') !== '0';
let audioCtx = null;

// Render-diff keys so 500ms/periodic updates never clobber clickable buttons, scroll, or pieces.
let lastLobbyKey = null;
let lastRoomId = null;
let lastBoardKey = null;
let lastPendingKey = null;
let lastHistoryKey = null;
let prevOpponentReady = false;
let prevOpponentSeated = false;

function currentName() {
  return $('myName').value.trim() || 'Khách';
}
$('myName').value = localStorage.getItem('xq_name') || '';

function updateSoundBtn() {
  $('btnSound').textContent = soundOn ? '🔊' : '🔇';
}
updateSoundBtn();
$('btnSound').onclick = () => {
  soundOn = !soundOn;
  localStorage.setItem('xq_sound', soundOn ? '1' : '0');
  updateSoundBtn();
};

function beep(freq, dur, type = 'sine', vol = 0.08) {
  if (!soundOn) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
  } catch {}
}

function toast(t) {
  const el = $('toast');
  el.textContent = t;
  el.classList.remove('hidden');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 3400);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function setConnStatus(connected, text) {
  $('connDot').classList.toggle('off', !connected);
  $('connText').textContent = text;
  if (connected) {
    clearTimeout(coldStartTimer);
    $('connBanner').classList.add('hidden');
  }
}

function send(o, queueIfLobby) {
  if (ws && ws.readyState === 1 && welcomed) {
    ws.send(JSON.stringify(o));
    return true;
  }
  if (queueIfLobby) {
    queuedAction = o;
    toast('⏳ Đang kết nối máy chủ, sẽ thực hiện ngay khi sẵn sàng...');
    if (!ws || ws.readyState > 1) connect();
    return false;
  }
  toast('⚠️ Chưa kết nối máy chủ, đang thử nối lại...');
  if (!ws || ws.readyState > 1) connect();
  return false;
}

// Lightweight modal replacing window.prompt/confirm (safe inside Zalo/Messenger WebViews).
function showModal({ title, body, askInput = false, okText = 'Đồng ý', danger = false }) {
  return new Promise(resolve => {
    $('modalTitle').textContent = title;
    $('modalBody').textContent = body || '';
    const inp = $('modalInput');
    inp.value = '';
    inp.classList.toggle('hidden', !askInput);
    $('modalOk').textContent = okText;
    $('modalOk').className = danger ? 'danger' : 'primary';
    $('modalBackdrop').classList.remove('hidden');

    const cleanup = val => {
      $('modalBackdrop').classList.add('hidden');
      $('modalOk').onclick = null;
      $('modalCancel').onclick = null;
      inp.onkeydown = null;
      $('modalBackdrop').onclick = null;
      resolve(val);
    };
    $('modalOk').onclick = () => cleanup(askInput ? inp.value : true);
    $('modalCancel').onclick = () => cleanup(askInput ? null : false);
    $('modalBackdrop').onclick = ev => { if (ev.target === $('modalBackdrop')) cleanup(askInput ? null : false); };
    inp.onkeydown = ev => {
      if (ev.key === 'Enter') cleanup(inp.value);
      else if (ev.key === 'Escape') cleanup(null);
    };
    setTimeout(() => (askInput ? inp : $('modalOk')).focus(), 20);
  });
}

function syncNameToServer() {
  const n = $('myName').value.trim();
  localStorage.setItem('xq_name', n);
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: 'hello', token: myToken, name: n || 'Khách' }));
  } else {
    connect();
  }
}
$('myName').addEventListener('change', syncNameToServer);
$('myName').addEventListener('keydown', e => { if (e.key === 'Enter') { e.target.blur(); syncNameToServer(); } });

function clearTimers() {
  clearInterval(pingTimer);
  clearTimeout(pongTimer);
  clearTimeout(reconnectTimer);
  pingTimer = null;
  pongTimer = null;
  reconnectTimer = null;
}

function sendPing(timeoutMs = 4500) {
  if (!ws || ws.readyState !== 1) return;
  try { ws.send(JSON.stringify({ type: 'ping' })); } catch {}
  clearTimeout(pongTimer);
  const targetSock = ws;
  pongTimer = setTimeout(() => {
    if (ws === targetSock && targetSock.readyState === 1) {
      setConnStatus(false, 'Mất phản hồi — đang nối lại...');
      connect(true);
    }
  }, timeoutMs);
}

function connect(force = false) {
  if (!force && ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  clearTimers();
  if (ws) {
    ws._dead = true;
    try { ws.close(); } catch {}
  }
  welcomed = false;
  setConnStatus(false, 'Đang kết nối...');
  clearTimeout(coldStartTimer);
  coldStartTimer = setTimeout(() => {
    if (!welcomed && !state) $('connBanner').classList.remove('hidden');
  }, 1800);

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const sock = new WebSocket(proto + '//' + location.host);
  ws = sock;

  sock.onopen = () => {
    if (sock !== ws) return;
    reconnectAttempt = 0;
    sock.send(JSON.stringify({ type: 'hello', token: myToken, name: currentName() }));
    pingTimer = setInterval(() => sendPing(4500), 12000);
  };

  sock.onerror = () => {};

  sock.onclose = ev => {
    if (sock !== ws || sock._dead) return;
    clearTimers();
    welcomed = false;
    if (ev && ev.code === 4001) {
      setConnStatus(false, 'Đã mở ở tab khác');
      toast('⚠️ Phiên này đã được mở ở tab khác.');
      return;
    }
    setConnStatus(false, 'Mất kết nối — thử lại...');
    const delay = Math.min(5000, 500 * Math.pow(1.6, reconnectAttempt++));
    reconnectTimer = setTimeout(() => {
      if (sock === ws) connect(true);
    }, delay);
  };

  sock.onmessage = ev => {
    if (sock !== ws) return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    if (msg.type === 'pong') {
      clearTimeout(pongTimer);
      if (msg.t) serverSkewMs = msg.t - Date.now();
      if (welcomed) setConnStatus(true, 'Đã kết nối');
      return;
    }

    if (msg.type === 'welcome') {
      myToken = msg.token;
      sessionStorage.setItem('xq_token', myToken);
      welcomed = true;
      setConnStatus(true, 'Đã kết nối');
      if (queuedAction) {
        const act = queuedAction;
        queuedAction = null;
        act.name = currentName();
        sock.send(JSON.stringify(act));
      }
      return;
    }

    if (msg.type === 'lobby') {
      const wasInRoom = !!state;
      state = null;
      selected = null;
      legalCache = [];
      lastRoomId = null;
      lastBoardKey = null;
      lastPendingKey = null;
      lastHistoryKey = null;
      showLobby(msg.rooms);
      if (wasInRoom) toast('Phòng trước đã đóng hoặc hết thời gian chờ.');
      if (autoJoinRoomId) {
        const code = autoJoinRoomId.trim().toUpperCase();
        autoJoinRoomId = null;
        const found = msg.rooms.find(r => r.id === code);
        if (found) joinRoom(found, !!(found.players[0] && found.players[1]));
        else {
          $('joinCode').value = code;
          send({ type: 'join_room', roomId: code, password: '', asSpectator: false, name: currentName() }, true);
        }
      }
      return;
    }

    if (msg.type === 'clock') {
      if (!state || state.status !== 'playing') return;
      state.clocks = msg.clocks;
      state.moveClock = msg.moveClock;
      state.turn = msg.turn;
      stateAt = Date.now();
      if (msg.serverNow) serverSkewMs = msg.serverNow - stateAt;
      updateClocks();
      return;
    }

    if (msg.type === 'state') {
      const prev = state;
      state = msg.room;
      stateAt = Date.now();
      if (state.serverNow) serverSkewMs = state.serverNow - stateAt;
      if (autoJoinRoomId && state.id === autoJoinRoomId.trim().toUpperCase()) autoJoinRoomId = null;

      if (state.id !== lastRoomId) {
        $('chatBox').innerHTML = '';
        selected = null;
        legalCache = [];
        lastBoardKey = null;
        lastPendingKey = null;
        lastHistoryKey = null;
        prevOpponentReady = false;
        prevOpponentSeated = false;
        lastRoomId = state.id;
      }

      // Sound cues for key events
      if (prev && prev.id === state.id) {
        if (state.history.length > prev.history.length) {
          const lm = state.lastMove;
          if (state.inCheck) beep(740, 0.14, 'triangle', 0.1);
          else if (lm && lm.captured) beep(320, 0.11, 'square', 0.08);
          else beep(520, 0.07, 'sine', 0.07);
        } else if (prev.status !== 'playing' && state.status === 'playing') {
          beep(660, 0.12, 'triangle', 0.09);
        } else if (prev.status === 'playing' && state.status === 'finished') {
          beep(state.winner && state.winner === state.youColor ? 880 : 260, 0.22, 'triangle', 0.09);
        }
      }

      if (state.status === 'waiting' && state.youColor) {
        const opp = state.youColor === 'r' ? 'b' : 'r';
        const oppSeated = !!state.seats[opp];
        const oppReady = !!state.ready[opp];
        if (!prevOpponentSeated && oppSeated) beep(520, 0.09, 'sine', 0.06);
        if (!prevOpponentReady && oppReady) beep(780, 0.12, 'triangle', 0.08);
        prevOpponentSeated = oppSeated;
        prevOpponentReady = oppReady;
      }

      if (selected) {
        const p = state.board[selected.y] && state.board[selected.y][selected.x];
        if (p && p.c === state.youColor && state.turn === state.youColor && state.status === 'playing' && !state.paused) {
          legalCache = Rules.legalMoves(state.board, selected.x, selected.y);
        } else {
          selected = null;
          legalCache = [];
        }
      }
      showRoom();
      return;
    }

    if (msg.type === 'chat') {
      addChat(msg);
      return;
    }
    if (msg.type === 'error') {
      toast('⚠️ ' + msg.message);
      return;
    }
    if (msg.type === 'notice') {
      toast(msg.message);
    }
  };
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (!ws || ws.readyState > 1) connect(true);
    else if (ws.readyState === 1) sendPing(3000);
  }
});
window.addEventListener('online', () => {
  if (!ws || ws.readyState > 1) connect(true);
  else sendPing(3000);
});
window.addEventListener('focus', () => {
  if (!ws || ws.readyState > 1) connect(true);
});

function showLobby(rooms) {
  $('lobbyView').classList.remove('hidden');
  $('roomView').classList.add('hidden');
  lastLobbyKey = lastLobbyKey || '';
  const nextKey = JSON.stringify(rooms);
  if (nextKey === lastLobbyKey) return;
  lastLobbyKey = nextKey;

  const el = $('roomList');
  if (!rooms.length) {
    el.innerHTML = '<p class="muted">Chưa có phòng nào. Hãy tạo phòng đầu tiên!</p>';
    return;
  }
  el.innerHTML = '';
  for (const r of rooms) {
    const row = document.createElement('div');
    row.className = 'roomrow';
    const full = !!(r.players[0] && r.players[1]);
    const stText = r.status === 'playing' ? 'Đang đánh' : r.status === 'finished' ? 'Vừa kết thúc' : 'Đang chờ';
    const redLabel = r.players[0] ? `${esc(r.players[0])}${r.online && !r.online[0] ? ' (mất kết nối)' : ''}` : '—';
    const blackLabel = r.players[1] ? `${esc(r.players[1])}${r.online && !r.online[1] ? ' (mất kết nối)' : ''}` : '—';
    const specPart = r.allowSpectators ? ` · 👁 ${r.spectators} người xem` : ' · Không khán giả';

    row.innerHTML = `<div class="info"><b>${esc(r.name)}</b> ${r.hasPassword ? '🔒' : ''}<br><span class="muted">Mã ${esc(r.id)} · Chủ: ${esc(r.host || '?')} · Đỏ: ${redLabel} vs Đen: ${blackLabel} · ${r.minutes} phút${r.increment ? ' + ' + r.increment + 's/nước' : ''} · ${stText}${specPart}</span></div>`;

    const btns = document.createElement('div');
    btns.className = 'btns';
    if (!full || r.allowSpectators) {
      const join = document.createElement('button');
      join.className = 'primary';
      join.type = 'button';
      join.textContent = full ? 'Vào xem' : 'Vào bàn';
      join.onclick = () => joinRoom(r, full);
      btns.appendChild(join);
    } else {
      const fullTag = document.createElement('span');
      fullTag.className = 'muted';
      fullTag.textContent = 'Đã đủ người';
      btns.appendChild(fullTag);
    }
    if (!full && r.allowSpectators) {
      const spec = document.createElement('button');
      spec.type = 'button';
      spec.textContent = 'Chỉ xem';
      spec.onclick = () => joinRoom(r, true);
      btns.appendChild(spec);
    }
    row.appendChild(btns);
    el.appendChild(row);
  }
}

async function joinRoom(r, asSpectator) {
  let password = '';
  if (r.hasPassword) {
    password = await showModal({
      title: 'Phòng có mật khẩu',
      body: `Nhập mật khẩu để vào phòng "${r.name}" (${r.id}):`,
      askInput: true,
      okText: 'Vào phòng',
    });
    if (password === null) return;
  }
  send({
    type: 'join_room',
    roomId: r.id,
    password,
    asSpectator: !!asSpectator,
    name: currentName(),
  }, true);
}

$('btnCreate').onclick = () => {
  if (!$('myName').value.trim()) {
    toast('Anh/chị nhập tên trước nhé');
    $('myName').focus();
    return;
  }
  send({
    type: 'create_room',
    name: currentName(),
    roomName: $('roomName').value.trim() || 'Phòng cờ',
    password: $('roomPass').value,
    hostColor: $('hostColor').value,
    minutes: +$('minutes').value,
    increment: +$('increment').value,
    maxMoveSec: +$('maxMoveSec').value,
    allowUndo: $('allowUndo').checked,
    allowSpectators: $('allowSpectators').checked,
  }, true);
};

$('btnRefresh').onclick = () => {
  if (ws && ws.readyState === 1 && welcomed) {
    lastLobbyKey = null;
    send({ type: 'get_lobby' });
  } else {
    connect(true);
  }
};

function joinByCode() {
  const code = $('joinCode').value.trim().toUpperCase();
  if (!code) {
    toast('Nhập mã phòng trước nhé');
    $('joinCode').focus();
    return;
  }
  let rooms = [];
  try { rooms = lastLobbyKey ? JSON.parse(lastLobbyKey) : []; } catch {}
  const match = rooms.find(r => r.id === code);
  if (match) joinRoom(match, !!(match.players[0] && match.players[1]));
  else send({ type: 'join_room', roomId: code, password: '', asSpectator: false, name: currentName() }, true);
}
$('btnJoinCode').onclick = joinByCode;
$('joinCode').addEventListener('keydown', e => { if (e.key === 'Enter') joinByCode(); });

$('btnCopyLink').onclick = async () => {
  if (!state) return;
  const url = `${location.origin}${location.pathname}?room=${state.id}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('✅ Đã copy link mời: ' + url);
  } catch {
    toast('Mã phòng: ' + state.id + ' · Link: ' + url);
  }
};

$('btnSwapSide').onclick = () => send({ type: 'swap_side' });
$('btnLeave').onclick = async () => {
  if (state && state.status === 'playing' && !state.youSpectator) {
    const ok = await showModal({
      title: 'Rời phòng giữa ván?',
      body: 'Nếu rời phòng lúc đang đánh, bạn sẽ bị xử thua ván này.',
      okText: 'Rời phòng',
      danger: true,
    });
    if (!ok) return;
  }
  lastLobbyKey = null;
  send({ type: 'leave_room' });
};
$('btnSit').onclick = () => send({ type: 'sit', color: 'r' });
$('btnReady').onclick = () => {
  const c = state && state.youColor;
  if (!c) return;
  send({ type: 'ready', ready: !(state.ready && state.ready[c]) });
};
$('btnStart').onclick = () => send({ type: 'start' });
$('btnUndo').onclick = () => send({ type: 'undo_request' });
$('btnDraw').onclick = () => send({ type: 'draw_offer' });
$('btnResign').onclick = async () => {
  const ok = await showModal({
    title: 'Đầu hàng?',
    body: 'Bạn chắc chắn muốn nhận thua ván này?',
    okText: 'Đầu hàng',
    danger: true,
  });
  if (ok) send({ type: 'resign' });
};
$('btnRematch').onclick = () => send({ type: 'rematch_offer' });
$('btnChat').onclick = sendChat;
$('chatInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });
function sendChat() {
  const t = $('chatInput').value.trim();
  if (t) {
    if (send({ type: 'chat', text: t })) $('chatInput').value = '';
  }
}
function addChat(m) {
  const d = document.createElement('div');
  d.innerHTML = `<b>${esc(m.name)}:</b> ${esc(m.text)}`;
  $('chatBox').appendChild(d);
  $('chatBox').scrollTop = 1e9;
}

// ---- board drawing ----
function drawBoardSvg() {
  const M = 25, C = 50;
  let s = '';
  for (let y = 0; y < 10; y++) {
    s += `<line x1="${M}" y1="${M + y * C}" x2="${M + 8 * C}" y2="${M + y * C}" stroke="#7a4a21" stroke-width="${y === 0 || y === 9 ? 3 : 1.5}"/>`;
  }
  for (let x = 0; x < 9; x++) {
    const X = M + x * C;
    if (x === 0 || x === 8) {
      s += `<line x1="${X}" y1="${M}" x2="${X}" y2="${M + 9 * C}" stroke="#7a4a21" stroke-width="3"/>`;
    } else {
      s += `<line x1="${X}" y1="${M}" x2="${X}" y2="${M + 4 * C}" stroke="#7a4a21" stroke-width="1.5"/>`;
      s += `<line x1="${X}" y1="${M + 5 * C}" x2="${X}" y2="${M + 9 * C}" stroke="#7a4a21" stroke-width="1.5"/>`;
    }
  }
  for (const [x1, y1, x2, y2] of [[3, 0, 5, 2], [5, 0, 3, 2], [3, 7, 5, 9], [5, 7, 3, 9]]) {
    s += `<line x1="${M + x1 * C}" y1="${M + y1 * C}" x2="${M + x2 * C}" y2="${M + y2 * C}" stroke="#7a4a21" stroke-width="1.5"/>`;
  }
  s += `<text x="115" y="${M + 4.5 * C + 10}" font-size="30" fill="#7a4a21" text-anchor="middle" font-weight="700">楚 河</text>`;
  s += `<text x="335" y="${M + 4.5 * C + 10}" font-size="30" fill="#7a4a21" text-anchor="middle" font-weight="700">漢 界</text>`;
  $('boardSvg').innerHTML = s;
}
drawBoardSvg();

const flip = () => state && state.youColor === 'b';
const DX = x => flip() ? 8 - x : x;
const DY = y => flip() ? 9 - y : y;
const posL = x => (5.555 + DX(x) * 11.111) + '%';
const posT = y => (5 + DY(y) * 10) + '%';
function fmt(ms) {
  ms = Math.max(0, Math.ceil(ms / 1000));
  return Math.floor(ms / 60) + ':' + String(ms % 60).padStart(2, '0');
}
function coord(x, y) { return (x + 1) + ',' + (10 - y); }

function renderBanner(r) {
  const bn = $('banner');
  bn.className = 'banner';
  if (r.paused) {
    bn.classList.add('warn');
    const sec = Math.max(0, Math.ceil((r.paused.until - (Date.now() + serverSkewMs)) / 1000));
    bn.textContent = `⏸ ${r.paused.who || 'Đối thủ'} mất kết nối — đồng hồ tạm dừng, chờ tối đa ${sec} giây...`;
    return;
  }
  if (r.status === 'finished') {
    bn.textContent = r.winner
      ? `🏁 Hết ván: ${r.winner === 'r' ? 'Đỏ' : 'Đen'} thắng — ${r.endReason || ''}`
      : `🏁 Hết ván: Hòa — ${r.endReason || ''}`;
    return;
  }
  if (r.status === 'playing') {
    if (r.inCheck) bn.classList.add('check');
    else if (r.youColor && r.turn === r.youColor) bn.classList.add('myturn');
    bn.textContent = (r.turn === 'r' ? '🔴 Lượt Đỏ' : '⚫ Lượt Đen')
      + (r.inCheck ? ' — CHIẾU!' : '')
      + (r.youColor ? (r.turn === r.youColor ? ' (lượt của bạn)' : ' (chờ đối thủ)') : ' (đang xem)');
    return;
  }
  // waiting state
  if (!r.seats.r || !r.seats.b) {
    bn.textContent = `⏳ Đang chờ người chơi thứ 2 vào bàn (Mã phòng: ${r.id}) — gửi mã hoặc bấm "Copy link mời".`;
    return;
  }
  const opp = r.youColor ? (r.youColor === 'r' ? 'b' : 'r') : null;
  if (opp && r.online && !r.online[opp]) {
    bn.classList.add('warn');
    bn.textContent = `⚠️ ${r.seats[opp]} đang mất kết nối, chờ nối lại...`;
    return;
  }
  if (r.host && opp) {
    if (r.ready[opp]) {
      bn.classList.add('ready');
      bn.textContent = `✅ ${r.seats[opp]} đã sẵn sàng! Bấm "Bắt đầu ván" để chơi ngay.`;
    } else {
      bn.textContent = `⏳ ${r.seats[opp]} đã vào bàn — đang chờ đối thủ bấm "Sẵn sàng"...`;
    }
  } else if (r.youColor) {
    if (r.ready[r.youColor]) {
      bn.classList.add('ready');
      bn.textContent = `✅ Bạn đã sẵn sàng — đang chờ chủ phòng (${r.hostColor ? r.seats[r.hostColor] : ''}) bấm "Bắt đầu ván"...`;
    } else {
      bn.textContent = '⏳ Đã đủ 2 người chơi — hãy bấm "Sẵn sàng" để chủ phòng bắt đầu ván!';
    }
  } else {
    const nonHost = r.hostColor === 'r' ? 'b' : 'r';
    bn.textContent = r.ready[nonHost]
      ? '✅ Người chơi đã sẵn sàng — chờ chủ phòng bấm "Bắt đầu ván"...'
      : '⏳ Đang chờ người chơi bấm "Sẵn sàng"...';
  }
}

function renderPending(r) {
  const pb = $('pendingBar');
  if (!r.pending) {
    lastPendingKey = null;
    pb.classList.add('hidden');
    return;
  }
  pb.classList.remove('hidden');
  const pKey = `${r.pending.kind}|${r.pending.from}|${r.pending.yours}|${r.youSpectator}`;
  const secLeft = Math.max(0, Math.ceil((r.pending.expiresAt - (Date.now() + serverSkewMs)) / 1000));
  if (pKey === lastPendingKey) {
    const sp = $('pendingSecs');
    if (sp) sp.textContent = String(secLeft);
    return;
  }
  lastPendingKey = pKey;
  pb.innerHTML = '';
  const label = { undo: 'xin đi lại', draw: 'xin hòa', rematch: 'mời ván mới (đổi quân)' }[r.pending.kind];
  const txt = document.createElement('span');
  if (r.pending.yours) {
    txt.innerHTML = `Bạn đã ${label} — chờ đối thủ trả lời (<span id="pendingSecs">${secLeft}</span>s)... `;
    pb.appendChild(txt);
    const c = document.createElement('button');
    c.type = 'button';
    c.textContent = 'Hủy';
    c.onclick = () => send({ type: 'pending_cancel' });
    pb.appendChild(c);
  } else if (!r.youSpectator) {
    txt.innerHTML = `${esc(r.pending.from || 'Đối thủ')} ${label} (<span id="pendingSecs">${secLeft}</span>s). `;
    pb.appendChild(txt);
    const a = document.createElement('button');
    a.className = 'primary';
    a.type = 'button';
    a.textContent = 'Đồng ý';
    a.onclick = () => send({ type: 'pending_reply', accept: true });
    const d = document.createElement('button');
    d.type = 'button';
    d.textContent = 'Từ chối';
    d.onclick = () => send({ type: 'pending_reply', accept: false });
    pb.appendChild(a);
    pb.appendChild(d);
  } else {
    txt.innerHTML = `${esc(r.pending.from || 'Một người chơi')} đang ${label} (<span id="pendingSecs">${secLeft}</span>s)...`;
    pb.appendChild(txt);
  }
}

function renderBoard() {
  const r = state;
  if (!r) return;
  const bKey = JSON.stringify([
    r.board, r.status, r.youColor, r.inCheck, r.turn, r.lastMove, selected, legalCache,
  ]);
  if (bKey === lastBoardKey) return;
  lastBoardKey = bKey;

  const pc = $('pieces');
  pc.innerHTML = '';
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 9; x++) {
      const p = r.board[y][x];
      if (!p) continue;
      const d = document.createElement('div');
      d.className = 'piece ' + p.c;
      d.style.left = posL(x);
      d.style.top = posT(y);
      d.textContent = CH[p.c][p.t];
      if (selected && selected.x === x && selected.y === y) d.classList.add('sel');
      if (r.lastMove && ((r.lastMove.tx === x && r.lastMove.ty === y) || (r.lastMove.fx === x && r.lastMove.fy === y))) d.classList.add('last');
      if (p.t === 'K' && r.inCheck && p.c === r.turn && r.status === 'playing') d.classList.add('kingcheck');
      d.onclick = ev => { ev.stopPropagation(); onTap(x, y); };
      pc.appendChild(d);
    }
  }
  const dt = $('dots');
  dt.innerHTML = '';
  for (const m of legalCache) {
    const d = document.createElement('div');
    d.className = 'dotmark' + (r.board[m.ty][m.tx] ? ' cap' : '');
    d.style.left = posL(m.tx);
    d.style.top = posT(m.ty);
    d.onclick = ev => { ev.stopPropagation(); onTap(m.tx, m.ty); };
    dt.appendChild(d);
  }
}

$('boardWrap').onclick = () => {
  if (!selected) return;
  selected = null;
  legalCache = [];
  renderBoard();
};

function renderMoves(r) {
  const lastM = r.history.length ? r.history[r.history.length - 1] : null;
  const hKey = `${r.history.length}|${lastM ? `${lastM.fx},${lastM.fy}-${lastM.tx},${lastM.ty}` : ''}`;
  if (hKey === lastHistoryKey) return;
  lastHistoryKey = hKey;

  const ml = $('moveList');
  const nearBottom = ml.scrollHeight - ml.scrollTop - ml.clientHeight < 40;
  ml.innerHTML = '';
  r.history.forEach((m, i) => {
    const li = document.createElement('li');
    const side = (m.color || (i % 2 === 0 ? 'r' : 'b')) === 'r' ? 'Đỏ' : 'Đen';
    const pname = m.piece && NM[m.piece] ? `${NM[m.piece]} ` : '';
    const cap = m.captured && NM[m.captured] ? ` × ${NM[m.captured]}` : '';
    li.textContent = `${side}: ${pname}(${coord(m.fx, m.fy)} → ${coord(m.tx, m.ty)})${cap}`;
    ml.appendChild(li);
  });
  if (nearBottom || r.history.length <= 1) ml.scrollTop = 1e9;
}

function renderBar(el, color) {
  const r = state;
  const name = r.seats[color] || '(trống)';
  const isHostSeat = r.hostColor === color;
  const online = !r.online || r.online[color];
  let tag = '';
  if (r.seats[color]) {
    if (!online) tag = ' <span class="offtag">· mất kết nối</span>';
    else if (r.status === 'waiting') {
      if (isHostSeat) tag = ' <span class="muted">· chủ phòng</span>';
      else tag = r.ready[color] ? ' <span class="readytag">· ✓ sẵn sàng</span>' : ' <span class="muted">· chưa sẵn sàng</span>';
    } else if (r.status === 'playing' && r.turn === color) {
      tag = ' <span class="turntag">· ● đang đi</span>';
    }
  }
  const tplKey = `${name}|${r.youColor === color}|${tag}|${r.settings.maxMoveSec}|${r.turn === color && r.status === 'playing'}`;
  if (el._tplKey !== tplKey) {
    el._tplKey = tplKey;
    el.innerHTML = `<span>${color === 'r' ? '🔴' : '⚫'} <b>${esc(name)}</b>${r.youColor === color ? ' (bạn)' : ''}${tag}</span><span class="clockwrap"><span class="moveclock hidden" id="mclock_${color}"></span><span class="clock" id="clock_${color}"></span></span>`;
  }
}

function showRoom() {
  $('lobbyView').classList.add('hidden');
  $('roomView').classList.remove('hidden');
  lastLobbyKey = null;
  const r = state;
  $('roomTitle').textContent = '♟️ ' + r.name + ' (mã ' + r.id + ')';
  $('roomMeta').textContent = `· ${r.settings.minutes} phút/bên${r.settings.increment ? ' + ' + r.settings.increment + 's mỗi nước' : ''}${r.settings.maxMoveSec ? ' · tối đa ' + r.settings.maxMoveSec + 's/nước' : ''}${r.settings.allowUndo ? '' : ' · không cho đi lại'}`;

  const bottomColor = r.youColor || 'r';
  const topColor = bottomColor === 'r' ? 'b' : 'r';
  renderBar($('barBottom'), bottomColor);
  renderBar($('barTop'), topColor);

  renderBanner(r);
  renderPending(r);
  renderBoard();
  renderMoves(r);

  const playing = r.status === 'playing';
  const isP = !r.youSpectator;
  const oppColor = r.youColor === 'r' ? 'b' : 'r';
  const canSwap = r.status === 'waiting' && isP && !r.seats[oppColor];
  const canStart = r.host && r.status === 'waiting' && r.seats.r && r.seats.b && r.ready[oppColor] && (!r.online || r.online[oppColor]);
  const hasMoved = r.youColor && r.history.some((m, idx) => (m.color || (idx % 2 === 0 ? 'r' : 'b')) === r.youColor);

  $('btnSwapSide').classList.toggle('hidden', !canSwap);
  $('btnReady').classList.toggle('hidden', !(isP && !r.host && r.status === 'waiting'));
  $('btnReady').textContent = r.ready && r.youColor && r.ready[r.youColor] ? 'Đã sẵn sàng ✓ (bấm để hủy)' : 'Sẵn sàng';
  $('btnStart').classList.toggle('hidden', !(r.host && r.status === 'waiting'));
  $('btnStart').disabled = !canStart;
  $('btnStart').classList.toggle('pulse', !!canStart);

  $('btnUndo').disabled = !(playing && isP && !r.paused && r.settings.allowUndo && hasMoved && !r.pending);
  $('btnDraw').disabled = !(playing && isP && !r.paused && !r.pending);
  $('btnResign').disabled = !(playing && isP);
  $('btnRematch').classList.toggle('hidden', !(r.status === 'finished' && isP && r.seats.r && r.seats.b));
  $('btnRematch').disabled = !!(r.pending);
  $('btnSit').classList.toggle('hidden', !(r.youSpectator && r.status !== 'playing' && (!r.seats.r || !r.seats.b)));
  $('spectators').textContent = 'Khán giả: ' + (r.spectators.length ? r.spectators.join(', ') : 'không có') + (r.youSpectator ? ' · Bạn đang xem' : '');

  updateClocks();
}

function clocksNow() {
  if (!state) return null;
  const c = { ...state.clocks };
  let mc = state.moveClock || 0;
  if (state.status === 'playing' && !state.paused) {
    const elapsed = Math.max(0, Date.now() - stateAt);
    c[state.turn] -= elapsed;
    if (state.settings.maxMoveSec) mc = Math.max(0, mc - elapsed);
  }
  return { c, mc };
}

function updateClocks() {
  const res = clocksNow();
  if (!res || !state) return;
  for (const col of ['r', 'b']) {
    const el = $('clock_' + col);
    if (el) {
      el.textContent = fmt(res.c[col]);
      el.classList.toggle('low', res.c[col] < 30000);
    }
    const mel = $('mclock_' + col);
    if (mel) {
      const showMoveClock = state.status === 'playing' && state.settings.maxMoveSec > 0 && state.turn === col;
      mel.classList.toggle('hidden', !showMoveClock);
      if (showMoveClock) {
        const s = Math.max(0, Math.ceil(res.mc / 1000));
        mel.textContent = `⏱ ${s}s`;
        mel.classList.toggle('low', s <= 10);
      }
    }
  }
  if (state.paused) renderBanner(state);
  if (state.pending) renderPending(state);
}
setInterval(updateClocks, 250);

function onTap(x, y) {
  const r = state;
  if (!r || r.status !== 'playing' || r.youSpectator || r.turn !== r.youColor || r.paused) return;
  if (selected) {
    const m = legalCache.find(mv => mv.tx === x && mv.ty === y);
    if (m) {
      send({ type: 'move', fx: m.fx, fy: m.fy, tx: m.tx, ty: m.ty });
      selected = null;
      legalCache = [];
      renderBoard();
      return;
    }
  }
  const p = r.board[y][x];
  if (p && p.c === r.youColor) {
    selected = { x, y };
    legalCache = Rules.legalMoves(r.board, x, y);
  } else {
    selected = null;
    legalCache = [];
  }
  renderBoard();
}

connect();

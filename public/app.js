'use strict';
const $ = id => document.getElementById(id);
const CH = { r: { K: '帥', A: '仕', E: '相', H: '傌', R: '俥', C: '炮', P: '兵' }, b: { K: '將', A: '士', E: '象', H: '馬', R: '車', C: '炮', P: '卒' } };
const NM = { K: 'Tướng', A: 'Sĩ', E: 'Tượng', H: 'Mã', R: 'Xe', C: 'Pháo', P: 'Tốt' };
let ws = null, myToken = sessionStorage.getItem('xq_token') || null;
let state = null, stateAt = 0, selected = null, legalCache = [];

$('myName').value = localStorage.getItem('xq_name') || '';
$('myName').addEventListener('change', () => {
  localStorage.setItem('xq_name', $('myName').value.trim());
  if (ws && ws.readyState === 1) send({ type: 'hello', token: myToken, name: $('myName').value.trim() || 'Khách' });
  else connect();
});

function toast(t) { const el = $('toast'); el.textContent = t; el.classList.remove('hidden'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.add('hidden'), 3200); }
function send(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }

function connect() {
  if (ws) { ws._dead = true; try { ws.close(); } catch {} }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const sock = new WebSocket(proto + '//' + location.host);
  ws = sock;
  sock.onopen = () => { $('connDot').classList.remove('off'); sock.send(JSON.stringify({ type: 'hello', token: myToken, name: $('myName').value.trim() || 'Khách' })); };
  sock.onclose = () => { if (sock !== ws || sock._dead) return; $('connDot').classList.add('off'); setTimeout(() => { if (sock === ws) connect(); }, 2000); };
  sock.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'welcome') { myToken = msg.token; sessionStorage.setItem('xq_token', myToken); }
    else if (msg.type === 'lobby') { state = null; showLobby(msg.rooms); }
    else if (msg.type === 'state') {
      state = msg.room; stateAt = Date.now();
      // preserve the player's current selection across the server's 500ms clock syncs
      if (selected) {
        const p = state.board[selected.y] && state.board[selected.y][selected.x];
        if (p && p.c === state.youColor && state.turn === state.youColor && state.status === 'playing') legalCache = Rules.legalMoves(state.board, selected.x, selected.y);
        else { selected = null; legalCache = []; }
      }
      showRoom();
    }
    else if (msg.type === 'chat') addChat(msg);
    else if (msg.type === 'error') toast('⚠️ ' + msg.message);
    else if (msg.type === 'notice') toast(msg.message);
  };
}
function showLobby(rooms) {
  $('lobbyView').classList.remove('hidden'); $('roomView').classList.add('hidden');
  const el = $('roomList');
  if (!rooms.length) { el.innerHTML = '<p class="muted">Chưa có phòng nào. Hãy tạo phòng đầu tiên!</p>'; return; }
  el.innerHTML = '';
  for (const r of rooms) {
    const row = document.createElement('div'); row.className = 'roomrow';
    const full = r.players[0] && r.players[1];
    row.innerHTML = `<div class="info"><b>${esc(r.name)}</b> ${r.hasPassword ? '🔒' : ''}<br><span class="muted">Mã ${r.id} · Chủ: ${esc(r.host || '?')} · Đỏ: ${esc(r.players[0] || '—')} vs Đen: ${esc(r.players[1] || '—')} · ${r.minutes} phút${r.increment ? ' + ' + r.increment + 's/nước' : ''} · ${r.status === 'playing' ? 'Đang đánh' : r.status === 'finished' ? 'Vừa kết thúc' : 'Đang chờ'} · 👁 ${r.spectators} người xem</span></div>`;
    const btns = document.createElement('div');
    const join = document.createElement('button'); join.className = 'primary'; join.textContent = full ? 'Vào xem' : 'Vào bàn';
    join.onclick = () => joinRoom(r, full);
    btns.appendChild(join);
    if (!full && r.allowSpectators) { const spec = document.createElement('button'); spec.textContent = 'Chỉ xem'; spec.onclick = () => joinRoom(r, true); btns.appendChild(spec); }
    row.appendChild(btns); el.appendChild(row);
  }
}
function joinRoom(r, asSpectator) {
  let password = '';
  if (r.hasPassword) { password = prompt('Phòng có mật khẩu. Nhập mật khẩu:'); if (password === null) return; }
  send({ type: 'join_room', roomId: r.id, password, asSpectator: !!asSpectator });
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

$('btnCreate').onclick = () => {
  if (!$('myName').value.trim()) { toast('Anh/chị nhập tên trước nhé'); $('myName').focus(); return; }
  send({ type: 'create_room', roomName: $('roomName').value.trim() || 'Phòng cờ', password: $('roomPass').value,
    hostColor: $('hostColor').value, minutes: +$('minutes').value, increment: +$('increment').value,
    maxMoveSec: +$('maxMoveSec').value, allowUndo: $('allowUndo').checked, allowSpectators: $('allowSpectators').checked });
};
$('btnRefresh').onclick = () => connect();
$('btnLeave').onclick = () => { if (confirm('Rời phòng?')) send({ type: 'leave_room' }); };
$('btnSit').onclick = () => send({ type: 'sit', color: 'r' });
$('btnReady').onclick = () => { const c = state.youColor; send({ type: 'ready', ready: !(state.ready && state.ready[c]) }); };
$('btnStart').onclick = () => send({ type: 'start' });
$('btnUndo').onclick = () => send({ type: 'undo_request' });
$('btnDraw').onclick = () => send({ type: 'draw_offer' });
$('btnResign').onclick = () => { if (confirm('Đầu hàng ván này?')) send({ type: 'resign' }); };
$('btnRematch').onclick = () => send({ type: 'rematch_offer' });
$('btnChat').onclick = sendChat;
$('chatInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });
function sendChat() { const t = $('chatInput').value.trim(); if (t) { send({ type: 'chat', text: t }); $('chatInput').value = ''; } }
function addChat(m) { const d = document.createElement('div'); d.innerHTML = `<b>${esc(m.name)}:</b> ${esc(m.text)}`; $('chatBox').appendChild(d); $('chatBox').scrollTop = 1e9; }

// ---- board drawing ----
function drawBoardSvg() {
  const M = 25, C = 50; let s = '';
  for (let y = 0; y < 10; y++) s += `<line x1="${M}" y1="${M + y * C}" x2="${M + 8 * C}" y2="${M + y * C}" stroke="#7a4a21" stroke-width="${y === 0 || y === 9 ? 3 : 1.5}"/>`;
  for (let x = 0; x < 9; x++) {
    const X = M + x * C;
    if (x === 0 || x === 8) s += `<line x1="${X}" y1="${M}" x2="${X}" y2="${M + 9 * C}" stroke="#7a4a21" stroke-width="3"/>`;
    else { s += `<line x1="${X}" y1="${M}" x2="${X}" y2="${M + 4 * C}" stroke="#7a4a21" stroke-width="1.5"/><line x1="${X}" y1="${M + 5 * C}" x2="${X}" y2="${M + 9 * C}" stroke="#7a4a21" stroke-width="1.5"/>`; }
  }
  for (const [x1, y1, x2, y2] of [[3,0,5,2],[5,0,3,2],[3,7,5,9],[5,7,3,9]]) s += `<line x1="${M + x1 * C}" y1="${M + y1 * C}" x2="${M + x2 * C}" y2="${M + y2 * C}" stroke="#7a4a21" stroke-width="1.5"/>`;
  s += `<text x="115" y="${M + 4.5 * C + 10}" font-size="30" fill="#7a4a21" text-anchor="middle" font-weight="700">楚 河</text>`;
  s += `<text x="335" y="${M + 4.5 * C + 10}" font-size="30" fill="#7a4a21" text-anchor="middle" font-weight="700">漢 界</text>`;
  $('boardSvg').innerHTML = s;
}
drawBoardSvg();

const flip = () => state && state.youColor === 'b';
const DX = x => flip() ? 8 - x : x, DY = y => flip() ? 9 - y : y;
const posL = x => (5.555 + DX(x) * 11.111) + '%', posT = y => (5 + DY(y) * 10) + '%';
function fmt(ms) { ms = Math.max(0, Math.round(ms / 1000)); return Math.floor(ms / 60) + ':' + String(ms % 60).padStart(2, '0'); }

function showRoom() {
  $('lobbyView').classList.add('hidden'); $('roomView').classList.remove('hidden');
  const r = state;
  $('roomTitle').textContent = '♟️ ' + r.name + ' (mã ' + r.id + ')';
  $('roomMeta').textContent = `· ${r.settings.minutes} phút/bên${r.settings.increment ? ' + ' + r.settings.increment + 's mỗi nước' : ''}${r.settings.maxMoveSec ? ' · tối đa ' + r.settings.maxMoveSec + 's/nước' : ''}${r.settings.allowUndo ? '' : ' · không cho đi lại'}`;
  // player bars: bottom = your side / red for spectators
  const bottomColor = r.youColor || 'r', topColor = bottomColor === 'r' ? 'b' : 'r';
  renderBar($('barBottom'), bottomColor); renderBar($('barTop'), topColor);
  // banner
  const bn = $('banner');
  if (r.paused) { bn.classList.remove('hidden'); bn.textContent = `⏸ ${r.paused.who || 'Đối thủ'} mất kết nối — đồng hồ tạm dừng, chờ tối đa 60 giây...`; }
  else if (r.status === 'finished') { bn.classList.remove('hidden'); bn.textContent = r.winner ? `🏁 Hết ván: ${r.winner === 'r' ? 'Đỏ' : 'Đen'} thắng — ${esc(r.endReason || '')}` : `🏁 Hết ván: Hòa — ${esc(r.endReason || '')}`; }
  else if (r.status === 'playing') { bn.classList.remove('hidden'); bn.textContent = (r.turn === 'r' ? '🔴 Lượt Đỏ' : '⚫ Lượt Đen') + (r.inCheck ? ' — CHIẾU!' : '') + (r.youColor ? (r.turn === r.youColor ? ' (lượt của bạn)' : ' (chờ đối thủ)') : ' (đang xem)'); }
  else { bn.classList.remove('hidden'); bn.textContent = '⏳ Đang chờ: cần đủ 2 người chơi, đối thủ bấm "Sẵn sàng" rồi chủ phòng bấm "Bắt đầu ván".'; }
  // pending
  const pb = $('pendingBar');
  if (r.pending) {
    pb.classList.remove('hidden');
    const label = { undo: 'xin đi lại', draw: 'xin hòa', rematch: 'mời ván mới (đổi quân)' }[r.pending.kind];
    if (r.pending.yours) pb.innerHTML = `Bạn đã ${label} — đang chờ đối thủ trả lời...`;
    else if (!r.youSpectator) { pb.innerHTML = `${esc(r.pending.from || 'Đối thủ')} ${label}. `; const a = document.createElement('button'); a.className = 'primary'; a.textContent = 'Đồng ý'; a.onclick = () => send({ type: 'pending_reply', accept: true }); const d = document.createElement('button'); d.textContent = 'Từ chối'; d.onclick = () => send({ type: 'pending_reply', accept: false }); pb.appendChild(a); pb.appendChild(d); }
    else pb.textContent = `${r.pending.from || 'Một người chơi'} đang ${label}...`;
  } else pb.classList.add('hidden');
  // pieces
  const pc = $('pieces'); pc.innerHTML = '';
  for (let y = 0; y < 10; y++) for (let x = 0; x < 9; x++) {
    const p = r.board[y][x]; if (!p) continue;
    const d = document.createElement('div'); d.className = 'piece ' + p.c;
    d.style.left = posL(x); d.style.top = posT(y); d.textContent = CH[p.c][p.t];
    if (selected && selected.x === x && selected.y === y) d.classList.add('sel');
    if (r.lastMove && ((r.lastMove.tx === x && r.lastMove.ty === y) || (r.lastMove.fx === x && r.lastMove.fy === y))) d.classList.add('last');
    if (p.t === 'K' && r.inCheck && p.c === r.turn && r.status === 'playing') d.classList.add('kingcheck');
    d.onclick = ev => { ev.stopPropagation(); onTap(x, y); };
    pc.appendChild(d);
  }
  const dt = $('dots'); dt.innerHTML = '';
  for (const m of legalCache) {
    const d = document.createElement('div'); d.className = 'dotmark' + (r.board[m.ty][m.tx] ? ' cap' : '');
    d.style.left = posL(m.tx); d.style.top = posT(m.ty);
    d.onclick = ev => { ev.stopPropagation(); onTap(m.tx, m.ty); };
    dt.appendChild(d);
  }
  $('boardWrap').onclick = () => { selected = null; legalCache = []; showRoom(); };
  // controls
  const playing = r.status === 'playing', isP = !r.youSpectator;
  $('btnReady').classList.toggle('hidden', !(isP && r.status === 'waiting'));
  $('btnReady').textContent = r.ready && r.youColor && r.ready[r.youColor] ? 'Đã sẵn sàng ✓ (bấm để hủy)' : 'Sẵn sàng';
  $('btnStart').classList.toggle('hidden', !(r.host && r.status === 'waiting'));
  $('btnUndo').disabled = !(playing && isP && r.settings.allowUndo);
  $('btnDraw').disabled = !(playing && isP);
  $('btnResign').disabled = !(playing && isP);
  $('btnRematch').classList.toggle('hidden', !(r.status === 'finished' && isP));
  $('btnSit').classList.toggle('hidden', !(r.youSpectator && (!r.seats.r || !r.seats.b)));
  $('spectators').textContent = 'Khán giả: ' + (r.spectators.length ? r.spectators.join(', ') : 'không có') + (r.youSpectator ? ' · Bạn đang xem' : '');
  // moves
  const ml = $('moveList'); ml.innerHTML = '';
  r.history.forEach((m, i) => {
    const piece = '?';
    const li = document.createElement('li'); li.textContent = `${i % 2 === 0 ? 'Đỏ' : 'Đen'}: ${coord(m.fx, m.fy)} → ${coord(m.tx, m.ty)}`;
    ml.appendChild(li);
  });
  ml.scrollTop = 1e9;
  updateClocks();
}
function coord(x, y) { return (x + 1) + ',' + (10 - y); }
function renderBar(el, color) {
  const r = state; const name = r.seats[color] || '(trống)';
  el.innerHTML = `<span>${color === 'r' ? '🔴' : '⚫'} <b>${esc(name)}</b>${r.youColor === color ? ' (bạn)' : ''} ${r.status === 'waiting' && r.seats[color] ? (r.ready[color] ? '· ✓ sẵn sàng' : '· chưa sẵn sàng') : ''} ${r.turn === color && r.status === 'playing' ? '<span class="turntag">● đang đi</span>' : ''}</span><span class="clock" id="clock_${color}"></span>`;
}
function clocksNow() {
  if (!state) return null;
  const c = { ...state.clocks };
  if (state.status === 'playing' && !state.paused) c[state.turn] -= (Date.now() - stateAt);
  return c;
}
function updateClocks() {
  const c = clocksNow(); if (!c) return;
  for (const col of ['r', 'b']) { const el = $('clock_' + col); if (el) { el.textContent = fmt(c[col]); el.classList.toggle('low', c[col] < 30000); } }
}
setInterval(updateClocks, 250);

function onTap(x, y) {
  const r = state; if (!r || r.status !== 'playing' || r.youSpectator || r.turn !== r.youColor || r.paused) return;
  if (selected) {
    const m = legalCache.find(m => m.tx === x && m.ty === y);
    if (m) { send({ type: 'move', fx: m.fx, fy: m.fy, tx: m.tx, ty: m.ty }); selected = null; legalCache = []; return; }
  }
  const p = r.board[y][x];
  if (p && p.c === r.youColor) { selected = { x, y }; legalCache = Rules.legalMoves(r.board, x, y); }
  else { selected = null; legalCache = []; }
  showRoom();
}
connect();

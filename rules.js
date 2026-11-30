'use strict';
// Xiangqi rules — pure module, shared by server (authority) and tests.
// Board: 10 rows (y 0..9) x 9 cols (x 0..8). y=0 is Black back rank (top), y=9 Red back rank (bottom).
// Piece: { t:'K|A|E|H|R|C|P', c:'r'|'b' } or null.
function initialBoard() {
  const b = Array.from({ length: 10 }, () => Array(9).fill(null));
  const back = ['R', 'H', 'E', 'A', 'K', 'A', 'E', 'H', 'R'];
  for (let x = 0; x < 9; x++) {
    b[0][x] = { t: back[x], c: 'b' };
    b[9][x] = { t: back[x], c: 'r' };
  }
  b[2][1] = { t: 'C', c: 'b' }; b[2][7] = { t: 'C', c: 'b' };
  b[7][1] = { t: 'C', c: 'r' }; b[7][7] = { t: 'C', c: 'r' };
  for (const x of [0, 2, 4, 6, 8]) {
    b[3][x] = { t: 'P', c: 'b' };
    b[6][x] = { t: 'P', c: 'r' };
  }
  return b;
}
const inBoard = (x, y) => x >= 0 && x < 9 && y >= 0 && y < 10;
const inPalace = (c, x, y) => x >= 3 && x <= 5 && (c === 'r' ? y >= 7 && y <= 9 : y >= 0 && y <= 2);
const ownHalf = (c, y) => (c === 'r' ? y >= 5 : y <= 4);

function pseudoMoves(b, x, y) {
  const p = b[y][x]; if (!p) return [];
  const out = [];
  const add = (nx, ny) => {
    if (!inBoard(nx, ny)) return;
    const q = b[ny][nx];
    if (!q || q.c !== p.c) out.push({ fx: x, fy: y, tx: nx, ty: ny });
  };
  if (p.t === 'K') {
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) if (inPalace(p.c, x+dx, y+dy)) add(x+dx, y+dy);
    // flying general
    const dir = p.c === 'r' ? -1 : 1;
    for (let ny = y + dir; inBoard(x, ny); ny += dir) {
      const q = b[ny][x];
      if (q) { if (q.t === 'K' && q.c !== p.c) out.push({ fx: x, fy: y, tx: x, ty: ny }); break; }
    }
  } else if (p.t === 'A') {
    for (const [dx, dy] of [[1,1],[1,-1],[-1,1],[-1,-1]]) if (inPalace(p.c, x+dx, y+dy)) add(x+dx, y+dy);
  } else if (p.t === 'E') {
    for (const [dx, dy] of [[2,2],[2,-2],[-2,2],[-2,-2]]) {
      const nx = x+dx, ny = y+dy;
      if (!inBoard(nx, ny) || !ownHalf(p.c, ny)) continue;
      if (b[y+dy/2][x+dx/2]) continue; // blocked eye
      add(nx, ny);
    }
  } else if (p.t === 'H') {
    const legs = [
      [1, -2, 0, -1], [-1, -2, 0, -1], [1, 2, 0, 1], [-1, 2, 0, 1],
      [2, -1, 1, 0], [2, 1, 1, 0], [-2, -1, -1, 0], [-2, 1, -1, 0],
    ];
    for (const [dx, dy, lx, ly] of legs) {
      if (b[y+ly] && b[y+ly][x+lx]) continue; // hobbled leg
      add(x+dx, y+dy);
    }
  } else if (p.t === 'R' || p.t === 'C') {
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      let screens = 0;
      for (let nx = x+dx, ny = y+dy; inBoard(nx, ny); nx += dx, ny += dy) {
        const q = b[ny][nx];
        if (p.t === 'R') {
          if (!q) out.push({ fx: x, fy: y, tx: nx, ty: ny });
          else { if (q.c !== p.c) out.push({ fx: x, fy: y, tx: nx, ty: ny }); break; }
        } else {
          if (screens === 0) {
            if (!q) out.push({ fx: x, fy: y, tx: nx, ty: ny });
            else screens = 1;
          } else {
            if (q) { if (q.c !== p.c) out.push({ fx: x, fy: y, tx: nx, ty: ny }); break; }
          }
        }
      }
    }
  } else if (p.t === 'P') {
    const fwd = p.c === 'r' ? -1 : 1;
    add(x, y + fwd);
    const crossed = p.c === 'r' ? y <= 4 : y >= 5;
    if (crossed) { add(x - 1, y); add(x + 1, y); }
  }
  return out;
}
function findKing(b, c) {
  for (let y = 0; y < 10; y++) for (let x = 0; x < 9; x++) {
    const p = b[y][x]; if (p && p.t === 'K' && p.c === c) return { x, y };
  }
  return null;
}
function isInCheck(b, c) {
  const k = findKing(b, c); if (!k) return true;
  const foe = c === 'r' ? 'b' : 'r';
  for (let y = 0; y < 10; y++) for (let x = 0; x < 9; x++) {
    const p = b[y][x]; if (!p || p.c !== foe) continue;
    if (pseudoMoves(b, x, y).some(m => m.tx === k.x && m.ty === k.y)) return true;
  }
  return false;
}
function applyMove(b, m) {
  const nb = b.map(r => r.slice());
  nb[m.ty][m.tx] = nb[m.fy][m.fx];
  nb[m.fy][m.fx] = null;
  return nb;
}
function legalMoves(b, x, y) {
  const p = b[y] && b[y][x]; if (!p) return [];
  return pseudoMoves(b, x, y).filter(m => !isInCheck(applyMove(b, m), p.c));
}
function allLegalMoves(b, c) {
  const out = [];
  for (let y = 0; y < 10; y++) for (let x = 0; x < 9; x++) {
    const p = b[y][x]; if (p && p.c === c) out.push(...legalMoves(b, x, y));
  }
  return out;
}
function boardKey(b, turn) {
  let s = turn;
  for (let y = 0; y < 10; y++) for (let x = 0; x < 9; x++) {
    const p = b[y][x]; s += p ? (p.c === 'r' ? p.t : p.t.toLowerCase()) : '.';
  }
  return s;
}
const NAMES = { K: 'Tướng', A: 'Sĩ', E: 'Tượng', H: 'Mã', R: 'Xe', C: 'Pháo', P: 'Tốt' };
const API = { initialBoard, pseudoMoves, legalMoves, allLegalMoves, applyMove, isInCheck, findKing, boardKey, NAMES };
if (typeof module !== 'undefined' && module.exports) module.exports = API;
if (typeof window !== 'undefined') window.Rules = API;

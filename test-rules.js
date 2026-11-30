'use strict';
const assert = require('assert');
const R = require('./rules');
let n = 0; const ok = (cond, msg) => { assert(cond, msg); n++; };

// initial position: red has 44 legal moves in Xiangqi opening
const b0 = R.initialBoard();
ok(R.allLegalMoves(b0, 'r').length === 44, 'red opening moves = 44, got ' + R.allLegalMoves(b0, 'r').length);
ok(R.allLegalMoves(b0, 'b').length === 44, 'black opening moves = 44');
ok(!R.isInCheck(b0, 'r') && !R.isInCheck(b0, 'b'), 'no check at start');

// horse leg block: red horse at (1,9), pawn? place blocker at (1,8) empty initially; cannon at (1,7) not adjacent. Moves of H(1,9): targets (0,7),(2,7) leg (1,8) empty; (3,8) leg (2,9) own elephant blocks? (2,9) is E red -> leg blocked so no (3,8)
const hm = R.legalMoves(b0, 1, 9).map(m => m.tx + ',' + m.ty).sort();
ok(JSON.stringify(hm) === JSON.stringify(['0,7', '2,7']), 'horse moves blocked leg: ' + hm);

// cannon needs screen to capture: red cannon (1,7) up file: black cannon at (1,2) with screen black pawn? file x=1: pieces y2 C(b). Between y7..y2 nothing -> cannot capture directly
const cm = R.legalMoves(b0, 1, 7);
ok(!cm.some(m => m.tx === 1 && m.ty === 2), 'cannon cannot capture without screen');
ok(cm.some(m => m.tx === 1 && m.ty === 5), 'cannon can slide');

// pawn before river: red pawn (0,6) only forward (0,5)
const pm = R.legalMoves(b0, 0, 6);
ok(pm.length === 1 && pm[0].ty === 5, 'pawn fwd only before river');
// pawn crossed: place red pawn at (0,4)
const b1 = R.initialBoard(); b1[4][0] = b1[6][0]; b1[6][0] = null;
const pm2 = R.legalMoves(b1, 0, 4).map(m => m.tx + ',' + m.ty).sort();
ok(JSON.stringify(pm2) === JSON.stringify(['0,3', '1,4']), 'pawn crossed moves sideways: ' + pm2);

// elephant cannot cross river + eye block
const b2 = R.initialBoard();
ok(R.legalMoves(b2, 2, 9).every(m => m.ty >= 5), 'elephant stays own half');

// flying generals: clear file between kings
const b3 = Array.from({ length: 10 }, () => Array(9).fill(null));
b3[0][4] = { t: 'K', c: 'b' }; b3[9][4] = { t: 'K', c: 'r' };
ok(R.isInCheck(b3, 'r'), 'flying general = check for red');
ok(R.legalMoves(b3, 4, 9).some(m => m.tx === 4 && m.ty === 0), 'general can fly-capture');
// a move that exposes generals is illegal: red rook between them moves away
const b4 = Array.from({ length: 10 }, () => Array(9).fill(null));
b4[0][4] = { t: 'K', c: 'b' }; b4[9][4] = { t: 'K', c: 'r' }; b4[5][4] = { t: 'R', c: 'r' };
ok(!R.isInCheck(b4, 'r'), 'rook screens generals');
ok(R.legalMoves(b4, 4, 5).every(m => m.tx === 4), 'rook pinned to file by flying general rule');

// cannot leave own king in check: move a shielding piece
const b5 = Array.from({ length: 10 }, () => Array(9).fill(null));
b5[0][0] = { t: 'K', c: 'b' }; b5[0][4] = { t: 'R', c: 'b' }; // black rook aiming? set red king file
b5[9][4] = { t: 'K', c: 'r' }; b5[8][4] = { t: 'P', c: 'r' };
const pin = R.legalMoves(b5, 4, 8);
ok(pin.length === 1 && pin[0].tx === 4 && pin[0].ty === 7, 'pawn pinned by rook: only forward along the file (still shielding) is legal, got ' + JSON.stringify(pin));

// advisor confined to palace
const b6 = R.initialBoard();
ok(R.legalMoves(b6, 3, 9).every(m => m.tx >= 3 && m.tx <= 5 && m.ty >= 7), 'advisor in palace');

// checkmate position: black king checked by rook on its file, escape squares covered by second rook
const b7 = Array.from({ length: 10 }, () => Array(9).fill(null));
b7[0][4] = { t: 'K', c: 'b' }; b7[9][3] = { t: 'K', c: 'r' };
b7[5][4] = { t: 'R', c: 'r' }; b7[0][0] = { t: 'R', c: 'r' };
ok(R.isInCheck(b7, 'b'), 'mate position: black in check');
ok(R.allLegalMoves(b7, 'b').length === 0, 'mate position: black has no legal moves = checkmate');

console.log('RULES TESTS PASS:', n, 'assertions');

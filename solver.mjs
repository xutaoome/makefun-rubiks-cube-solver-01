// solver.mjs — a Rubik's Cube solver built from scratch for the make.fun
// rubiks-cube-solver-01 bounty.
//
// The algorithm is Herbert Kociemba's two-phase algorithm: phase 1 drives a
// scrambled cube into the subgroup G1 = <U, D, R2, F2, L2, B2> (all corners
// and edges oriented, the four middle-slice edges in the slice), phase 2
// solves inside G1. Both phases are iterative-deepening searches (IDA*)
// guided by admissible pruning tables, and the search keeps the shortest
// solution found within a fixed node budget. The node budget — never the
// wall clock — bounds the work, so two executions write identical bytes.
//
// Everything here is my own code: the cubie model, the coordinates, the
// move and pruning tables (built at run time), and the search. The six face
// turns are the cube's geometry; they are checked against the kit's own cube
// model by /tmp/test-solver.mjs (not part of this repository).
//
// No third-party code, no network, no clock, no randomness, no secrets.

// ------------------------------------------------------------------ faces

const FACES = 'URFDLB';
const faceOf = (m) => (m / 3) | 0;
const powerOf = (m) => m % 3;
export const moveName = (m) => FACES[faceOf(m)] + ['', '2', "'"][powerOf(m)];

// The six clockwise face turns as cubie permutations. Convention: after the
// turn, the cubie now at position `to` is the one that was at position
// `cp[to]`, twisted by `co[to]` (corners, mod 3) or flipped by `eo[to]`
// (edges, mod 2). Corner order: URF UFL ULB UBR DFR DLF DBL DRB.
// Edge order: UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// A cube in cubie form: plain arrays, cp/co (8 corners), ep/eo (12 edges).
const solvedCube = () => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});
const cloneCube = (c) => ({ cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() });

// Applies one basic face turn (a quarter turn) to the cube, in place.
function quarterTurn(c, face) {
  const b = BASIC[face];
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    cp[to] = c.cp[b.cp[to]];
    co[to] = (c.co[b.cp[to]] + b.co[to]) % 3;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    ep[to] = c.ep[b.ep[to]];
    eo[to] = (c.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}

// Applies move number m (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter).
function applyMove(c, m) {
  const n = powerOf(m) + 1;
  for (let k = 0; k < n; k++) quarterTurn(c, faceOf(m));
  return c;
}

// ------------------------------------------------------------------ facelets

// The facelet string is Kociemba's: 54 letters, faces U R F D L B, nine
// facelets each, row by row as the face is seen from outside with U up for
// the side faces. Facelet indices (0-based) of each cubie position:
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cube a 54-letter facelet string names, or null when it names no cube.
export function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// The facelet string of a cube (the inverse of fromFacelets).
export function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

const isSolved = (c) => {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
};

// ------------------------------------------------------------------ coordinates

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// C(n, k), the binomial coefficient, 0 when n < k or k < 0.
const Cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s *= n - i; s /= i + 1; }
  return s;
};

// Lehmer code (factorial number system) of a permutation of 0..n-1.
function permToIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[p.length - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    out[i] = avail.splice(q, 1)[0];
  }
  return out;
}

// Corner orientation: base-3 number of co[0..6] (co[7] follows from the sum).
const twistOf = (c) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
};
function setTwist(c, v) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    sum += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
}

// Edge orientation: base-2 number of eo[0..10] (eo[11] follows from the sum).
const flipOf = (c) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
};
function setFlip(c, v) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    sum += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (sum % 2)) % 2;
}

// The slice coordinate: which 4 of the 12 edge positions hold the middle
// slice edges (FR, FL, BL, BR, indices 8..11). Combination index, 0..494,
// counted so the solved cube is 0: the solved set {8, 9, 10, 11} has the
// largest combination rank (494), so the coordinate is 494 minus the rank.
const sliceOf = (c) => {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return 494 - (Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4));
};
function setSlice(c, idx) {
  // Unrank: the four positions, largest first, of rank 494 - idx.
  const pos = [];
  let rest = 494 - idx;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (Cnk(p + 1, k) <= rest) p++;
    pos.push(p);
    rest -= Cnk(p, k);
  }
  pos.reverse();
  const sliceAt = new Set(pos);
  const ud = [0, 1, 2, 3, 4, 5, 6, 7];
  const sl = [8, 9, 10, 11];
  let u = 0;
  let s = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = sliceAt.has(i) ? sl[s++] : ud[u++];
  for (let i = 0; i < 12; i++) c.eo[i] = 0;
}

// Corner permutation: Lehmer code of cp, 0..40319.
const cornerPermOf = (c) => permToIndex(c.cp);
// The permutation of the eight U/D edges (indices 0..7) over the eight U/D
// positions, 0..40319. Only meaningful inside G1, where the slice edges
// stay in the slice.
const edgePerm8Of = (c) => permToIndex(c.ep.slice(0, 8));
// The permutation of the four slice edges over the four slice positions,
// 0..23. Only meaningful inside G1.
const slicePermOf = (c) => permToIndex(c.ep.slice(8, 12).map((e) => e - 8));

// ------------------------------------------------------------------ move tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CORNER_PERM = 40320;
const N_EDGE_PERM8 = 40320;
const N_SLICE_PERM = 24;

// Phase 2's moves: U, U2, U', D, D2, D', R2, F2, L2, B2 (move numbers).
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IS_MOVES2[m] = 1;

// The moves allowed after a move of face `last`: no face twice running, and
// opposite faces only in the order U D, R L, F B (so U then D is allowed,
// D then U is not — the same pair is never tried both ways). `last` is 6 at
// the start, meaning no previous move.
function nextMoves(moves) {
  const out = [];
  for (let last = 0; last <= 6; last++) {
    const list = [];
    for (const m of moves) {
      const f = faceOf(m);
      if (last === 6 || (f !== last && f !== last - 3)) list.push(m);
    }
    out.push(list);
  }
  return out;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const NEXT1 = nextMoves(ALL_MOVES);
const NEXT2 = nextMoves(MOVES2);

const T = {};

function buildMoveTables() {
  const c = solvedCube();
  // Twist: corner orientation under each of the 18 moves.
  T.twist = new Uint16Array(N_TWIST * 18);
  for (let i = 0; i < N_TWIST; i++) {
    setTwist(c, i);
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      T.twist[i * 18 + m] = twistOf(d);
    }
  }
  // Flip: edge orientation under each of the 18 moves.
  T.flip = new Uint16Array(N_FLIP * 18);
  for (let i = 0; i < N_FLIP; i++) {
    setFlip(c, i);
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      T.flip[i * 18 + m] = flipOf(d);
    }
  }
  // Slice: slice-edge positions under each of the 18 moves.
  T.slice = new Uint16Array(N_SLICE * 18);
  for (let i = 0; i < N_SLICE; i++) {
    setSlice(c, i);
    for (let m = 0; m < 18; m++) {
      const d = cloneCube(c);
      applyMove(d, m);
      T.slice[i * 18 + m] = sliceOf(d);
    }
  }
  // Corner permutation under the 10 phase-2 moves (18 columns, the other 8
  // never read: a corner permutation is closed under every move, but the
  // search only ever applies phase-2 moves to it).
  T.cornerPerm = new Uint16Array(N_CORNER_PERM * 18);
  const perm = new Array(8);
  for (let i = 0; i < N_CORNER_PERM; i++) {
    indexToPerm(i, 8, perm);
    c.cp = perm.slice();
    c.co = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const m of MOVES2) {
      const d = cloneCube(c);
      applyMove(d, m);
      T.cornerPerm[i * 18 + m] = cornerPermOf(d);
    }
  }
  // Edge permutation of the eight U/D edges under the 10 phase-2 moves.
  T.edgePerm8 = new Uint16Array(N_EDGE_PERM8 * 18);
  for (let i = 0; i < N_EDGE_PERM8; i++) {
    indexToPerm(i, 8, perm);
    c.ep = perm.slice().concat([8, 9, 10, 11]);
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const m of MOVES2) {
      const d = cloneCube(c);
      applyMove(d, m);
      T.edgePerm8[i * 18 + m] = edgePerm8Of(d);
    }
  }
  // Slice-edge permutation under the 10 phase-2 moves.
  T.slicePerm = new Uint16Array(N_SLICE_PERM * 18);
  for (let i = 0; i < N_SLICE_PERM; i++) {
    indexToPerm(i, 4, perm);
    c.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(perm.map((e) => e + 8));
    c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const m of MOVES2) {
      const d = cloneCube(c);
      applyMove(d, m);
      T.slicePerm[i * 18 + m] = slicePermOf(d);
    }
  }
}

// ------------------------------------------------------------------ pruning tables

// Breadth-first search over a product coordinate: fills `table` (Int8Array,
// -1 unknown) with the distance of every state from the solved state.
// `size` is the number of states, `moves` the move numbers, and `step`
// maps (state, move) to the next state. A queue, level by level.
function buildPruningTable(size, moves, step) {
  const table = new Int8Array(size).fill(-1);
  table[0] = 0;
  const queue = new Uint32Array(size);
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  let done = 1;
  let depth = 0;
  while (done < size) {
    depth++;
    const levelEnd = tail;
    while (head < levelEnd) {
      const s = queue[head++];
      for (let k = 0; k < moves.length; k++) {
        const ns = step(s, moves[k]);
        if (table[ns] === -1) {
          table[ns] = depth;
          queue[tail++] = ns;
          done++;
        }
      }
    }
  }
  return table;
}

function buildPruningTables() {
  // Phase 1: (twist, slice) and (flip, slice), each about a million states,
  // and (flip, twist), about four and a half million: the distance of every
  // pair from solved. Phase 1's heuristic is the largest of the three.
  T.sliceTwist = buildPruningTable(N_TWIST * N_SLICE, ALL_MOVES, (s, m) => {
    const tw = (s / N_SLICE) | 0;
    const sl = s % N_SLICE;
    return T.twist[tw * 18 + m] * N_SLICE + T.slice[sl * 18 + m];
  });
  T.sliceFlip = buildPruningTable(N_FLIP * N_SLICE, ALL_MOVES, (s, m) => {
    const fl = (s / N_SLICE) | 0;
    const sl = s % N_SLICE;
    return T.flip[fl * 18 + m] * N_SLICE + T.slice[sl * 18 + m];
  });
  T.flipTwist = buildPruningTable(N_FLIP * N_TWIST, ALL_MOVES, (s, m) => {
    const fl = (s / N_TWIST) | 0;
    const tw = s % N_TWIST;
    return T.flip[fl * 18 + m] * N_TWIST + T.twist[tw * 18 + m];
  });
  // Phase 2: (corner perm, slice perm) and (edge perm, slice perm).
  T.cornerSlice = buildPruningTable(N_CORNER_PERM * N_SLICE_PERM, MOVES2, (s, m) => {
    const cp = (s / N_SLICE_PERM) | 0;
    const sp = s % N_SLICE_PERM;
    return T.cornerPerm[cp * 18 + m] * N_SLICE_PERM + T.slicePerm[sp * 18 + m];
  });
  T.edgeSlice = buildPruningTable(N_EDGE_PERM8 * N_SLICE_PERM, MOVES2, (s, m) => {
    const ep = (s / N_SLICE_PERM) | 0;
    const sp = s % N_SLICE_PERM;
    return T.edgePerm8[ep * 18 + m] * N_SLICE_PERM + T.slicePerm[sp * 18 + m];
  });
}

// ------------------------------------------------------------------ tables, once

let tablesReady = false;
export function initTables() {
  if (tablesReady) return;
  buildMoveTables();
  buildPruningTables();
  tablesReady = true;
}

// ------------------------------------------------------------------ the search

const dist1 = (flip, twist, slice) =>
  Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice],
    T.flipTwist[flip * N_TWIST + twist]);
const dist2 = (cp, ep, sp) =>
  Math.max(T.cornerSlice[cp * N_SLICE_PERM + sp], T.edgeSlice[ep * N_SLICE_PERM + sp]);

/**
 * The shortest solution of the cube named by `facelets` found within
 * `nodeBudget` search nodes. {moves: move numbers or null, nodes: spent}.
 * Deterministic: the budget counts nodes, never the clock. The default
 * budget is the tuned one (see main.ts): it scores the same as larger
 * budgets on the practice set and fits the 60-second wall.
 */
export function solveCube(facelets, nodeBudget = 55000000, stats = null) {
  const start = fromFacelets(facelets);
  if (start === null) return { moves: null, nodes: 0 };
  initTables();
  const twist0 = twistOf(start);
  const flip0 = flipOf(start);
  const slice0 = sliceOf(start);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = 23; // only solutions of at most 22 moves count
  let nodes = 0;
  let stop = false;
  let n1 = 0;
  let n2 = 0;
  let g1 = 0;
  let bestD1 = -1;
  let bestD2 = -1;

  function phase2(depth, togo, cp, ep, sp, last) {
    n2++;
    if (++nodes > nodeBudget) {
      stop = true;
      return false;
    }
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
    if (dist2(cp, ep, sp) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        T.cornerPerm[cp * 18 + m], T.edgePerm8[ep * 18 + m], T.slicePerm[sp * 18 + m], faceOf(m))) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    // Replay the phase-1 path on the cube to read the phase-2 coordinates.
    const c = cloneCube(start);
    for (let i = 0; i < d1; i++) applyMove(c, path[i]);
    const cp = cornerPermOf(c);
    const ep = edgePerm8Of(c);
    const sp = slicePermOf(c);
    const last = d1 === 0 ? 6 : faceOf(path[d1 - 1]);
    const d2min = dist2(cp, ep, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cp, ep, sp, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        bestD1 = d1;
        bestD2 = d2;
        if (bestLen <= 14) stop = true; // cannot score better than perfect
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, twist, flip, slice, last) {
    n1++;
    if (++nodes > nodeBudget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In G1: all three phase-1 coordinates solved. Skip when the last
      // phase-1 move is itself a phase-2 move: the same solution is found
      // from the shorter phase-1 prefix, with that move in phase 2.
      if (twist === 0 && flip === 0 && slice === 0 &&
        (depth === 0 || !IS_MOVES2[path[depth - 1]])) {
        g1++;
        startPhase2(depth);
      }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        T.twist[twist * 18 + m], T.flip[flip * 18 + m], T.slice[slice * 18 + m], faceOf(m));
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, twist0, flip0, slice0, 6);
  }
  if (stats) {
    stats.nodes1 = n1;
    stats.nodes2 = n2;
    stats.g1states = g1;
    stats.bestD1 = bestD1;
    stats.bestD2 = bestD2;
    stats.bestLen = bestLen;
  }
  return { moves: best, nodes };
}

// Test hooks (not used by the entry point).
export const _test = {
  solvedCube, cloneCube, applyMove, isSolved, twistOf, setTwist, flipOf, setFlip,
  sliceOf, setSlice, cornerPermOf, edgePerm8Of, slicePermOf, permToIndex,
  indexToPerm, tables: T, MOVES2, NEXT1, NEXT2,
};

// main.ts — Rubik's Cube solver for rubiks-cube-solver-01-run-20261129.
//
// Kociemba two-phase search, written from scratch: cubie model, Kociemba
// coordinates (twist, flip, slice, corner/edge permutations, parity), move
// tables and pruning tables built at runtime, then a depth-first search that
// (1) finds a first solution of at most 22 moves, and (2) keeps searching
// under a node budget for shorter ones, tightening the total-length bound
// every time a shorter solution turns up. Deterministic: the search counts
// nodes, never the clock, so two runs write identical bytes.
//
// Usage: node main.ts  (reads /input/<id>/cube.txt, writes
// /output/<id>/solution.txt; MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR
// override the directories for local runs). node main.ts --selftest runs
// internal consistency checks and exits.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- tuning
const VERBOSE = false; // log per-cube lengths and node counts to stderr
const MAX_LEN = 22; // never answer longer than this
const NODES_FIRST = 3000000; // node cap for the first (fallback) solution
const NODES_IMPROVE = 30000000; // node cap for the improvement pass, per cube
const NODES_IMPROVE_AXIS = 30000000; // improvement nodes per axis (3 axes)
const NODES_EXTRA = 0; // node cap for a second improvement pass, per cube

// ---------------------------------------------------------------- move data
// Faces 0..5 = U R F D L B. A move id is face*3 + power (0 = quarter turn
// clockwise as seen looking at the face, 1 = half turn, 2 = counter-quarter).
// Corner ids: 0 URF 1 UFL 2 ULB 3 UBR 4 DFR 5 DLF 6 DBL 7 DRB.
// Edge ids:   0 UR 1 UF 2 UL 3 UB 4 DR 5 DF 6 DL 7 DB 8 FR 9 FL 10 BL 11 BR.
const FACE = 'URFDLB';
const MOVE_NAME = (m: number): string => FACE[(m / 3) | 0] + ['', '2', "'"][m % 3];

// One clockwise quarter turn of each face, as cubie permutations (new cubie
// at slot i comes from slot cp[i]) and orientation deltas.
const BASIC_CP = [
  3, 0, 1, 2, 4, 5, 6, 7, // U
  4, 1, 2, 0, 7, 5, 6, 3, // R
  1, 5, 2, 3, 0, 4, 6, 7, // F
  0, 1, 2, 3, 5, 6, 7, 4, // D
  0, 2, 6, 3, 4, 1, 5, 7, // L
  0, 1, 3, 7, 4, 5, 2, 6, // B
];
const BASIC_CO = [
  0, 0, 0, 0, 0, 0, 0, 0, // U
  2, 0, 0, 1, 1, 0, 0, 2, // R
  1, 2, 0, 0, 2, 1, 0, 0, // F
  0, 0, 0, 0, 0, 0, 0, 0, // D
  0, 1, 2, 0, 0, 2, 1, 0, // L
  0, 0, 1, 2, 0, 0, 2, 1, // B
];
const BASIC_EP = [
  3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, // U
  8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0, // R
  0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11, // F
  0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11, // D
  0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11, // L
  0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7, // B
];
const BASIC_EO = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // U
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // R
  0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, // F
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // D
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, // L
  0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1, // B
];

// ---------------------------------------------------------------- cube model
// A cube is four arrays: cp/co (8 corners), ep/eo (12 edges). -1 in cp/ep
// marks a slot whose cubie is not tracked (partial coordinates only).
class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  // Apply one clockwise quarter turn of face f.
  turnFace(f: number): Cube {
    const o = f * 8;
    const p = f * 12;
    const cp = new Array(8);
    const co = new Array(8);
    for (let i = 0; i < 8; i++) {
      const from = BASIC_CP[o + i];
      cp[i] = this.cp[from];
      co[i] = (this.co[from] + BASIC_CO[o + i]) % 3;
    }
    const ep = new Array(12);
    const eo = new Array(12);
    for (let i = 0; i < 12; i++) {
      const from = BASIC_EP[p + i];
      ep[i] = this.ep[from];
      eo[i] = (this.eo[from] + BASIC_EO[p + i]) % 2;
    }
    this.cp = cp;
    this.co = co;
    this.ep = ep;
    this.eo = eo;
    return this;
  }
  // Apply move id m (face*3 + power).
  turn(m: number): Cube {
    const f = (m / 3) | 0;
    for (let k = 0; k <= m % 3; k++) this.turnFace(f);
    return this;
  }
  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
}

// Group operations on cubie states, in the same composition as turnFace:
// (A*B) applies B after A, so (A*B).cp[i] = A.cp[B.cp[i]] and the
// orientation deltas add at the slot B moves the cubie to.
function cubeMultiply(a: Cube, b: Cube): Cube {
  const c = new Cube();
  for (let i = 0; i < 8; i++) {
    c.cp[i] = a.cp[b.cp[i]];
    c.co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    c.ep[i] = a.ep[b.ep[i]];
    c.eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return c;
}
function cubeInverse(a: Cube): Cube {
  const c = new Cube();
  for (let i = 0; i < 8; i++) c.cp[a.cp[i]] = i;
  for (let i = 0; i < 8; i++) c.co[i] = (3 - a.co[c.cp[i]]) % 3;
  for (let i = 0; i < 12; i++) c.ep[a.ep[i]] = i;
  for (let i = 0; i < 12; i++) c.eo[i] = a.eo[c.ep[i]];
  return c;
}

// Facelet geometry: the three facelets of each corner and the two of each
// edge, as indices into the 54-letter string (faces U R F D L B, nine
// facelets each, row by row). The solved string is U*9 R*9 F*9 D*9 L*9 B*9.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function faceletsOf(c: Cube): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACE[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// Parse a facelet string into cubies. When `strict` is false the centre
// check is skipped (used to read a whole-cube rotation, whose centres move).
function cubeFromFacelets(s: string, strict = true): Cube | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  if (strict) for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE[i]) return null;
  const c = new Cube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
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
  if (strict && faceletsOf(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- whole-cube rotations
// A rotation moves every facelet to a new position. The facelet at index i
// has 3D coordinates; a rotation maps them, and the rotated string takes
// its facelet from the old index at the pre-image. Three axes are tried:
// the cube as-is, R on top, F on top — the two-phase search works
// differently on each, and the shortest solution wins.
function faceletCoords(): Array<[number, number, number]> {
  const coords: Array<[number, number, number]> = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const i = f * 9 + r * 3 + c;
        let x = 0;
        let y = 0;
        let z = 0;
        if (f === 0) {
          x = c - 1;
          y = 1;
          z = r - 1;
        } else if (f === 1) {
          x = 1;
          y = 1 - r;
          z = 1 - c;
        } else if (f === 2) {
          x = c - 1;
          y = 1 - r;
          z = 1;
        } else if (f === 3) {
          x = c - 1;
          y = -1;
          z = 1 - r;
        } else if (f === 4) {
          x = -1;
          y = 1 - r;
          z = c - 1;
        } else {
          x = 1 - c;
          y = 1 - r;
          z = -1;
        }
        coords[i] = [x, y, z];
      }
    }
  }
  return coords;
}
const FACELET_COORDS = faceletCoords();
// A facelet is identified by its face and its coordinates (several facelets
// share one vertex, so coordinates alone do not identify one).
const FACELET_KEY = new Map<string, number>();
for (let i = 0; i < 54; i++) {
  const f = (i / 9) | 0;
  const [x, y, z] = FACELET_COORDS[i];
  FACELET_KEY.set(`${f},${x},${y},${z}`, i);
}

interface Rotation {
  fwd: (c: [number, number, number]) => [number, number, number];
  inv: (c: [number, number, number]) => [number, number, number];
}
const ROTATIONS: Rotation[] = [
  { fwd: ([x, y, z]): [number, number, number] => [x, y, z], inv: ([x, y, z]): [number, number, number] => [x, y, z] },
  { fwd: ([x, y, z]): [number, number, number] => [-y, x, z], inv: ([x, y, z]): [number, number, number] => [y, -x, z] }, // R on top
  { fwd: ([x, y, z]): [number, number, number] => [x, z, -y], inv: ([x, y, z]): [number, number, number] => [x, -z, y] }, // F on top
];
// For each rotation: the facelet permutation and the face map
// (rotated-frame face -> original-frame face). A facelet on face f at
// coordinates c moves to face rotFace[f] at coordinates fwd(c).
const ROTATION_DATA = ROTATIONS.map((rot) => {
  const centres: Array<[number, number, number]> = [
    [0, 1, 0],
    [1, 0, 0],
    [0, 0, 1],
    [0, -1, 0],
    [-1, 0, 0],
    [0, 0, -1],
  ];
  const rotFace = centres.map((cf) => {
    const nc = rot.fwd(cf);
    return centres.findIndex((cc) => cc[0] === nc[0] && cc[1] === nc[1] && cc[2] === nc[2]);
  });
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const f = (i / 9) | 0;
    const nc = rot.fwd(FACELET_COORDS[i]);
    perm[i] = FACELET_KEY.get(`${rotFace[f]},${nc[0]},${nc[1]},${nc[2]}`)!;
  }
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) faceMap[rotFace[f]] = f;
  return { perm, faceMap };
});

function rotateCube(c: Cube, axis: number): Cube {
  const s = faceletsOf(c);
  const { perm } = ROTATION_DATA[axis];
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  const rc = cubeFromFacelets(out.join(''), false);
  if (rc === null) throw new Error('rotation produced no cube');
  return rc;
}
function unrotateMoves(moves: number[], axis: number): number[] {
  const { faceMap } = ROTATION_DATA[axis];
  return moves.map((m) => faceMap[(m / 3) | 0] * 3 + (m % 3));
}

// The cubie state of a rotated solved cube, per axis: solving a rotated
// cube means driving it to this state, not to the identity. (A rotated
// solved cube is not the identity; the solver only targets the identity,
// so the axis solve below targets it through a conjugated cube instead.)
const ROT_STATE = [0, 1, 2].map((a) => rotateCube(new Cube(), a));

// ---------------------------------------------------------------- combinatorics
function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
}
const fact = (n: number): number => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};

// Rank of the placement of `items` (cubie ids) in the array `p` (length n,
// -1 for untracked slots): combination rank * k! + Lehmer rank. `fromEnd`
// counts the combination from the last slot, so that the solved slice
// combination ranks 0. get/set are exact inverses.
function permRankOf(p: number[], items: number[], n: number, fromEnd: boolean): number {
  const k = items.length;
  const inSet = new Uint8Array(64);
  for (const it of items) inSet[it] = 1;
  let comb = 0;
  let x = 0;
  const order: number[] = [];
  if (!fromEnd) {
    for (let j = 0; j < n; j++) {
      if (p[j] >= 0 && inSet[p[j]]) {
        comb += cnk(j, x + 1);
        order.push(p[j]);
        x++;
      }
    }
  } else {
    for (let j = n - 1; j >= 0; j--) {
      if (p[j] >= 0 && inSet[p[j]]) {
        comb += cnk(n - 1 - j, x + 1);
        order.push(p[j]);
        x++;
      }
    }
  }
  // The permutation rank is over the items in increasing slot order, so
  // the identity placement always ranks 0 (whatever the visit order).
  const lehmerOrder = fromEnd ? order.slice().reverse() : order;
  let perm = 0;
  const rest = items.slice().sort((a, b) => a - b);
  for (let i = 0; i < k; i++) {
    const idx = rest.indexOf(lehmerOrder[i]);
    perm = perm * (k - i) + idx;
    rest.splice(idx, 1);
  }
  return comb * fact(k) + perm;
}

function permUnrank(p: number[], items: number[], n: number, fromEnd: boolean, index: number): void {
  const k = items.length;
  const fk = fact(k);
  const perm = index % fk;
  let comb = (index / fk) | 0;
  // Unrank the combination in key order (key = slot, or distance from the
  // end when fromEnd); keys increase in the order get() visits the slots.
  const keys: number[] = [];
  let kk = k;
  for (let key = n - 1; key >= 0 && kk > 0; key--) {
    const c = cnk(key, kk);
    if (comb >= c) {
      keys.push(key);
      comb -= c;
      kk--;
    }
  }
  keys.reverse();
  const slots = keys.map((key) => (fromEnd ? n - 1 - key : key));
  // Assign the Lehmer-ordered items to slots in increasing slot order.
  const assignSlots = fromEnd ? slots.slice().reverse() : slots;
  const rest = items.slice().sort((a, b) => a - b);
  let rem = perm;
  for (let i = 0; i < k; i++) {
    const f = fact(k - 1 - i);
    const idx = (rem / f) | 0;
    rem -= idx * f;
    p[assignSlots[i]] = rest[idx];
    rest.splice(idx, 1);
  }
}

// A coordinate: how to read it from a cube and how to set a cube to it.
// set() fills untracked slots with -1 (and orientations with 0).
interface Coord {
  get(c: Cube): number;
  set(c: Cube, v: number): void;
}
function blankCube(): Cube {
  const c = new Cube();
  c.cp.fill(-1);
  c.co.fill(0);
  c.ep.fill(-1);
  c.eo.fill(0);
  return c;
}
function permCoord(
  name: 'cp' | 'ep',
  items: number[],
  n: number,
  fromEnd: boolean,
): Coord {
  return {
    get(c: Cube): number {
      return permRankOf(c[name], items, n, fromEnd);
    },
    set(c: Cube, v: number): void {
      const blank = blankCube();
      c.cp = blank.cp;
      c.co = blank.co;
      c.ep = blank.ep;
      c.eo = blank.eo;
      permUnrank(c[name], items, n, fromEnd, v);
    },
  };
}

const twistCoord: Coord = {
  get(c: Cube): number {
    let v = 0;
    for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i];
    return v;
  },
  set(c: Cube, v: number): void {
    const blank = blankCube();
    c.cp = blank.cp;
    c.co = blank.co;
    c.ep = blank.ep;
    c.eo = blank.eo;
    let parity = 0;
    for (let i = 6; i >= 0; i--) {
      const o = v % 3;
      v = (v / 3) | 0;
      c.co[i] = o;
      parity += o;
    }
    c.co[7] = (3 - (parity % 3)) % 3;
  },
};
const flipCoord: Coord = {
  get(c: Cube): number {
    let v = 0;
    for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i];
    return v;
  },
  set(c: Cube, v: number): void {
    const blank = blankCube();
    c.cp = blank.cp;
    c.co = blank.co;
    c.ep = blank.ep;
    c.eo = blank.eo;
    let parity = 0;
    for (let i = 10; i >= 0; i--) {
      const o = v % 2;
      v = (v / 2) | 0;
      c.eo[i] = o;
      parity += o;
    }
    c.eo[11] = (2 - (parity % 2)) % 2;
  },
};

const COORD = {
  twist: twistCoord, // 2187
  flip: flipCoord, // 2048
  frToBr: permCoord('ep', [8, 9, 10, 11], 12, true), // 11880; /24 = slice (495)
  urfToDlf: permCoord('cp', [0, 1, 2, 3, 4, 5], 8, false), // 20160
  urToDf: permCoord('ep', [0, 1, 2, 3, 4, 5], 12, false), // 20160 in phase 2
  urToUl: permCoord('ep', [0, 1, 2], 12, false), // 1320; <336 in phase 2
  ubToDf: permCoord('ep', [3, 4, 5], 12, false), // 1320; <336 in phase 2
};

function cornerParity(c: Cube): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}
const cornerParityOf = (cp: number[]): number => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRTOBR = 11880;
const N_SLICE = 495;
const N_URFTODLF = 20160;
const N_URTODF = 20160;
const N_URTOUL = 1320;
const N_UBTODF = 1320;

// Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
// Moves allowed after a move of face `last` (6 = none): no face twice
// running, opposite faces only in the order U D, R L, F B.
function nextMoves(last: number, moves: number[]): number[] {
  return moves.filter(
    (m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3),
  );
}
const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
const NEXT1 = Array.from({ length: 7 }, (_, last) => nextMoves(last, ALL_MOVES));
const NEXT2 = Array.from({ length: 7 }, (_, last) => nextMoves(last, MOVES2));

// Quarter turns flip the corner parity, half turns keep it.
const PARITY_MOVE = new Int8Array(2 * 18);
for (let p = 0; p < 2; p++)
  for (let m = 0; m < 18; m++) PARITY_MOVE[p * 18 + m] = p ^ (m % 3 === 1 ? 0 : 1);

function buildMoveTable(coord: Coord, size: number): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    coord.set(cube, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        cube.turnFace(f);
        table[i * 18 + f * 3 + p] = coord.get(cube);
      }
      cube.turnFace(f); // fourth turn restores the cube
    }
  }
  return table;
}

function buildPruning(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    for (const m of moves) {
      const j = next(i, m);
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

interface Tables {
  twist: Int32Array;
  flip: Int32Array;
  frToBr: Int32Array;
  urfToDlf: Int32Array;
  urToDf: Int32Array;
  urToUl: Int32Array;
  ubToDf: Int32Array;
  slice: Int32Array; // 495 x 18: slice combination after a move
  prunSliceTwist: Uint8Array; // [twist * 495 + slice]
  prunSliceFlip: Uint8Array; // [flip * 495 + slice]
  prunUrf: Uint8Array; // [(urfToDlf * 24 + slicePerm) * 2 + parity]
  prunUr: Uint8Array; // [(urToDf * 24 + slicePerm) * 2 + parity]
  merge: Int32Array; // [urToUl * 336 + ubToDf] -> urToDf, -1 when incompatible
}

function buildTables(): Tables {
  const t = (label: string, fn: () => unknown) => {
    const s = Date.now();
    const r = fn();
    if (VERBOSE) console.error(`table ${label}: ${Date.now() - s}ms`);
    return r;
  };
  const twist = t('twist', () => buildMoveTable(COORD.twist, N_TWIST)) as Int32Array;
  const flip = t('flip', () => buildMoveTable(COORD.flip, N_FLIP)) as Int32Array;
  const frToBr = t('frToBr', () => buildMoveTable(COORD.frToBr, N_FRTOBR)) as Int32Array;
  const urfToDlf = t('urfToDlf', () => buildMoveTable(COORD.urfToDlf, N_URFTODLF)) as Int32Array;
  const urToDf = t('urToDf', () => buildMoveTable(COORD.urToDf, N_URTODF)) as Int32Array;
  const urToUl = t('urToUl', () => buildMoveTable(COORD.urToUl, N_URTOUL)) as Int32Array;
  const ubToDf = t('ubToDf', () => buildMoveTable(COORD.ubToDf, N_UBTODF)) as Int32Array;
  // Slice combination alone: read the FRtoBR table at permutation 0.
  const slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++)
    for (let m = 0; m < 18; m++) slice[s * 18 + m] = (frToBr[s * 24 * 18 + m] / 24) | 0;
  const prunSliceTwist = t('prunSliceTwist', () => buildPruning(N_TWIST * N_SLICE, ALL_MOVES, (i, m) => {
    const s = i % N_SLICE;
    const tt = (i / N_SLICE) | 0;
    return twist[tt * 18 + m] * N_SLICE + slice[s * 18 + m];
  })) as Uint8Array;
  const prunSliceFlip = t('prunSliceFlip', () => buildPruning(N_FLIP * N_SLICE, ALL_MOVES, (i, m) => {
    const s = i % N_SLICE;
    const f = (i / N_SLICE) | 0;
    return flip[f * 18 + m] * N_SLICE + slice[s * 18 + m];
  })) as Uint8Array;
  // Phase-2 pruning: the slice dimension is the slice permutation (0..23);
  // for phase-2 moves the slice combination stays 0, so the FRtoBR table
  // entry at index < 24 already is the next permutation.
  const prunUrf = t('prunUrf', () => buildPruning(N_URFTODLF * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const sperm = ((i / 2) | 0) % 24;
    const c = (i / 2 / 24) | 0;
    return (urfToDlf[c * 18 + m] * 24 + frToBr[sperm * 18 + m]) * 2 + PARITY_MOVE[parity * 18 + m];
  })) as Uint8Array;
  const prunUr = t('prunUr', () => buildPruning(N_URTODF * 24 * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const sperm = ((i / 2) | 0) % 24;
    const c = (i / 2 / 24) | 0;
    return (urToDf[c * 18 + m] * 24 + frToBr[sperm * 18 + m]) * 2 + PARITY_MOVE[parity * 18 + m];
  })) as Uint8Array;
  // Merge the two 3-edge coordinates into the 6-edge one. In phase 2 both
  // live in the 8 non-slice slots, so their ranks stay under 336.
  const merge = t('merge', () => {
    const mergeT = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.urToUl.set(a, x);
      COORD.ubToDf.set(b, y);
      let bad = false;
      for (let i = 0; i < 12; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            bad = true;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      mergeT[x * 336 + y] = bad ? -1 : COORD.urToDf.get(b);
    }
  }
    return mergeT;
  }) as Int32Array;
  return { twist, flip, frToBr, urfToDlf, urToDf, urToUl, ubToDf, slice, prunSliceTwist, prunSliceFlip, prunUrf, prunUr, merge };
}

// ---------------------------------------------------------------- search
// Two-phase search by iterative deepening on the phase-1 depth: for each
// phase-1 length d1, walk every phase-1 sequence of that length (pruned by
// the distance to the subgroup), and at each sequence that lands in the
// subgroup finish inside it with the shortest phase-2 completion under the
// best length so far. The first pass stops at the first solution; later
// passes keep the node budget running for shorter ones. Deterministic: the
// search counts nodes, never the clock.
function createSolver(T: Tables) {
  let spent = 0;
  let budget = 0;
  let stop = false;
  let best: number[] | null = null;
  let bestLen = MAX_LEN + 1;
  let stopAtFirst = false;
  const path = new Int8Array(64);
  let init = { urftodlf: 0, urtoul: 0, ubtodf: 0, frtobr: 0, parity: 0 };
  const stats = { hNodes: 0, phase2calls: 0, mergeNeg: 0, dfs2calls: 0, dfs2ok: 0 };

  const IN_MOVES2 = new Uint8Array(18);
  for (const m of MOVES2) IN_MOVES2[m] = 1;

  const d1of = (flip: number, twist: number, slice: number): number =>
    Math.max(T.prunSliceFlip[flip * N_SLICE + slice], T.prunSliceTwist[twist * N_SLICE + slice]);
  const d2of = (urtodf: number, urftodlf: number, sperm: number, parity: number): number =>
    Math.max(
      T.prunUr[(urtodf * 24 + sperm) * 2 + parity],
      T.prunUrf[(urftodlf * 24 + sperm) * 2 + parity],
    );

  function dfs2(
    depth: number,
    togo: number,
    urtodf: number,
    urftodlf: number,
    sperm: number,
    parity: number,
    last: number,
  ): boolean {
    if (++spent > budget) {
      stop = true;
      return false;
    }
    const d = d2of(urtodf, urftodlf, sperm, parity);
    if (d > togo) return false;
    if (togo === 0) return d === 0;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        dfs2(
          depth + 1,
          togo - 1,
          T.urToDf[urtodf * 18 + m],
          T.urfToDlf[urftodlf * 18 + m],
          T.frToBr[sperm * 18 + m],
          PARITY_MOVE[parity * 18 + m],
          (m / 3) | 0,
        )
      )
        return true;
      if (stop) return false;
    }
    return false;
  }

  // Finish from a phase-1 sequence of length d1 that landed in the
  // subgroup. Replays the phase-1 path to recover the phase-2 coords.
  function startPhase2(d1: number, last: number): void {
    stats.phase2calls++;
    let urftodlf = init.urftodlf;
    let urtoul = init.urtoul;
    let ubtodf = init.ubtodf;
    let frtobr = init.frtobr;
    let parity = init.parity;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.urfToDlf[urftodlf * 18 + m];
      urtoul = T.urToUl[urtoul * 18 + m];
      ubtodf = T.ubToDf[ubtodf * 18 + m];
      frtobr = T.frToBr[frtobr * 18 + m];
      parity = PARITY_MOVE[parity * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    if (urtodf === undefined || urtodf < 0) {
      stats.mergeNeg++;
      return;
    }
    const sperm = frtobr % 24;
    const d2min = d2of(urtodf, urftodlf, sperm, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      stats.dfs2calls++;
      if (dfs2(d1, d2, urtodf, urftodlf, sperm, parity, last)) {
        stats.dfs2ok++;
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (stopAtFirst) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  // Walk phase-1 sequences of exactly `togo` more moves.
  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++spent > budget) {
      stop = true;
      return;
    }
    if (togo === 0) {
      // In the subgroup, and the last phase-1 move is not itself a phase-2
      // move (that solution turns up at a shorter phase-1 length instead).
      if (d1of(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        stats.hNodes++;
        startPhase2(depth, last);
      }
      return;
    }
    if (d1of(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flip[flip * 18 + m],
        T.twist[twist * 18 + m],
        T.slice[slice * 18 + m],
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  function solveSingle(cube: Cube, improveBudget: number): { moves: number[]; nodes: number } {
    const flip0 = COORD.flip.get(cube);
    const twist0 = COORD.twist.get(cube);
    const frtobr0 = COORD.frToBr.get(cube);
    const slice0 = (frtobr0 / 24) | 0;
    init = {
      urftodlf: COORD.urfToDlf.get(cube),
      urtoul: COORD.urToUl.get(cube),
      ubtodf: COORD.ubToDf.get(cube),
      frtobr: frtobr0,
      parity: cornerParity(cube),
    };
    let totalNodes = 0;
    // One pass: phase-1 lengths from 0 upward until the budget is spent or
    // the phase-1 length reaches the best solution found.
    const runPass = (nodeBudget: number, first: boolean) => {
      stopAtFirst = first;
      spent = 0;
      budget = nodeBudget;
      stop = false;
      for (let d1 = 0; d1 < bestLen && !stop; d1++) {
        phase1(0, d1, flip0, twist0, slice0, 6);
      }
      totalNodes += spent;
    };
    // Pass 1: a first solution of at most MAX_LEN moves.
    best = null;
    bestLen = MAX_LEN + 1;
    runPass(NODES_FIRST, true);
    if (!best) runPass(NODES_FIRST * 4, true);
    if (!best) return { moves: [], nodes: totalNodes };
    // Pass 2: keep searching for shorter solutions under a node budget.
    if (improveBudget > 0) runPass(improveBudget, false);
    if (NODES_EXTRA > 0) runPass(NODES_EXTRA, false);
    return { moves: best, nodes: totalNodes };
  }

  // Solve on one axis. For a rotated axis the solver must drive the
  // rotated cube to the rotated solved state ROT_STATE[axis], not to the
  // identity: a solution S' for Z = ROT_STATE^-1 * RC satisfies
  // RC * S' = ROT_STATE, and unrotating S' then solves the original cube.
  // The mapped-back solution is verified against the original cube before
  // it is trusted, so a wrong axis can never poison the answer.
  function solveAxis(cube: Cube, axis: number, improveBudget: number = NODES_IMPROVE_AXIS): { moves: number[]; nodes: number } {
    if (axis === 0) return solveSingle(cube, improveBudget);
    const rc = rotateCube(cube, axis);
    const z = cubeMultiply(cubeInverse(ROT_STATE[axis]), rc);
    const r = solveSingle(z, improveBudget);
    if (r.moves.length === 0) return r;
    const moves = unrotateMoves(r.moves, axis);
    const check = new Cube();
    check.cp = [...cube.cp];
    check.co = [...cube.co];
    check.ep = [...cube.ep];
    check.eo = [...cube.eo];
    for (const m of moves) check.turn(m);
    if (!check.isSolved()) return { moves: [], nodes: r.nodes };
    return { moves, nodes: r.nodes };
  }

  // Solve on each of the three axes and keep the shortest solution.
  function solve(cube: Cube): { moves: number[]; nodes: number } {
    if (cube.isSolved()) return { moves: [], nodes: 0 };
    let bestMoves: number[] | null = null;
    let totalNodes = 0;
    for (let axis = 0; axis < 3; axis++) {
      const r = solveAxis(cube, axis);
      totalNodes += r.nodes;
      if (r.moves.length === 0) continue; // no solution found on this axis
      if (bestMoves === null || r.moves.length < bestMoves.length) bestMoves = r.moves;
    }
    return { moves: bestMoves ?? [], nodes: totalNodes };
  }

  return { solve, solveSingle, solveAxis, stats };
}

// ---------------------------------------------------------------- driver
function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const t0 = VERBOSE ? Date.now() : 0;
  const T = buildTables();
  if (VERBOSE) console.error(`tables built in ${Date.now() - t0}ms`);
  const solver = createSolver(T);
  for (const id of readdirSync(I).sort()) {
    const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const r = solver.solve(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), r.moves.map(MOVE_NAME).join(' ') + '\n');
    if (VERBOSE) console.error(`${id}: ${r.moves.length} moves, ${r.nodes} nodes`);
  }
}

// ---------------------------------------------------------------- self-test
function selfTest(): void {
  const assert = (ok: boolean, msg: string) => {
    if (!ok) throw new Error('selftest failed: ' + msg);
  };
  console.error('selftest: start');
  // Coordinate round-trips.
  const checkCoord = (coord: Coord, size: number, samples: number[], label: string) => {
    const c = new Cube();
    for (const i of samples) {
      coord.set(c, i);
      assert(coord.get(c) === i, `coord round-trip ${i} -> ${coord.get(c)}`);
    }
    console.error(`selftest: coord ${label} ok`);
  };
  const sample = (size: number, n: number): number[] => {
    const out = new Set<number>([0, 1, size - 1]);
    let x = 123456789;
    while (out.size < n) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      out.add(x % size);
    }
    return [...out];
  };
  checkCoord(COORD.twist, N_TWIST, sample(N_TWIST, 200), 'twist');
  checkCoord(COORD.flip, N_FLIP, sample(N_FLIP, 200), 'flip');
  checkCoord(COORD.frToBr, N_FRTOBR, sample(N_FRTOBR, 200), 'frToBr');
  checkCoord(COORD.urfToDlf, N_URFTODLF, sample(N_URFTODLF, 200), 'urfToDlf');
  checkCoord(COORD.urToDf, N_URTODF, sample(N_URTODF, 200), 'urToDf');
  checkCoord(COORD.urToUl, N_URTOUL, sample(N_URTOUL, 200), 'urToUl');
  checkCoord(COORD.ubToDf, N_UBTODF, sample(N_UBTODF, 200), 'ubToDf');
  // The solved cube is the origin of the full coordinates (twist, flip,
  // slice, corner and edge permutations); the 3-edge partial coordinates
  // read their home slots (urToUl 0, ubToDf 114).
  const solved0 = new Cube();
  assert(COORD.twist.get(solved0) === 0, 'solved twist is 0');
  assert(COORD.flip.get(solved0) === 0, 'solved flip is 0');
  assert(COORD.frToBr.get(solved0) === 0, `solved frToBr is 0, got ${COORD.frToBr.get(solved0)}`);
  assert(COORD.urfToDlf.get(solved0) === 0, 'solved urfToDlf is 0');
  assert(COORD.urToDf.get(solved0) === 0, 'solved urToDf is 0');
  assert(COORD.urToUl.get(solved0) === 0, 'solved urToUl is 0');
  assert(COORD.ubToDf.get(solved0) === 114, `solved ubToDf is 114, got ${COORD.ubToDf.get(solved0)}`);
  assert(cornerParity(solved0) === 0, 'solved parity is 0');
  const solved = new Cube();
  assert(faceletsOf(solved) === 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB', 'solved facelets');
  const c2 = cubeFromFacelets(faceletsOf(solved));
  assert(c2 !== null && c2.isSolved(), 'parse solved');
  const c3 = new Cube();
  c3.turn(0).turn(4).turn(8); // U R F
  const s3 = faceletsOf(c3);
  const c4 = cubeFromFacelets(s3);
  assert(c4 !== null && faceletsOf(c4) === s3, 'parse scrambled');
  // Solve: empty for solved, short for shallow scrambles.
  const T = buildTables();
  const tableStats = (t: Uint8Array, label: string) => {
    let unreached = 0;
    let max = 0;
    for (let i = 0; i < t.length; i++) {
      if (t[i] === 255) unreached++;
      else if (t[i] > max) max = t[i];
    }
    console.error(`DEBUG ${label}: size ${t.length} unreached ${unreached} max ${max}`);
  };
  tableStats(T.prunSliceTwist, 'prunSliceTwist');
  tableStats(T.prunSliceFlip, 'prunSliceFlip');
  tableStats(T.prunUrf, 'prunUrf');
  tableStats(T.prunUr, 'prunUr');
  // Move-table consistency against the cube model on random cubes.
  let xr = 987654321;
  const rnd = () => {
    xr = (Math.imul(xr, 1103515245) + 12345) >>> 0;
    return xr;
  };
  for (let trial = 0; trial < 300; trial++) {
    const c = new Cube();
    const n = 1 + (rnd() % 12);
    for (let i = 0; i < n; i++) c.turn(rnd() % 18);
    const m = rnd() % 18;
    const b = {
      twist: COORD.twist.get(c),
      flip: COORD.flip.get(c),
      frToBr: COORD.frToBr.get(c),
      urfToDlf: COORD.urfToDlf.get(c),
      urToUl: COORD.urToUl.get(c),
      ubToDf: COORD.ubToDf.get(c),
    };
    c.turn(m);
    const a = {
      twist: COORD.twist.get(c),
      flip: COORD.flip.get(c),
      frToBr: COORD.frToBr.get(c),
      urfToDlf: COORD.urfToDlf.get(c),
      urToUl: COORD.urToUl.get(c),
      ubToDf: COORD.ubToDf.get(c),
    };
    assert(T.twist[b.twist * 18 + m] === a.twist, `twist table trial ${trial} move ${m}: ${b.twist}->${T.twist[b.twist * 18 + m]} vs ${a.twist}`);
    assert(T.flip[b.flip * 18 + m] === a.flip, `flip table trial ${trial} move ${m}`);
    assert(T.frToBr[b.frToBr * 18 + m] === a.frToBr, `frToBr table trial ${trial} move ${m}`);
    assert(T.urfToDlf[b.urfToDlf * 18 + m] === a.urfToDlf, `urfToDlf table trial ${trial} move ${m}`);
    assert(T.urToUl[b.urToUl * 18 + m] === a.urToUl, `urToUl table trial ${trial} move ${m}`);
    assert(T.ubToDf[b.ubToDf * 18 + m] === a.ubToDf, `ubToDf table trial ${trial} move ${m}`);
    assert(T.slice[((b.frToBr / 24) | 0) * 18 + m] === ((a.frToBr / 24) | 0), `slice table trial ${trial} move ${m}`);
  }
  console.error('selftest: move tables ok');
  const solver = createSolver(T);
  const r0 = solver.solve(new Cube());
  assert(r0.moves.length === 0, 'solved cube -> empty solution');
  const c5 = new Cube();
  c5.turn(0); // U
  const r1 = solver.solve(c5);
  assert(r1.moves.length === 1, `one-move scramble -> 1 move, got ${r1.moves.length}`);
  const check = new Cube();
  check.turn(0);
  for (const m of r1.moves) check.turn(m);
  assert(check.isSolved(), 'one-move solution verifies');
  const c6 = new Cube();
  const scramble = [0, 4, 8, 9, 16, 2, 13, 5];
  for (const m of scramble) c6.turn(m);
  const r2 = solver.solve(c6);
  console.error('DEBUG stats', JSON.stringify(solver.stats));
  const check2 = new Cube();
  for (const m of scramble) check2.turn(m);
  for (const m of r2.moves) check2.turn(m);
  if (!check2.isSolved()) {
    console.error('DEBUG scramble', scramble.map(MOVE_NAME).join(' '));
    console.error('DEBUG solution', r2.moves.map(MOVE_NAME).join(' '), 'len', r2.moves.length, 'nodes', r2.nodes);
    console.error('DEBUG root d1 flip', T.prunSliceFlip[69 * 495 + 332], 'twist', T.prunSliceTwist[29 * 495 + 332]);
    console.error('DEBUG residual twist', COORD.twist.get(check2), 'flip', COORD.flip.get(check2), 'frToBr', COORD.frToBr.get(check2), 'urfToDlf', COORD.urfToDlf.get(check2), 'urToDf', COORD.urToDf.get(check2), 'parity', cornerParity(check2));
  }
  assert(check2.isSolved(), '8-move scramble solution verifies');
  assert(r2.moves.length <= 8, `8-move scramble solved in ${r2.moves.length}`);
  // Group operations: a cube times its inverse is solved, and multiplying
  // by a move state equals turning by that move.
  {
    const a = new Cube();
    for (const m of scramble) a.turn(m);
    const ai = cubeInverse(a);
    assert(cubeMultiply(a, ai).isSolved(), 'cube * inverse is solved');
    assert(cubeMultiply(ai, a).isSolved(), 'inverse * cube is solved');
    const u = new Cube();
    u.turn(0);
    const au = cubeMultiply(a, u);
    const a2 = new Cube();
    for (const m of scramble) a2.turn(m);
    a2.turn(0);
    assert(faceletsOf(au) === faceletsOf(a2), 'multiply by a move equals turning');
  }
  // Rotations: four turns return the cube, and solving on each axis and
  // mapping the moves back solves the original.
  const c7 = new Cube();
  for (const m of scramble) c7.turn(m);
  for (let axis = 0; axis < 3; axis++) {
    let r = c7;
    for (let k = 0; k < 4; k++) r = rotateCube(r, axis);
    assert(faceletsOf(r) === faceletsOf(c7), `rotate x4 axis ${axis} is identity`);
    const rr = solver.solveAxis(c7, axis, 200000);
    const check3 = new Cube();
    for (const m of scramble) check3.turn(m);
    for (const m of rr.moves) check3.turn(m);
    assert(check3.isSolved(), `axis ${axis} solution maps back (len ${rr.moves.length})`);
  }
  console.error('selftest ok');
}

if (process.argv[2] === '--selftest') {
  selfTest();
  process.exit(0);
}
main();

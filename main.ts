// Entry point for the make.fun rubiks-cube-solver-01 bounty.
// Node 22 runs `node /bot/main.ts`. It reads every instance's cube.txt
// under /input/<id>/ and writes its answer as /output/<id>/solution.txt
// (a move string, moves separated by spaces, at most 1,024 bytes).
// The solver is solver.mjs beside this file: a two-phase solver written
// from scratch. One run answers all 10 cubes inside the 60-second wall:
// the search is bounded by a fixed node budget per cube, never by the
// wall clock, so two executions write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initTables, solveCube, moveName } from './solver.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Search nodes per cube. The practice set runs in about 34 seconds locally
// (tables about 3 s, ten cubes about 31 s), inside the 60-second wall with
// room for a slower grader. 55M is the sweet spot on the practice set: it
// scores the same as 60M and 75M there, and the extra nodes buy nothing.
// Deterministic: the budget counts nodes, so the answers do not depend on
// machine speed or the clock.
const NODE_BUDGET = 55000000;

initTables();
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  let { moves } = solveCube(facelets, NODE_BUDGET);
  if (moves === null) {
    // Safety net, never expected to trigger: a first solution costs well
    // under a million nodes, so a null here would mean something is wrong
    // with the cube, not the budget. Still deterministic: a fixed budget.
    ({ moves } = solveCube(facelets, NODE_BUDGET * 10));
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}

# Rubik's Cube solver — make.fun rubiks-cube-solver-01

A two-phase solver written from scratch (JavaScript, Node 22, no
dependencies, no network, no clock). It reads every instance's `cube.txt`
under `/input/<id>/` and writes its answer as `/output/<id>/solution.txt`.

## How it works

Herbert Kociemba's two-phase algorithm. Phase 1 drives a scrambled cube
into the subgroup G1 = <U, D, R2, F2, L2, B2> (corners and edges oriented,
the four middle-slice edges in the slice); phase 2 solves inside G1. Both
phases are iterative-deepening searches (IDA*) guided by admissible
pruning tables, and the search keeps the shortest solution found within a
fixed node budget.

Coordinates: corner orientation (3^7), edge orientation (2^11), the slice
position (C(12,4)), the corner permutation (8!), the permutation of the
eight U/D edges (8!) and of the four slice edges (4!). Pruning tables are
built at run time by breadth-first search: (twist, slice), (flip, slice),
(flip, twist) for phase 1; (corner perm, slice perm) and (edge perm, slice
perm) for phase 2.

The search is bounded by a node budget (55,000,000 nodes per cube), never
by the wall clock, so two executions write byte-identical outputs. The
practice set runs in about 34 seconds locally, inside the 60-second wall.

## Score

Practice set, local grading (`grade-local`, process driver): **687,565**
of 1,000,000 (mean 687.6 per cube; solutions of 18–20 moves against pars
of 14–16). The house baseline, make.fun's own two-phase 1.0.0, scores
585,405 on the same set.

## Files

- `main.ts` — entry point: reads `/input`, writes `/output`.
- `solver.mjs` — the solver: cubie model, coordinates, tables, search.
- `LICENSE` — MIT.

## Licence

MIT. See `LICENSE`.

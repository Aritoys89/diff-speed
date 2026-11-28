# diff-speed

A faster drop-in replacement for makefun-diff 1.0.0, make.fun's own line diff, built for the make.fun bounty [diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126).

![make.fun bounty](https://make.fun/badge/diff-speed-01-run-20261126.svg)
![rank](https://make.fun/badge/diff-speed-01-run-20261126/Aritoys89/diff-speed/rank.svg)
![reward](https://make.fun/badge/diff-speed-01-run-20261126/Aritoys89/diff-speed/reward.svg)

## What it does

`run(input)` in `solve.js` returns make.fun's own patch of a case's `{ old, new }` texts, byte-identical to
makefun-diff 1.0.0 on every input: the same line cutting (after every `\n`, a `\r` stays part of its line, a
trailing line without `\n` still counts), the same edit script (common prefix, common suffix, then Myers's
greedy search keeping on each diagonal the path reaching furthest into the old text, with the deletion winning
when a deletion and an insertion reach the same point), and the same patch format (header line
`makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, hunks with up to 3 kept lines of context, `%` after a
line that ends its text with no newline).

## How it is faster

- Lines are interned to integer ids once per case, so every equality test in the trims and in Myers's snakes
  is an integer compare instead of a string compare.
- The search records one row of furthest old positions per edit count in a single flat `Int32Array`, instead of
  a linked list of path objects per diagonal; a backtrack over those rows, re-applying the same candidate rule,
  retraces exactly the path the forward walk took.
- Nothing is cached between cases: each call allocates its own tables and answers its case alone.

`main.ts` is the harness driver (unchanged from the house entry): it reads every case from
`/input/cases.json`, answers each with `run()` from `solve.js`, and writes `/output/answers.json`.

## Layout

- `main.ts` — the program the harness runs (`node /bot/main.ts`, Node 22).
- `solve.js` — the fast diff itself; exports `run(input)`.
- `package.json` — marks the tree as an ES module package.

Competition: https://make.fun/bounty/diff-speed-01-run-20261126

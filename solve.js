// A faster drop-in replacement for makefun-diff 1.0.0 (make.fun's own line diff, derived from jsdiff 9.0.0's
// Myers line diff). run(input) returns makefun-diff's own patch of input { old, new }, byte-identical to the
// reference on every input, by the reference's own rule:
//
//   Lines. A text is cut after every "\n" (the only separator; a "\r" is part of its line), and a last line with
//   no "\n" is a line too. Two lines are equal only as identical code units, newline or its absence included.
//
//   The edit script. The common prefix of lines is kept, then the common suffix of the lines left. Between them,
//   Myers's greedy search from the first lines: on each diagonal keep the path reaching furthest into the old
//   text; when a deletion and an insertion reach the same point the DELETION wins (jsdiff takes the insertion);
//   never move past either text's end; prune no edge diagonal; follow every run of equal lines as far as it
//   goes; the first path to reach both ends is the script.
//
//   The patch. A header line "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then each hunk: a line
//   "@ os ol ns nl" and one line per covered line ("=" kept, "-" deleted, "+" inserted); each run of changes
//   lists its deletions before its insertions and shows up to 3 kept lines before and after it; two runs at most
//   6 kept lines apart share a hunk. A line that ends its text with no newline is written with one and followed
//   by a line "%". Identical texts are the header line alone.
//
// How it is fast, without changing any answer: lines are interned to integer ids once per case (a Map from the
// line string), so every equality test in the prefix/suffix trims and in Myers's snakes is an integer compare.
// The search itself is the same greedy furthest-reaching walk, but it records one row of furthest old positions
// per edit count d in a single flat Int32Array instead of a linked list of path objects per diagonal; a
// backtrack over those rows, re-applying the same candidate rule (furthest into the old text, deletion on a
// tie, the reference's own candidate-validity tests), retraces exactly the path the forward walk took. Nothing
// is kept between cases: every call allocates its own tables.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** Row sentinel: no path reaches this diagonal at this edit count. Real old positions are >= -1. */
const UNDEF = -2147483648;

/**
 * A text's lines and their interned ids. Lines are cut exactly as the reference cuts them: split on "\n", every
 * part but the last gains its "\n" back, and a non-empty last part is a line without one.
 */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = last + (parts[last] !== '' ? 1 : 0);
  const lines = new Array(count);
  const ids = new Int32Array(count);
  for (let i = 0; i < last; i++) {
    const line = parts[i] + '\n';
    lines[i] = line;
    let id = intern.get(line);
    if (id === undefined) {
      id = intern.size;
      intern.set(line, id);
    }
    ids[i] = id;
  }
  if (last < count) {
    const line = parts[last];
    lines[last] = line;
    let id = intern.get(line);
    if (id === undefined) {
      id = intern.size;
      intern.set(line, id);
    }
    ids[last] = id;
  }
  return { lines, ids };
}

/**
 * The edit runs of aIds[a0..a1) into bIds[b0..b1): [{ kind, count }] in order, by the header's rule. Positions
 * follow the reference: a position is the last line consumed (-1 for none), a diagonal is old minus new.
 */
function editRuns(aIds, a0, a1, bIds, b0, b1) {
  const oldLen = a1 - a0;
  const newLen = b1 - b0;
  const maxEdit = oldLen + newLen;

  // Forward walk. Row d of the table holds, for each diagonal k = -d, -d+2, ..., d (entry (k + d) / 2 within
  // the row), the furthest old position a path of d edits reaches on k after its run of equal lines, or UNDEF
  // when no path reaches it. Rows are packed into one flat buffer; row d starts at d * (d + 1) / 2.
  let capacity = 1 << 16;
  let buf = new Int32Array(capacity);
  const ensure = (end) => {
    if (end <= capacity) return;
    let next = capacity;
    while (next < end) next *= 2;
    const grown = new Int32Array(next);
    grown.set(buf);
    buf = grown;
    capacity = next;
  };

  // d = 0: the run of equal lines from the start.
  let x = -1;
  const lim0 = oldLen < newLen ? oldLen : newLen;
  while (x + 1 < lim0 && aIds[a0 + x + 1] === bIds[b0 + x + 1]) x++;
  buf[0] = x;
  let foundD = -1;
  let foundK = 0;
  if (x + 1 >= oldLen && x + 1 >= newLen) foundD = 0;

  for (let d = 1; foundD < 0 && d <= maxEdit; d++) {
    const prevOff = ((d - 1) * d) / 2;
    const rowOff = (d * (d + 1)) / 2;
    ensure(rowOff + d + 1);
    const B = buf;
    // ri walks this row's entries, pi the previous row's; entry j of this row is B[ri], and the deletion's
    // path (diagonal k - 1 at d - 1) is B[pi - 1] while the insertion's (diagonal k + 1) is B[pi].
    for (let j = 0, ri = rowOff, pi = prevOff; j <= d; j++, ri++, pi++) {
      const k = 2 * j - d;
      const remV = j >= 1 ? B[pi - 1] : UNDEF;
      const addV = j < d ? B[pi] : UNDEF;
      const canRemove = remV !== UNDEF && remV + 1 < oldLen;
      const canAdd = addV !== UNDEF && addV - k < newLen;
      if (!canRemove && !canAdd) {
        B[ri] = UNDEF;
        continue;
      }
      // The candidate further into the old text, and the deletion when both reach the same point.
      const byDeletion = canRemove ? remV + 1 : -2;
      const byInsertion = canAdd ? addV : -2;
      let oldPos = byDeletion >= byInsertion ? remV + 1 : addV;
      // Follow the run of lines equal in both as far as it goes (newPos = oldPos - k throughout).
      const lim = oldLen < newLen + k ? oldLen : newLen + k;
      while (oldPos + 1 < lim && aIds[a0 + oldPos + 1] === bIds[b0 + oldPos + 1 - k]) oldPos++;
      B[ri] = oldPos;
      if (oldPos + 1 >= oldLen && oldPos + 1 - k >= newLen) {
        foundD = d;
        foundK = k;
        break;
      }
    }
  }
  if (foundD < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from the end point, re-applying the forward candidate rule at each edit count so the retraced
  // path is the forward walk's own path. Runs are collected in reverse, merging neighbours of a kind.
  const rev = [];
  const pushRev = (kind, count) => {
    if (count <= 0) return;
    const tail = rev[rev.length - 1];
    if (tail !== undefined && tail.kind === kind) tail.count += count;
    else rev.push({ kind, count });
  };
  let backX = buf[(foundD * (foundD + 1)) / 2 + (foundK + foundD) / 2];
  let backK = foundK;
  for (let d = foundD; d >= 1; d--) {
    const prevOff = ((d - 1) * d) / 2;
    const j = (backK + d) / 2;
    const remV = j >= 1 ? buf[prevOff + j - 1] : UNDEF;
    const addV = j < d ? buf[prevOff + j] : UNDEF;
    const canRemove = remV !== UNDEF && remV + 1 < oldLen;
    const canAdd = addV !== UNDEF && addV - backK < newLen;
    const byDeletion = canRemove ? remV + 1 : -2;
    const byInsertion = canAdd ? addV : -2;
    let preX;
    let prevK;
    let step;
    if (byDeletion >= byInsertion) {
      preX = remV + 1;
      prevK = backK - 1;
      step = DELETE;
    } else {
      preX = addV;
      prevK = backK + 1;
      step = INSERT;
    }
    pushRev(KEEP, backX - preX);
    pushRev(step, 1);
    backX = buf[prevOff + (prevK + d - 1) / 2];
    backK = prevK;
  }
  pushRev(KEEP, backX + 1);
  rev.reverse();
  return rev;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of oldText into newText (the header's rule). */
function diffPatch(oldText, newText) {
  const intern = new Map();
  const A = tokenize(oldText, intern);
  const B = tokenize(newText, intern);
  const a = A.lines;
  const b = B.lines;
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A.ids[prefix] === B.ids[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A.ids[n - 1 - suffix] === B.ids[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(A.ids, prefix, n - suffix, B.ids, prefix, m - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}

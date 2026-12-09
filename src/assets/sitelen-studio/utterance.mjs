// Automatic composition: toki pona text in, a laid-out block of glyphs out.
//
// parse() turns text into sentences of units (words and containers);
// layout() packs each sentence into a rectangle of a chosen width;
// fit() picks the width that draws largest inside a given rectangle.
//
// Layout works in "design units" where one ordinary word is about UNIT
// square, so the result is the same shape at every size and is scaled as a
// whole afterwards.
import { catalog, glyphs } from './catalog.mjs';
import { detailFactor, frameSides, hatExtent, hatted, withHat } from './art.mjs';

export const UNIT = 120;
export const DEFAULT_GAP = 4; // space between neighbouring glyphs, in design units
const MAX_STRETCH = 1.35;     // how far a word may be squeezed out of its natural shape
const FRAME_PAD = 12;         // the padding included in INSETS below

// Layout options: `gap` is the space between glyphs (sentences get twice
// that, and container frames that plus a little). A negative gap makes
// neighbours overlap, later over earlier, but never pushes contents out
// through their frame or past the utterance's edge. `lock` keeps every word
// and syllable at its natural shape; `hats` draws container hats over the
// contents, which may then tuck up under them.
// `expand` shares the room out by each glyph's natural size rather than
// equally, so a narrow word like wan takes a narrow cell and the others
// grow into the room it leaves.
// `stacks` sets how many columns the sentences flow into: down the first,
// then on to the next on the right, the way the glyphs themselves read.
// `ragged` leaves each sentence its own natural width, rather than drawing
// every one as wide as the widest for straight edges.
// `congruent` makes glyphs side by side in a row come out the same size:
// a plain word and a container around a single glyph get the same share of
// the row's width (a frame takes its room from inside its share, instead
// of adding to it), and a plain word beside a container fills the row's
// height rather than stopping short at the stretch limit (unless shapes are
// locked). Hats are left out of every size: the frames of a row line up
// and the hats stand above and beside them.
const options = ({ gap = DEFAULT_GAP, lock = false, hats = true, expand = false, stacks = 1, ragged = false, congruent = true } = {}) =>
  ({ gap, lock, hats, expand, ragged, congruent: congruent !== false, stacks: Math.max(1, Math.round(stacks) || 1), stretch: lock ? 1 : MAX_STRETCH });

/**
 * Split blocks of the given heights, in order, into at most `k` runs so the
 * tallest run (with `gap` between blocks) is as short as it can be.
 * Returns the index each run starts at.
 */
function balance(heights, k, gap) {
  const n = heights.length;
  k = Math.min(k, n);
  const run = (i, j) => heights.slice(i, j).reduce((a, b) => a + b, 0) + gap * (j - i - 1);
  // best[c][j]: the shortest tallest run splitting the first j blocks into c runs.
  const best = [[0, ...Array(n).fill(Infinity)]], from = [[]];
  for (let c = 1; c <= k; c++) {
    best[c] = Array(n + 1).fill(Infinity); from[c] = [];
    for (let j = 1; j <= n; j++) for (let i = c - 1; i < j; i++) {
      const v = Math.max(best[c - 1][i], run(i, j));
      if (v < best[c][j] - 1e-9) { best[c][j] = v; from[c][j] = i; }
    }
  }
  const starts = [];
  for (let c = k, j = n; c > 0; j = from[c][j], c--) starts.unshift(from[c][j]);
  return starts;
}

/**
 * Weigh a unit by its natural size: a glyph drawn as large as fits a unit
 * square covers min(aspect, 1 / aspect) of it. Containers are re-measured
 * around their re-weighed contents.
 */
function byNaturalSize(unit, congruent = false) {
  if (unit.children) {
    // Around a single glyph, a container takes that glyph's natural shape:
    // o[kama] is a word wide and shorter than o[lukin], not smaller all round.
    const kids = unit.children.map(k => byNaturalSize(k, congruent)),
      // (a container inside it asks for room for its own frame too)
      room = kids.length === 1 ? Math.sqrt((kids[0].area ?? kids[0].weight) / kids[0].weight) : 1,
      content = kids.length === 1 ? [kids[0].across * room, kids[0].down * room] : null,
      c = { ...(congruent ? congruentBox(unit.glyph, kids, content) : box(unit.glyph, kids, content)), kind: unit.kind };
    // Congruent: around a single glyph, a container shares out room as that
    // glyph alone would, whatever its frame's own shape.
    const single = congruent && kids.length === 1;
    return { ...c, across: single ? kids[0].across : Math.sqrt(c.weight * c.aspect), down: single ? kids[0].down : Math.sqrt(c.weight / c.aspect),
      // Congruent: the width the container needs, frame and all, for the sentence's natural width.
      ...(c.area ? { reach: Math.sqrt(c.area * c.aspect) } : {}) };
  }
  // Its share of room shrinks, but a distorted or shrunken narrow word still
  // matters as much as any other: the cost keeps the original weight.
  // `across` and `down` are its natural width and height (fitting a square
  // of its original weight): side by side, a narrow word takes less width;
  // stacked, it still takes a full word's height.
  const side = Math.sqrt(unit.weight);
  return {
    ...unit,
    weight: unit.weight * Math.min(unit.aspect, 1 / unit.aspect),
    cost: unit.weight,
    across: side * Math.min(1, unit.aspect),
    down: side * Math.min(1, 1 / unit.aspect)
  };
}

const WORDS = new Set(catalog.filter(g => g.kind === 'word').map(g => g.name));
const SYLLABLES = new Set(catalog.filter(g => g.kind === 'syllable').map(g => g.name));
const PREPOSITIONS = new Set(['lon', 'tawa', 'tan', 'kepeken', 'sama', 'poka']);
const FOOTERS = { '.': 'tp-wg-period', '!': 'tp-wg-exclamation', '?': 'tp-wg-question', ':': 'tp-wg-colon', ',': 'tp-wg-comma' };
const FOOTER_MARKS = Object.fromEntries(Object.entries(FOOTERS).map(([mark, glyph]) => [glyph, mark]));

// Space a container's frame and ornament take from its contents, in design
// units at full detail size: left, right, top, bottom. Each includes
// FRAME_PAD of padding, which the spacing option replaces.
const INSETS = {
  'tp-c-cartouche': [16, 16, 12, 24],
  'tp-c-e': [12, 34, 12, 12],
  'tp-c-kepeken': [12, 18, 94, 12],
  'tp-c-li': [12, 12, 12, 12],
  'tp-c-lon': [12, 14, 20, 12],
  'tp-c-o': [12, 12, 48, 12],
  'tp-c-pi': [12, 12, 12, 30],
  'tp-c-poka': [12, 12, 52, 12],
  'tp-c-sama': [12, 12, 32, 12],
  'tp-c-tan': [12, 12, 48, 12],
  'tp-c-tawa': [12, 34, 24, 12],
  'tp-c-la': [12, 12, 12, 36],
  capsule: [12, 12, 12, 12]
};

// With hats on top, contents may rise under these hats to just inside the
// frame. (lon's and tawa's corner hats already overlap their contents.)
const TUCKED = {
  'tp-c-o': [12, 12, 42, 12],
  'tp-c-tan': [12, 12, 32, 12],
  'tp-c-poka': [12, 12, 36, 12]
};

function insets(glyph, w, h, gap, hats) {
  const f = detailFactor(glyph, w, h),
    pad = Math.max(0, gap + 4),
    result = ((hats && TUCKED[glyph]) || INSETS[glyph]).map(v => (v - FRAME_PAD + pad) * f);
  if (glyph === 'tp-c-kepeken') {
    // The hand stretches with the box, so its thumb's overhang grows too.
    const [left, right] = frameSides(glyph, w, h);
    result[0] = left + pad * f;
    result[1] = right + pad * f;
  }
  return result;
}

function naturalAspect(glyph) {
  const [, , w, h] = glyphs[glyph].viewBox.split(/\s+/).map(Number);
  return w / h;
}

// ---------------------------------------------------------------- parse

// `turn` is quarter turns clockwise (0–3); a quarter turn swaps the shape.
const word = (name, turn = 0) => {
  const aspect = naturalAspect(`tp-wg-${name}`);
  return { glyph: `tp-wg-${name}`, kind: 'word', weight: 1, aspect: turn % 2 ? 1 / aspect : aspect, ...(turn ? { turn } : {}) };
};

function box(glyph, children, contentSize = null) {
  // Estimate the room a container needs: its contents as a square, plus
  // frame; or, given the contents' natural size (in word widths), that.
  const content = children.reduce((sum, c) => sum + c.weight, 0),
    side = Math.sqrt(content) * UNIT,
    [l, r, t, b] = INSETS[glyph],
    w = (contentSize ? contentSize[0] * UNIT : side) + l + r,
    h = (contentSize ? contentSize[1] * UNIT : side) + t + b;
  return { glyph, kind: 'container', children, weight: w * h / (UNIT * UNIT), aspect: w / h };
}

/**
 * A container measured for congruent layout: it weighs what its contents
 * weigh, so the frame takes its room from inside the container's share
 * instead of adding to it, and a container around one glyph is as large as
 * a plain word. Its shape still allows for the frame, but not for the hat,
 * which stands outside it. (A "la" context keeps its framed weight: it does
 * not sit in a row among the words, but spans the top of its sentence.)
 */
function congruentBox(glyph, children, contentSize = null) {
  // What the contents need, frames of their own included.
  const needs = children.map(c => ({ weight: c.area ?? c.weight })),
    framed = { ...box(glyph, needs, contentSize), children };
  if (glyph === 'tp-c-la') return framed;
  const content = children.reduce((sum, c) => sum + c.weight, 0),
    side = Math.sqrt(needs.reduce((sum, c) => sum + c.weight, 0)) * UNIT,
    [l, r, t, b] = INSETS[glyph],
    [hatTop, hatRight] = hatExtent(glyph, 1e4, 1e4),
    w = (contentSize ? contentSize[0] * UNIT : side) + l + Math.max(FRAME_PAD, r - hatRight),
    h = (contentSize ? contentSize[1] * UNIT : side) + Math.max(FRAME_PAD, t - hatTop) + b;
  // `area` keeps the framed size: the sentence still takes room for the frames,
  // so the contents stay as legible as ever; only the shares among the row's
  // glyphs go by `weight`.
  return { ...framed, weight: content, area: framed.weight, aspect: w / h };
}

/** Units measured for congruent layout, the way `layout` will arrange them. */
function congruentUnit(unit) {
  if (!unit.children) return unit;
  return congruentBox(unit.glyph, unit.children.map(congruentUnit));
}

/** Split a name into syllable glyph names, or null if it is not spellable. */
export function syllabify(name) {
  const pattern = /([ptkmnlswj]?[aeiou])(n(?![aeiou]))?/y,
    lower = name.toLowerCase(),
    result = [];
  while (pattern.lastIndex < lower.length) {
    const match = pattern.exec(lower);
    if (!match || !SYLLABLES.has(match[0])) return null;
    result.push(match[0]);
  }
  return result.length ? result : null;
}

function cartouche(syllables) {
  return box('tp-c-cartouche', syllables.map(s => {
    const glyph = `tp-syl-${s}`;
    return { glyph, kind: 'syllable', weight: .6, aspect: naturalAspect(glyph) };
  }));
}

// One clause (no "la"): li, e, o, and prepositions each open a container at
// the top level that holds the words after them; pi opens one inside the
// phrase it belongs to. A particle with nothing after it is drawn as a word.
// Whether "tawa" is a preposition or a content word cannot be told from the
// words alone: it is taken as a preposition whenever words follow it, except
// straight after another preposition ("lon poka mi" is lon[poka mi]).
function parseClause(tokens) {
  const top = [];
  let clause = { children: top },  // the top level, or the open li/e/o/preposition container
    target = top,                  // where the next word goes
    phraseLength = 0;
  tokens.forEach((token, i) => {
    const next = tokens[i + 1],
      opens = next && !['li', 'e', 'pi', 'o'].includes(next.word);
    // Brackets say outright what a container holds: "pi[jan pona] mute",
    // "lon[poka mi]". Empty ones keep the word a word: "tawa[] tomo".
    // Words in bare brackets share a plain capsule: "[jan pona]".
    if (token.capsule) {
      target.push(box('capsule', parseClause(token.capsule)));
      phraseLength++;
      return;
    }
    if (token.group) {
      if (!token.group.length) {
        target.push(word(token.word, token.turn));
        phraseLength++;
        return;
      }
      const container = box(`tp-c-${token.word}`, parseClause(token.group));
      if (['li', 'e', 'o'].includes(token.word)) {
        top.push(container);
        clause = { children: top };
        target = top;
        phraseLength = 0;
      } else if (token.word === 'pi') {
        target.push(container);
        phraseLength++;
      } else {
        const heading = phraseLength === 0 && clause.children !== top;
        (heading ? clause.children : target).push(container);
        phraseLength++;
      }
      return;
    }
    const open = (glyph, into) => {
      const container = box(glyph, []);
      into.push(container);
      target = container.children;
      phraseLength = 0;
      return container;
    };
    if (opens && ['li', 'e', 'o'].includes(token.word)) {
      clause = open(`tp-c-${token.word}`, top);
    } else if (opens && token.word === 'pi') {
      open('tp-c-pi', clause.children);
    } else if (opens && PREPOSITIONS.has(token.word) && !(phraseLength === 0 && PREPOSITIONS.has(clause.particle))) {
      // "ona li lon tomo": a preposition heading the predicate stays inside li.
      const heading = phraseLength === 0 && clause.children !== top;
      clause = open(`tp-c-${token.word}`, heading ? clause.children : top);
      clause.particle = token.word;
    } else {
      target.push(token.name ? cartouche(token.name) : word(token.word, token.turn));
      phraseLength++;
    }
  });
  return top;
}

// Particles and prepositions that can hold the words in brackets after them.
const HOLDERS = new Set(['li', 'e', 'o', 'pi', ...PREPOSITIONS]);

/**
 * Fold bracketed runs of tokens into the token before them, as its `group`,
 * when that token is a particle or preposition written right against the
 * bracket ("pi[jan pona]"); otherwise into a `capsule` token of their own.
 * A bracket left open closes at the end of the sentence; a stray close is
 * ignored.
 */
function nest(tokens) {
  const root = [], stack = [root];
  for (const token of tokens) {
    const here = stack[stack.length - 1];
    if (token.open) {
      const prev = here[here.length - 1], inner = [];
      if (token.touching && prev && HOLDERS.has(prev.word) && !prev.group) prev.group = inner;
      else here.push({ capsule: inner });
      stack.push(inner);
    } else if (token.close) {
      if (stack.length > 1) stack.pop();
    } else here.push(token);
  }
  return root;
}

// Container weights were estimated before their contents were known.
// A container left empty (pi straight before a preposition, as in
// "tawa pi tawa pona") is its particle drawn as a word.
function measure(unit) {
  if (!unit.children) return unit;
  // Measured contents may come out empty too, as in "[[]]".
  const kids = unit.children.map(measure).filter(Boolean);
  if (!kids.length) {
    const particle = unit.glyph.replace('tp-c-', '');
    return WORDS.has(particle) ? word(particle) : null;
  }
  return { ...box(unit.glyph, kids) };
}

/**
 * Parse text into sentences: [{ units, footer }], plus the words that could
 * not be drawn. Lowercase words must be dictionary words; a capitalised word
 * is a name, spelled with syllable glyphs inside a cartouche.
 */
export function parse(text) {
  const sentences = [],
    unknown = [];
  let tokens = [];
  const end = footer => {
    if (!tokens.length) return;
    tokens = nest(tokens);
    const units = [];
    let clause = [];
    for (const token of tokens) {
      if (token.word !== 'la') clause.push(token);
      else if (clause.length) {
        // The context phrase sits on top of the "la" footer.
        units.push(box('tp-c-la', parseClause(clause)));
        clause = [];
      }
    }
    const endsWithLa = !clause.length;
    units.push(...parseClause(clause));
    const measured = units.map(measure).filter(Boolean);
    // A "la" with no context before it is drawn as the word itself.
    if (!measured.length && tokens.some(t => t.word === 'la')) measured.push(word('la'));
    // Nothing but empty brackets: nothing to draw.
    if (measured.length) sentences.push({ units: measured, footer: endsWithLa && footer === FOOTERS[','] ? null : footer });
    tokens = [];
  };
  // A word may be followed by apostrophes, each a quarter turn clockwise:
  // waso' 90°, waso'' 180°, waso''' 270°. (Curly ones count too.) A
  // trailing number names a variant glyph: mama2.
  for (const m of String(text).matchAll(/([A-Za-z]+\d*)(['’]*)|[.!?:,[\]]|\n/g)) {
    const token = m[1] || m[0], turn = (m[2] || '').length % 4;
    if (token === '\n') end(null);
    else if (token === '[') tokens.push({ open: true, touching: tokens.length > 0 && tokens[tokens.length - 1].end === m.index });
    else if (token === ']') tokens.push({ close: true });
    else if (FOOTERS[token]) end(FOOTERS[token]);
    else if (/^[A-Z]/.test(token)) {
      const name = syllabify(token);
      if (name) tokens.push({ name });
      else unknown.push(token);
    } else if (WORDS.has(token) || token === 'la') tokens.push({ word: token, end: m.index + m[0].length, ...(turn ? { turn } : {}) });
    else unknown.push(token);
  }
  end(null);
  return { sentences, unknown };
}

// --------------------------------------------------------------- layout

function leafCost(unit, w, h, sizing) {
  const distortion = Math.abs(Math.log(w / h / unit.aspect));
  // Words want their natural shape; containers are happy over a wide range.
  let cost = (unit.children ? Math.max(0, distortion - .3) : distortion) ** 2;
  if (sizing && !unit.children) {
    // Expanded, words should also come out the same size as each other:
    // the area drawn (after the stretch limit) against the area its share
    // of the whole would give it.
    const drawn = w * h * Math.min(1, sizing.limit / Math.exp(distortion));
    cost += (Math.log(drawn / (unit.weight * sizing.ideal)) / 2) ** 2;
  }
  return (unit.cost ?? unit.weight) * cost;
}

/**
 * Whether `after`'s cells may follow `before`'s, stacked below them, without
 * changing the reading. Glyphs read down each column, then on to the next
 * column (a 2 × 2 reads top left, bottom left, top right, bottom right), so
 * nothing below may sit to the left of something above it: [a b] over
 * [c d] would read as a, c, b, d.
 */
function readsOnBelow(before, after) {
  // "Left of" is judged by eye: starting further left and sharing less than
  // half of the narrower one's width (rows rarely line up exactly).
  return !after.some(b => before.some(a => b.x < a.x && Math.min(a.x + a.w, b.x + b.w) - a.x < Math.min(a.w, b.w) / 2));
}

// Pack units, in reading order, into a rectangle. The run is cut in two,
// side by side or one above the other, with area in proportion to weight,
// and each part is packed the same way. Returns the least distorted packing
// that keeps the reading order.
function arrange(units, x, y, w, h, sizing = null) {
  if (units.length === 1) return { cost: leafCost(units[0], w, h, sizing), cells: [{ unit: units[0], x, y, w, h }] };
  const prefix = [0];
  for (const unit of units) prefix.push(prefix.at(-1) + unit.weight);
  const total = prefix.at(-1);
  let cuts = units.slice(1).map((_, i) => i + 1);
  if (cuts.length > 4) {
    // Long runs only consider the most even cuts, to keep the search small.
    cuts = cuts.sort((a, b) => Math.abs(prefix[a] / total - .5) - Math.abs(prefix[b] / total - .5)).slice(0, cuts.length > 11 ? 2 : 3);
  }
  let best = null;
  const sum = (run, key) => run.reduce((s, u) => s + (u[key] ?? u.weight), 0);
  for (const cut of cuts) {
    const first = units.slice(0, cut),
      rest = units.slice(cut);
    for (const sideBySide of [true, false]) {
      // Shares by weight; expanded, by natural extent in the cut's direction
      // instead (widths side by side, heights stacked). One share per cut
      // keeps the search as small as ever.
      const key = sideBySide ? 'across' : 'down',
        shares = [sizing ? sum(first, key) / (sum(first, key) + sum(rest, key)) : prefix[cut] / total];
      for (const share of shares) {
      const a = sideBySide ? arrange(first, x, y, w * share, h, sizing) : arrange(first, x, y, w, h * share, sizing);
      const b = sideBySide ? arrange(rest, x + w * share, y, w * (1 - share), h, sizing) : arrange(rest, x, y + h * share, w, h * (1 - share), sizing);
      // Side by side always reads on; stacked must not jump back left.
      if (!sideBySide && !readsOnBelow(a.cells, b.cells)) continue;
      if (!best || a.cost + b.cost < best.cost) best = { cost: a.cost + b.cost, cells: [...a.cells, ...b.cells] };
      }
    }
  }
  return best;
}

/**
 * Cells that share a row: the same top and height, one after the next.
 */
function rowsOf(cells) {
  const rows = [];
  for (const cell of [...cells].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows.find(r => Math.abs(r[0].y - cell.y) < .5 && Math.abs(r[0].h - cell.h) < .5 && Math.abs(r.at(-1).x + r.at(-1).w - cell.x) < .5);
    if (row) row.push(cell); else rows.push([cell]);
  }
  return rows;
}

/**
 * Congruent mode's pass over the packed cells. In each row, the room for
 * the hats of its containers is set aside (above them, and beside the ones
 * with a hat at the right) and the rest is shared out as before: so every
 * frame, and every plain word beside one, is the same height, and a word
 * and a container around one glyph the same width, with the hats standing
 * outside both. Cells come back as the frames' own (plus `lane`, the width
 * reserved at a cell's right for its hat); `beside` collects the plain
 * words that share a row with a container.
 */
function congruentRows(cells, beside) {
  const adjusted = new Map();
  for (const row of rowsOf(cells)) {
    // A cell with a hat may end up wider than it was cut: allow for that.
    const spare = row.reduce((sum, c) => sum + (c.unit.children ? hatExtent(c.unit.glyph, c.w, c.h)[1] : 0), 0),
      hats = row.map(c => c.unit.children ? hatExtent(c.unit.glyph, c.w + spare, c.h) : [0, 0]),
      top = Math.min(Math.max(...hats.map(([t]) => t)), row[0].h * .3),
      lanes = hats.map(([, r], i) => Math.min(r, row[i].w * .3)),
      total = row.reduce((sum, c) => sum + c.w, 0),
      frames = total - lanes.reduce((sum, v) => sum + v, 0),
      hasContainer = row.some(c => c.unit.children);
    let x = row[0].x;
    row.forEach((c, i) => {
      const wide = c.w / total * frames + lanes[i],
        next = { ...c, x, y: c.y + top, w: wide, h: c.h - top, lane: lanes[i], top };
      x += wide;
      if (hasContainer && !c.unit.children) beside.add(next);
      adjusted.set(c, next);
    });
  }
  // Back in reading order, which the glyphs are drawn and read in.
  return cells.map(c => adjusted.get(c));
}

// Turn packed cells into items, recursing into containers. Items are
// { glyph, kind, x, y, w, h, parent } in design units; parent indexes items.
function place(units, x, y, w, h, parent, items, opts) {
  const { gap, hats, stretch: limit } = opts;
  // Overlapping cells reach out by half the overlap: keep that inside.
  const reach = Math.max(0, -gap / 2);
  x += reach;
  y += reach;
  w = Math.max(1, w - reach * 2);
  h = Math.max(1, h - reach * 2);
  // Expanded, the arrangement also weighs how large each word comes out.
  const sizing = opts.expand ? { limit, ideal: w * h / units.reduce((s, u) => s + u.weight, 0) } : null;
  let cells = arrange(units, x, y, w, h, sizing).cells;
  // Congruent: line each row's frames up, with hats left out.
  const beside = new Set();
  if (opts.congruent) cells = congruentRows(cells, beside);
  for (const cell of cells) {
    const { unit } = cell;
    let cx = cell.x + gap / 2,
      cy = cell.y + gap / 2,
      cw = Math.max(1, cell.w - (cell.lane || 0) - gap),
      ch = Math.max(1, cell.h - gap);
    if (!unit.children) {
      // Stretch a word towards its cell, but only so far; centre the rest.
      // Congruent, a word in a row with a container fills its cell (shapes
      // locked excepted), so it is as tall and wide as the frame beside it.
      const stretch = cw / ch / unit.aspect;
      if (opts.congruent && !opts.lock && beside.has(cell)) {
        // fills the cell
      } else if (stretch > limit) {
        const fitted = ch * unit.aspect * limit;
        cx += (cw - fitted) / 2;
        cw = fitted;
      } else if (stretch < 1 / limit) {
        const fitted = cw / unit.aspect * limit;
        cy += (ch - fitted) / 2;
        ch = fitted;
      }
    }
    // Congruent, the cell is the frame; the hat stands outside it, into the
    // room kept for it, so the box that draws the glyph is a little larger.
    if (opts.congruent && unit.children) {
      let whole = withHat(unit.glyph, cw, ch);
      // Never reach out of the room kept for the hat: shrink the frame if need be.
      for (let k = 0; k < 4 && (whole.top > cell.top + .01 || whole.right > cell.lane + .01); k++) {
        ch = Math.max(1, ch - Math.max(0, whole.top - cell.top));
        cw = Math.max(1, cw - Math.max(0, whole.right - cell.lane));
        whole = withHat(unit.glyph, cw, ch);
      }
      cy -= whole.top;
      cw = whole.w;
      ch = whole.h;
    }
    items.push({ glyph: unit.glyph, kind: unit.kind, x: cx, y: cy, w: cw, h: ch, parent, ...(unit.turn ? { turn: unit.turn } : {}) });
    if (unit.children) {
      const [l, r, t, b] = insets(unit.glyph, cw, ch, gap, hats);
      place(unit.children, cx + l, cy + t, Math.max(1, cw - l - r), Math.max(1, ch - t - b), items.length - 1, items, opts);
    }
  }
}

// The room a sentence takes: its units' framed sizes (`area` where congruent
// layout has set one apart from the `weight` that shares a row out).
const sentenceWeight = sentence => sentence.units.reduce((sum, u) => sum + (u.area ?? u.weight), 0);

/** The widest useful width, in word-widths, for a parsed utterance. */
export function maxColumns(parsed) {
  return Math.max(1, ...parsed.sentences.map(s => Math.ceil(sentenceWeight(s) * 2) / 2));
}

/**
 * Lay out a parsed utterance `columns` word-widths wide. Sentences stack
 * top to bottom. Returns { w, h, items } in design units, or null if there
 * is nothing to draw. `settings` are the layout options ({ gap, lock, hats, expand, stacks }).
 */
export function layout(parsed, columns, settings) {
  if (!parsed.sentences.length) return null;
  const opts = options(settings),
    { gap } = opts,
    sentenceGap = gap * 2;
  const items = [];
  // Each sentence finds its own width and height first; then all are drawn
  // as wide as the widest, keeping their heights, so the block's edges are
  // straight rather than jagged.
  const sized = parsed.sentences.map(original => {
    const sentence = opts.expand ? { ...original, units: original.units.map(u => byNaturalSize(u, opts.congruent)) }
      : opts.congruent ? { ...original, units: original.units.map(congruentUnit) } : original,
      weight = sentenceWeight(sentence),
      // Expanded, a sentence is as wide as its glyphs naturally are, side by side.
      natural = opts.expand ? sentence.units.reduce((sum, u) => sum + (u.reach ?? u.across), 0) : weight,
      w = Math.min(Math.max(1, columns), Math.max(opts.expand ? .25 : 1, natural)) * UNIT;
    return { sentence, w, h: weight * UNIT * UNIT / w };
  });
  const width = Math.max(...sized.map(s => s.w)),
    footerHeight = s => s.sentence.footer ? Number(glyphs[s.sentence.footer].viewBox.split(/\s+/)[3]) * .72 + Math.max(0, gap / 2) : 0,
    blocks = sized.map(s => s.h + footerHeight(s)),
    // Sentences flow down a column, then on to the next; columns never overlap.
    starts = balance(blocks, opts.stacks, sentenceGap),
    columnGap = Math.max(0, sentenceGap);
  // Ragged, each column is as wide as its widest sentence.
  const runs = starts.map((start, c) => sized.slice(start, starts[c + 1] ?? sized.length)),
    widths = runs.map(run => opts.ragged ? Math.max(...run.map(s => s.w)) : width),
    heights = runs.map(run => run.reduce((sum, s) => sum + s.h + footerHeight(s), 0) + sentenceGap * (run.length - 1)),
    longest = Math.max(...heights);
  let tallest = 0, x = 0;
  runs.forEach((run, c) => {
    // With straight edges, the columns end level too. Widths are settled
    // already and never revisited, so this cannot feed back: a shorter
    // column shares out its spare height among its sentences, in proportion
    // to their own, and each is arranged once in its taller box (where it
    // may restack, so its glyphs grow both ways).
    const natural = run.reduce((sum, s) => sum + s.h, 0),
      grow = opts.ragged ? 1 : 1 + (longest - heights[c]) / natural;
    let y = 0;
    for (const { sentence, h: own, w: ownWidth } of run) {
      const w = opts.ragged ? ownWidth : width, h = own * grow;
      // As in Gabel's contract, a la context spans the top of its sentence.
      // It keeps its natural height; the rest of the sentence takes the growth.
      const [first, ...rest] = sentence.units;
      if (first.glyph === 'tp-c-la' && rest.length) {
        const top = own * first.weight / sentenceWeight(sentence);
        place([first], x, y, w, top, -1, items, opts);
        place(rest, x, y + top, w, h - top, -1, items, opts);
      } else place(sentence.units, x, y, w, h, -1, items, opts);
      y += h;
      if (sentence.footer) {
        const fh = Number(glyphs[sentence.footer].viewBox.split(/\s+/)[3]) * .72;
        const inset = Math.abs(gap / 2);
        items.push({ glyph: sentence.footer, kind: 'footer', x: x + inset, y, w: Math.max(1, w - inset * 2), h: fh, parent: -1 });
        y += fh + Math.max(0, gap / 2);
      }
      y += sentenceGap;
    }
    tallest = Math.max(tallest, y - sentenceGap);
    x += widths[c] + columnGap;
  });
  return { w: x - columnGap, h: tallest, items, lock: opts.lock, hats: opts.hats, congruent: opts.congruent };
}

/**
 * Choose the width that lets the utterance be drawn largest inside a
 * w × h rectangle. Returns { columns, scale, layout } or null.
 */
export function fit(parsed, w, h, settings) {
  let best = null;
  for (let columns = 1, max = maxColumns(parsed); columns <= max; columns += .5) {
    const result = layout(parsed, columns, settings);
    if (!result) return null;
    const scale = Math.min(w / result.w, h / result.h),
      // Expanded, the block's size alone is not the aim: the glyphs are.
      // Make the smallest word (against its natural size) as large as can be.
      score = settings?.expand ? scale * smallestWord(result.items) : scale;
    if (!best || score > best.score * 1.001) best = { columns, scale, score, layout: result };
  }
  return best && { columns: best.columns, scale: best.scale, layout: best.layout };
}

/** How large the smallest word or syllable is drawn, as a square of side √(area ÷ natural share). */
function smallestWord(items) {
  const sizes = items.filter(i => i.kind === 'word' || i.kind === 'syllable').map(i => {
    const aspect = naturalAspect(i.glyph);
    return Math.sqrt(i.w * i.h / Math.min(aspect, 1 / aspect));
  });
  return sizes.length ? Math.min(...sizes) : 1;
}

/**
 * Document nodes for a laid-out utterance. `group` is the finished group
 * node (its box already in its parent's coordinates); children are placed
 * as fractions of their parents, like any nested glyph. `scale` is page
 * units per design unit, kept on frames so their details match the glyphs.
 * With the layout's shapes locked, words and syllables are locked too, so
 * stretching the utterance afterwards moves them but keeps their shape.
 */
export function groupNodes(group, result, scale) {
  const nodes = [group];
  result.items.forEach((item, i) => {
    const parent = item.parent < 0 ? { x: 0, y: 0, w: result.w, h: result.h } : result.items[item.parent];
    nodes.push({
      id: `${group.id}:${i}`,
      glyph: item.glyph,
      kind: item.kind,
      parentId: item.parent < 0 ? group.id : `${group.id}:${item.parent}`,
      x: (item.x - parent.x) / parent.w,
      y: (item.y - parent.y) / parent.h,
      w: item.w / parent.w,
      h: item.h / parent.h,
      ...(result.lock && (item.kind === 'word' || item.kind === 'syllable') ? { locked: true, ar: item.w / item.h } : { locked: false }),
      ...(item.kind === 'container' || item.kind === 'footer' ? { s: scale } : {}),
      ...(!result.hats && hatted.has(item.glyph) ? { hatBehind: true } : {}),
      ...(item.turn ? { turn: item.turn } : {})
    });
  });
  return nodes;
}

// ------------------------------------------------------------- describe

// Reading order for hand-placed glyphs: rows top to bottom, then left to right.
function readingOrder(a, b) {
  const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return overlap < Math.min(a.h, b.h) / 2 ? a.y - b.y : a.x - b.x;
}

/** The utterance a node stands for: the typed text of a group, or a reading of hand-placed glyphs. */
export function describe(nodes, id) {
  const node = nodes.find(n => n.id === id);
  if (!node) return '';
  if (node.glyph === 'group') return node.text || '';
  const name = node.glyph.replace(/^tp-(wg|c|syl)-/, '');
  if (node.kind === 'footer') return FOOTER_MARKS[node.glyph] || (name === 'la' ? 'la' : '');
  if (node.kind !== 'container') return name + "'".repeat(node.turn || 0);
  const children = nodes.filter(n => n.parentId === id).sort(readingOrder);
  if (name === 'cartouche' && children.length && children.every(c => c.kind === 'syllable')) {
    const spelled = children.map(c => describe(nodes, c.id)).join('');
    return spelled[0].toUpperCase() + spelled.slice(1);
  }
  // A container or particle with words after it in the same place gets
  // brackets, so the text reads back as the same structure; li, e, and o
  // close what comes before them anyway.
  const said = children.map(c => [c, describe(nodes, c.id)]).filter(([, text]) => text),
    inside = said.map(([c, text], i) => {
      const after = said[i + 1]?.[0],
        closed = !after || after.kind === 'container' && /^tp-c-(li|e|o)$/.test(after.glyph),
        particle = c.glyph.replace(/^tp-(wg|c)-/, '');
      if (closed || !HOLDERS.has(particle) && c.glyph !== 'capsule') return text;
      if (c.kind !== 'container') return `${particle}[]`;
      return c.glyph === 'capsule' ? `[${text}]` : `${particle}[${text.slice(particle.length).trim()}]`;
    }).join(' ');
  if (name === 'la') return `${inside} la`.trim();
  if (name === 'capsule') return node.parentId && nodes.find(n => n.id === node.parentId)?.glyph !== 'group' ? inside : `[${inside}]`;
  return name === 'cartouche' ? inside : `${name} ${inside}`.trim();
}

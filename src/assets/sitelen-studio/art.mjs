// Shared SVG artwork. Everything here returns markup strings, so the editor
// and the standalone SVG export draw glyphs from exactly the same code.
import { glyphs, bands, glyphInfo } from './catalog.mjs';
import { worldBox } from './model.mjs';
import ornaments from './ornaments.mjs';

export const escapeXml = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

// ---------------------------------------------------------------- parts
//
// Every shape in a glyph's artwork is numbered (data-part), so a fill can
// be given to exactly the shape that was clicked. Numbers follow the
// source's order, so they stay the same however the glyph is sliced or its
// hat drawn apart. Closed shapes are marked (data-closed): the paint
// bucket fills their inside even where it is unfilled, like an eye.
const SHAPES = /<(path|ellipse|circle|rect|polygon|polyline|line)\b([^>]*)>/g;
function numberParts(markup, prefix = '') {
  let i = 0;
  return markup.replace(SHAPES, (_, tag, attrs) => {
    const closed = ['ellipse', 'circle', 'rect', 'polygon'].includes(tag) || (tag === 'path' && /\sd="[^"]*[zZ]\s*"/.test(attrs));
    return `<${tag} data-part="${prefix}${i++}"${closed ? ' data-closed=""' : ''}${attrs}>`;
  });
}
const bodies = Object.fromEntries(Object.entries(glyphs).map(([key, g]) => [key, numberParts(g.body)]));

// ------------------------------------------------------------ underlays
//
// Some closed shapes are drawn unfilled, like mi's inner rectangle or an
// eye, and the artwork relies on that: they often come after shapes that
// sit inside them. Filling one in place would cover those. So each gets an
// invisible copy (an underlay) placed just after the nearest earlier shape
// in its group that encloses it, or else first in its group. The paint
// bucket fills the underlay, and the outline keeps its place on top.

/** A rough bounding box of a shape tag's geometry, or null. */
// Affine matrices [a b c d e f], as SVG's matrix(): x' = a x + c y + e.
const IDENTITY = [1, 0, 0, 1, 0, 0];
const times = ([a, b, c, d, e, f], [A, B, C, D, E, F]) => [a * A + c * B, b * A + d * B, a * C + c * D, b * C + d * D, a * E + c * F + e, b * E + d * F + f];
const inverse = ([a, b, c, d, e, f]) => {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
};

/** The matrix of an SVG transform attribute's value, or null if unsupported. */
function parseTransform(transform) {
  let m = IDENTITY;
  for (const [, op, args] of transform.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const n = args.split(/[\s,]+/).filter(Boolean).map(Number);
    if (op === 'translate') m = times(m, [1, 0, 0, 1, n[0], n[1] || 0]);
    else if (op === 'scale') m = times(m, [n[0], 0, 0, n[1] ?? n[0], 0, 0]);
    else if (op === 'matrix') m = times(m, n);
    else if (op === 'rotate') {
      const r = n[0] * Math.PI / 180, [cx, cy] = [n[1] || 0, n[2] || 0];
      m = times(times(times(m, [1, 0, 0, 1, cx, cy]), [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]), [1, 0, 0, 1, -cx, -cy]);
    } else return null;
  }
  return m;
}

function bounds(tag, attrs) {
  const box = rawBounds(tag, attrs), transform = (attrs.match(/\stransform="([^"]*)"/) || [])[1];
  if (!box || !transform) return box;
  // Apply the transform to the box's corners and take their bounds.
  const m = parseTransform(transform);
  if (!m) return null;
  const corners = [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  return [Math.min(...corners.map(c => c[0])), Math.min(...corners.map(c => c[1])), Math.max(...corners.map(c => c[0])), Math.max(...corners.map(c => c[1]))];
}

function rawBounds(tag, attrs) {
  const num = name => parseFloat((attrs.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1]);
  if (tag === 'circle' || tag === 'ellipse') {
    const cx = num('cx') || 0, cy = num('cy') || 0,
      rx = tag === 'circle' ? num('r') : num('rx'), ry = tag === 'circle' ? num('r') : num('ry');
    return [cx - rx, cy - ry, cx + rx, cy + ry];
  }
  if (tag === 'rect') {
    const x = num('x') || 0, y = num('y') || 0;
    return [x, y, x + num('width'), y + num('height')];
  }
  const xs = [], ys = [];
  if (tag === 'polygon') {
    const n = ((attrs.match(/\spoints="([^"]*)"/) || [])[1] || '').match(/-?[\d.]+(?:e-?\d+)?/g) || [];
    for (let i = 0; i + 1 < n.length; i += 2) xs.push(+n[i]), ys.push(+n[i + 1]);
  } else if (tag === 'path') {
    const d = (attrs.match(/\sd="([^"]*)"/) || [])[1] || '';
    let x = 0, y = 0, sx = 0, sy = 0;
    // Endpoints and control points: the control hull holds every curve.
    for (const [, cmd, args] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
      const n = (args.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number),
        rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
      const point = (px, py) => { xs.push(px); ys.push(py); };
      if (C === 'Z') { x = sx; y = sy; continue; }
      const step = { M: 2, L: 2, T: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7 }[C];
      for (let i = 0; step && i + step <= n.length; i += step) {
        const a = n.slice(i, i + step);
        if (C === 'H') x = rel ? x + a[0] : a[0];
        else if (C === 'V') y = rel ? y + a[0] : a[0];
        else if (C === 'A') { x = rel ? x + a[5] : a[5]; y = rel ? y + a[6] : a[6]; }
        else {
          for (let j = 0; j < step - 2; j += 2) point(rel ? x + a[j] : a[j], rel ? y + a[j + 1] : a[j + 1]);
          x = rel ? x + a[step - 2] : a[step - 2];
          y = rel ? y + a[step - 1] : a[step - 1];
        }
        point(x, y);
        if (C === 'M' && i === 0) { sx = x; sy = y; }
      }
    }
  }
  return xs.length ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] : null;
}

const encloses = (a, b) => a && b && a[0] <= b[0] + .5 && a[1] <= b[1] + .5 && a[2] >= b[2] - .5 && a[3] >= b[3] - .5;

function underlay(markup) {
  const inserts = [], stack = [{ at: 0, fill: null, shapes: [] }];
  const fillOf = attrs => (attrs.match(/\sfill="([^"]*)"/) || attrs.match(/\sstyle="[^"]*fill:\s*([^;"]+)/) || [])[1]?.trim() || null;
  for (const m of markup.matchAll(/<(\/?)(g|svg|path|ellipse|circle|rect|polygon|polyline|line)\b([^>]*?)(\/?)>/g)) {
    const [whole, closing, tag, attrs, selfClosing] = m, end = m.index + whole.length, group = stack[stack.length - 1];
    if (tag === 'g' || tag === 'svg') {
      if (closing) { if (stack.length > 1) stack.pop(); }
      else if (!selfClosing) stack.push({ at: end, fill: fillOf(attrs) ?? group.fill, shapes: [] });
      continue;
    }
    if (closing) continue;
    const box = bounds(tag, attrs), part = (attrs.match(/data-part="([^"]*)"/) || [])[1];
    if (part != null && /data-closed/.test(attrs) && (fillOf(attrs) ?? group.fill) === 'none') {
      const host = [...group.shapes].reverse().find(shape => encloses(shape.box, box)),
        copy = attrs.replace(/\s(data-[\w-]+|fill|class|style)="[^"]*"/g, '').replace(/\/\s*$/, '');
      inserts.push([host ? host.end : group.at, `<${tag} data-under="${part}" class="filler" fill="none" pointer-events="none"${copy}/>`]);
      inserts.push([m.index + whole.indexOf(' data-closed'), ' data-hollow=""']);
    }
    // A shape can host an underlay if it covers its inside: closed, or
    // filled (an open path with a fill still paints the area it bounds).
    if (/data-closed/.test(attrs) || (fillOf(attrs) ?? group.fill) !== 'none') group.shapes.push({ box, end });
  }
  // Apply back to front so earlier positions stay valid. Where two land at
  // one position, the later one goes in first, so they keep source order.
  let out = markup;
  for (const [at, text] of inserts.map((x, i) => [...x, i]).sort((a, b) => b[0] - a[0] || b[2] - a[2])) out = out.slice(0, at) + text + out.slice(at);
  return out;
}
const ornamentBodies = Object.fromEntries(Object.entries(ornaments).map(([key, body]) => [key, numberParts(body, 'o')]));

/** Give the numbered parts in `markup` the fills in `fills` ({ part: colour }). */
export function paint(markup, fills) {
  if (!fills || !Object.keys(fills).length) return markup;
  return markup.replace(/<(\w+) data-(part|under)="([\w-]+)"([^>]*)>/g, (tag, name, kind, part, attrs) => {
    // A dither fill names a pattern that dither() below puts in place.
    const colour = /^dither:\d+$/.test(fills[part] || '') ? `url(#dither-${fills[part].slice(7)})` : fills[part];
    // A hollow shape's fill goes on its underlay.
    if (!colour || kind === 'part' && /data-hollow/.test(attrs)) return tag;
    if (kind === 'under') return `<${name} data-under="${part}"${attrs.replace(/\sfill="none"/, ` fill="${colour}"`)}>`;
    // An inline style may already set a fill; a later declaration wins.
    if (/\sstyle="/.test(attrs)) return `<${name} data-part="${part}"${attrs.replace(/\sstyle="([^"]*)"/, (m, v) => ` style="${v};fill:${colour}"`)}>`;
    return `<${name} data-part="${part}" style="fill:${colour}"${attrs}>`;
  });
}

// ------------------------------------------------------------- dithering
//
// A dither fill is a field of round ink dots on white: ordered (Bayer)
// dithering, k of every 16 pixels inked. It is an SVG pattern, so a shape
// stays one element however many pixels it shows. The pixels sit on one
// grid for the whole page, square and the same size everywhere: a shape
// drawn inside stretched viewports, slices, and rotations gets its own
// pattern whose transform undoes all of them.

export const DITHER_LEVELS = 16;
const DITHER_PIXEL = 4; // page units
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// Each pixel is a round dot of the same area as its square (so the tone
// is true). Up to half density, inked pixels never touch side by side, so
// ink dots sit apart on white; above half, the paper shows through as
// white dots on ink instead.
const DOT = DITHER_PIXEL / Math.sqrt(Math.PI);

function ditherPattern(id, k, m) {
  const p = DITHER_PIXEL, tile = 4 * p, dark = k > DITHER_LEVELS / 2,
    dots = BAYER.map((t, i) => (dark ? t >= k : t < k)
      ? `M${(i % 4 + .5) * p - DOT} ${(Math.floor(i / 4) + .5) * p}a${DOT} ${DOT} 0 1 0 ${2 * DOT} 0a${DOT} ${DOT} 0 1 0 ${-2 * DOT} 0z` : '').join('');
  return `<defs><pattern id="${id}" patternUnits="userSpaceOnUse" width="${tile}" height="${tile}" patternTransform="matrix(${m.map(v => +v.toFixed(6)).join(' ')})">` +
    `<rect class="filler" width="${tile}" height="${tile}" fill="${dark ? '#272d26' : '#fff'}" shape-rendering="crispEdges"/>` +
    (dots ? `<path class="filler" d="${dots}" fill="${dark ? '#fff' : '#272d26'}"/>` : '') +
    `</pattern></defs>`;
}

/**
 * Put the patterns behind the dither fills in `markup`, which is drawn with
 * its origin at page point (x, y). Every other fill passes through as is.
 */
export function dither(markup, x = 0, y = 0) {
  if (!markup.includes('url(#dither-')) return markup;
  markup = halo(markup);
  const stack = [[1, 0, 0, 1, x, y]], out = [];
  let last = 0;
  for (const m of markup.matchAll(/<(\/?)(\w+)\b([^>]*?)(\/?)>/g)) {
    const [whole, closing, tag, attrs, selfClosing] = m, here = stack[stack.length - 1];
    const own = parseTransform((attrs.match(/\stransform="([^"]*)"/) || [])[1] || '') || IDENTITY;
    if (tag === 'g' || tag === 'svg') {
      if (closing) { if (stack.length > 1) stack.pop(); }
      else if (!selfClosing) {
        let next = times(here, own);
        if (tag === 'svg') {
          const num = name => parseFloat((attrs.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1]) || 0,
            box = (attrs.match(/\sviewBox="([^"]*)"/) || [])[1]?.split(/[\s,]+/).map(Number);
          next = times(here, [1, 0, 0, 1, num('x'), num('y')]);
          if (box && box[2] > 0 && box[3] > 0) next = times(next, [num('width') / box[2], 0, 0, num('height') / box[3], -box[0] * num('width') / box[2], -box[1] * num('height') / box[3]]);
        }
        stack.push(next);
      }
      continue;
    }
    const level = attrs.match(/url\(#dither-(\d+)\)/);
    if (!level || closing) continue;
    // The pattern maps page units into this shape's own user space.
    const k = Math.max(0, Math.min(DITHER_LEVELS, +level[1])),
      toUser = inverse(times(here, own)),
      key = toUser.map(v => v.toFixed(4)).join(','),
      id = `dither-${k}-${[...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`;
    out.push(markup.slice(last, m.index), ditherPattern(id, k, toUser), whole.replace(level[0], `url(#${id})`));
    last = m.index + whole.length;
  }
  out.push(markup.slice(last));
  return out.join('');
}

/**
 * Lines drawn over a dot field get lost in it, most of all on the dense,
 * nearly black ones. So in a glyph with a dither fill, every line gets a
 * white halo drawn just before it: under the line, but over whatever the
 * line crosses. Fills are untouched; only the halo shows past the line.
 */
function halo(markup) {
  return markup.replace(/<(path|ellipse|circle|rect|polygon|polyline|line)\b([^>]*?)\/?>/g, (whole, tag, attrs) => {
    if (/\sclass="filler"|\sdata-under=/.test(attrs)) return whole;
    const copy = attrs.replace(/\s(data-[\w-]+|fill|class|style|stroke[\w-]*|pointer-events)="[^"]*"/g, '').replace(/\/\s*$/, '');
    return `<${tag} class="halo" fill="none" pointer-events="none"${copy}/>` + whole;
  });
}

// A separate ornament sits on top of a plain rounded box that takes the size.
// `part` is 'all', or 'body' / 'hat' to draw the box and ornament apart.
// Source width of each ornament, and how far down it its box begins.
const CROWNS = { 'tp-c-o': [273, 43], 'tp-c-sama': [134, 28], 'tp-c-tan': [134, 24] };
const crownScale = (glyph, w, h) => Math.min(.72, (w - 8) / (CROWNS[glyph] || CROWNS['tp-c-tan'])[0], (h - 12) / 100);
function crownContainer(glyph, w, h, part = 'all') {
  const [sourceWidth, top] = CROWNS[glyph] || CROWNS['tp-c-tan'];
  const scale = crownScale(glyph, w, h);
  const y = top * scale + 3;
  return `<g class="glyph-ink">` +
    (part === 'hat' ? '' : `<rect data-part="body" data-closed="" fill="white" x="2" y="${y}" width="${Math.max(1, w - 4)}" height="${Math.max(1, h - y - 2)}" rx="${Math.min(24, w / 5, (h - y) / 4)}"/>`) +
    (part === 'body' ? '' : `<g transform="translate(${(w - sourceWidth * scale) / 2} 3) scale(${scale})">${ornamentBodies[glyph]}</g>`) +
    `</g>`;
}

// ------------------------------------------------------- sliced frames
//
// Frames are drawn from their source artwork in slices: each cell is a
// clipped viewport onto the same source, stretched into its own box.

// Containers whose whole top band (hand, face) stretches as one piece, so
// every curve across it is distorted evenly, while the frame below keeps
// fixed corners. Source units from the viewBox origin: the bottom of the top
// band, the frame's side edges, where the bottom corners end, and the height
// of the fixed bottom band.
const TWO_BAND = {
  'tp-c-kepeken': { split: 143, edges: [4.5, 134.6], corners: [26.5, 112.5], bottom: 28 },
  'tp-c-poka': { split: 78, edges: [4.5, 134.9], corners: [37.5, 102], bottom: 38 }
};

const viewBoxOf = glyph => glyphs[glyph].viewBox.split(/\s+/).map(Number);

// Every pair of neighbouring source and destination splits makes a cell.
function grid(sx, dx, sy, dy) {
  const cells = [];
  for (let y = 0; y + 1 < sy.length; y++) for (let x = 0; x + 1 < sx.length; x++) {
    cells.push({ sx: sx[x], sy: sy[y], sw: sx[x + 1] - sx[x], sh: sy[y + 1] - sy[y], dx: dx[x], dy: dy[y], dw: dx[x + 1] - dx[x], dh: dy[y + 1] - dy[y] });
  }
  return cells;
}

/** Detail scale and cells for a sliced frame in a w × h box. */
function frameLayout(glyph, w, h) {
  const [, , sw, sh] = viewBoxOf(glyph),
    two = TWO_BAND[glyph];
  if (two) {
    const { split, edges: [eL, eR], corners: [cL, cR], bottom } = two;
    const scale = Math.max(1e-6, Math.min(.72, w / sw, h / (split + bottom + 12))),
      kx = w / sw; // the top band's horizontal stretch, also used outside the frame's sides
    const x1 = eL * kx, x2 = x1 + (cL - eL) * scale,
      x4 = w - (sw - eR) * kx, x3 = x4 - (eR - cR) * scale;
    const top = split * scale;
    return {
      scale,
      sides: [x1, w - x4],
      cells: [
        // The top band in one piece.
        ...grid([0, sw], [0, w], [0, split], [0, top]),
        // Below it: fixed corners, the rest stretched, with the side edges
        // lined up with the top band's.
        ...grid([0, eL, cL, cR, eR, sw], [0, x1, x2, x3, x4, w], [split, sh - bottom, sh], [top, Math.max(top, h - bottom * scale), h])
      ]
    };
  }
  // Nine slices: fixed bands round the edges; only the centre extends.
  const [left, right, top, bottom] = bands[glyph];
  const scale = top === 0 && bottom === 0 ? Math.min(.72, w / sw, h / sh) : Math.min(.72, w / (left + right + 12), h / (top + bottom + 12));
  return {
    scale,
    sides: [0, 0],
    cells: grid([0, left, sw - right, sw], [0, left * scale, w - right * scale, w], [0, top, sh - bottom, sh], [0, top * scale, h - bottom * scale, h])
  };
}

// Neighbouring cells overlap by this much (box units), so antialiasing at
// a shared edge leaves no hairline seam, which shows on coloured fills.
const BLEED = .75;

function sliced(glyph, w, h, body) {
  const [vx, vy] = viewBoxOf(glyph);
  return '<g>' + frameLayout(glyph, w, h).cells
    .filter(c => c.sw > 0 && c.sh > 0 && c.dw > 0 && c.dh > 0)
    .map(c => {
      // Grow the cell on every side, and its source window to match.
      const bx = Math.min(BLEED, c.dw / 4), by = Math.min(BLEED, c.dh / 4),
        sx = bx * c.sw / c.dw, sy = by * c.sh / c.dh;
      return `<svg x="${c.dx - bx}" y="${c.dy - by}" width="${c.dw + 2 * bx}" height="${c.dh + 2 * by}" viewBox="${vx + c.sx - sx} ${vy + c.sy - sy} ${c.sw + 2 * sx} ${c.sh + 2 * sy}" preserveAspectRatio="none" overflow="hidden" class="glyph-ink">${body}</svg>`;
    })
    .join('') + '</g>';
}

/**
 * Where a frame's side edges are, as distances in from the box's left and
 * right. Most frames reach the box edges; kepeken's thumb overhangs.
 */
export function frameSides(glyph, w, h) {
  return glyphs[glyph] && TWO_BAND[glyph] ? frameLayout(glyph, w, h).sides : [0, 0];
}

/**
 * How far a container's hat stands out past its frame, above and to the
 * right, in a box of w × h (the hat included). The ornaments of o, tan, and
 * sama sit on top of their frame; the corner hats of lon and tawa stick out
 * at the top right. The hats of poka and kepeken are part of their frame:
 * they stand out by nothing. Used to leave hats out of a glyph's size.
 */
export function hatExtent(glyph, w, h) {
  if (CROWNS[glyph]) return [CROWNS[glyph][1] * crownScale(glyph, w, h), 0];
  const stands = HAT_STANDS[glyph];
  if (!stands || !(stands[0] || stands[1]) || !glyphs[glyph]) return [0, 0];
  const { scale } = frameLayout(glyph, w, h);
  return [stands[0] * scale, stands[1] * scale];
}

/**
 * The whole box of a container whose frame (hat left out) is bw × bh:
 * { w, h, top, right }, the box reaching `top` above and `right` beyond the
 * frame. A hat's reach depends on the box's size, so this settles it.
 */
export function withHat(glyph, bw, bh) {
  let top = 0, right = 0;
  for (let i = 0; i < 5; i++) [top, right] = hatExtent(glyph, bw + right, bh + top);
  return { w: bw + right, h: bh + top, top, right };
}

// ---------------------------------------------------------------- hats
//
// A hat is the part of a container that can sit on top of its contents:
// it is drawn again after them, opaque, so it covers what it overlaps.
// `parts` are [start, end] markers of the elements of the glyph's source
// that make up the hat; with the hat on top they are left out of the body.
// `before` and `after` add a backing and outline strokes in source units.
const HAT_SOURCES = {
  'tp-c-lon': {
    wrap: '<g fill="#FFF" stroke-miterlimit="10">',
    parts: [['<path d="M121.704', '/>'], ['<ellipse transform="rotate(-45', '/>']]
  },
  'tp-c-tawa': {
    wrap: '<g>',
    parts: [['<g> <path style="fill:#FFFFFF;;', '</g>']]
  },
  'tp-c-kepeken': {
    // The bracelet, with an opaque backing between its edges. The frame's
    // side edges pass under it and are redrawn on top.
    wrap: '<g>',
    parts: [['<path d="M132.556 75.523', '/>'], ['<path d="M90.155', '/>']],
    before: '<path data-part="f0" data-closed="" class="filler" fill="#FFF" d="M132.556 75.523C115.874 92.628 93.58 103.248 67.8 103.248C42.438 103.248 18.945 92.97 2.324 76.351L2.324 101.546C15.586 115.139 32.177 124.636 51.722 127.956L84.654 127.433C102.408 123.84 120.124 115.128 132.556 102.903Z"/>' +
      '<path data-part="f1" data-closed="" class="filler" fill="#FFF" d="M90.155 100.45c0 19.155-5.683 37.482-21.947 37.482s-21.947-18.056-21.947-37.21Z"/>',
    after: '<path fill="none" d="M2.5 76.351V101.546M132.58 75.523V102.903"/>'
  },
  'tp-c-poka': {
    // The face: the almond between the crown of the head and the chin line.
    wrap: '<g>',
    parts: [['<path d="M50.36 5.483', '</g>']],
    before: '<path data-part="f0" data-closed="" class="filler" fill="#FFF" d="M2.798 61.436c0-32.152 35.315-62.116 71.166-58.664s58.664 31.406 58.664 71.166L131.547 55.645c-14.712 5.988-37.495 9.83-63.07 9.83-26.477 0-49.963-4.118-64.598-10.473Z"/>' +
      '<path fill="none" d="M2.798 61.436c0-32.152 35.315-62.116 71.166-58.664s58.664 31.406 58.664 71.166"/>'
  }
};

// The hat cut out of each source, and the body that remains without it.
const hats = {};
const HAT_STANDS = {};
/** The bounding box of every shape in some markup, or null. */
function markupBounds(markup) {
  let all = null;
  for (const m of markup.matchAll(/<(path|ellipse|circle|rect|polygon|polyline|line)\b([^>]*)>/g)) {
    const b = bounds(m[1], m[2]);
    if (b) all = all ? [Math.min(all[0], b[0]), Math.min(all[1], b[1]), Math.max(all[2], b[2]), Math.max(all[3], b[3])] : b;
  }
  return all;
}
for (const [glyph, spec] of Object.entries(HAT_SOURCES)) {
  let body = bodies[glyph],
    hat = '';
  for (const [start, end] of spec.parts) {
    // Markers ignore how the source happens to space or break its lines.
    // ...and the part numbers added to every shape.
    const marker = new RegExp(start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*')
      .replace(/<(path|ellipse|circle|rect|polygon|polyline|line)\\s\*/g, '<$1\\s*(?:data-[\\w-]+="[^"]*"\\s*)*')),
      from = body.search(marker),
      to = from < 0 ? -1 : body.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`Hat of ${glyph} not found in its artwork`);
    // A part ending in a closing tag takes everything up to it; one that
    // closes the group it sits in stops before that tag.
    const stop = end === '</g>' && start.startsWith('<path') ? to : to + end.length;
    hat += body.slice(from, stop);
    body = body.slice(0, from) + body.slice(stop);
  }
  hats[glyph] = { body, hat: `${spec.wrap}${spec.before || ''}${hat}${spec.after || ''}</g>` };
  // How far the hat stands out past the frame's top and right edges, in
  // source units: the part of the hat's reach that the bare frame lacks.
  const frame = markupBounds(body), reach = markupBounds(hat);
  HAT_STANDS[glyph] = frame && reach ? [Math.max(0, frame[1] - reach[1]), Math.max(0, reach[2] - frame[2])] : [0, 0];
}

// Underlays go in last, so the hat markers above match the source shapes.
for (const key of Object.keys(bodies)) bodies[key] = underlay(bodies[key]);
for (const key of Object.keys(ornamentBodies)) ornamentBodies[key] = underlay(ornamentBodies[key]);
for (const hat of Object.values(hats)) Object.assign(hat, { body: underlay(hat.body), hat: underlay(hat.hat) });

/** Containers whose hat can sit on top of their contents. */
export const hatted = new Set([...Object.keys(hats), 'tp-c-o', 'tp-c-tan']);

// The "e" container: a box with four fingers down its right-hand side.
function objectContainer(w, h) {
  const s = Math.min(1, w / 120, h / 110),
    left = 3,
    right = w - 23 * s,
    bottom = h - 3;
  const r = 22 * s,
    fingerWidth = 19 * s,
    step = (h - 33 * s) / 4.4,
    fingerHeight = step * .7;
  const fingers = [0, 1, 2, 3].map(i => {
    const y = 30 * s + i * step;
    return `<path data-part="e${i}" data-closed="" d="M${right - 5 * s} ${y} h${fingerWidth / 2} c${fingerWidth} 0 ${fingerWidth} ${fingerHeight * 2} 0 ${fingerHeight * 2} h${-fingerWidth / 2} Z"/>`;
  }).join('');
  return `<g class="glyph-ink" fill="white">${fingers}` +
    `<path data-part="e4" data-closed="" d="M${left + r} 3 H${w - 15 * s} Q${w - 3} 3 ${w - 3} ${15 * s} V${26 * s} C${w - 3} ${38 * s} ${right} ${41 * s} ${right} ${52 * s} V${bottom - r} Q${right} ${bottom} ${right - r} ${bottom} H${left + r} Q${left} ${bottom} ${left} ${bottom - r} V${3 + r} Q${left} 3 ${left + r} 3 Z"/>` +
    `</g>`;
}

/**
 * la as a container, after Gabel's contract (the top of its third column):
 * a rounded frame around the context, whose floor is the la band, a strip
 * with half-round teeth hanging from it and a lobe at each end. The teeth
 * keep their size; wider frames get more of them.
 */
const laScale = (w, h) => Math.max(0, Math.min(1, w / 150, h / 90));
function contextContainer(w, h) {
  const k = .9 * laScale(w, h),
    lobeX = 23.4 * k, lobeY = 26 * k, depth = 20 * k,
    edge = h - 2 - lobeY,                       // the frame's floor
    corner = Math.min(33 * k, (edge - 2) / 2, w / 4),
    left = 2, right = w - 2;
  // The strip runs between the lobes, under the floor; the teeth hang in it.
  const inner = right - left - 4 * lobeX,
    pitch = 40.7 * k,
    count = Math.max(1, Math.round(inner / pitch)),
    toothX = Math.min(14.5 * k, inner / count / 2 * .8), toothY = 13 * k,
    teeth = Array.from({ length: count }, (_, i) => {
      const cx = left + 2 * lobeX + inner / count * (i + .5);
      return `<path data-part="t${i}" d="M${cx - toothX} ${edge + .5}a${toothX} ${toothY} 0 0 0 ${2 * toothX} 0"/>`;
    }).join('');
  return `<g class="glyph-ink" fill="white">` +
    `<path data-part="bar" data-closed="" d="M${left + lobeX} ${edge - depth}H${right - lobeX}V${edge + depth - 4 * k}q0 ${4 * k} ${-4 * k} ${4 * k}H${left + lobeX + 4 * k}q${-4 * k} 0 ${-4 * k} ${-4 * k}Z"/>` +
    teeth +
    `<path data-part="body" data-closed="" d="M${left} ${edge}a${lobeX} ${lobeY} 0 0 0 ${2 * lobeX} 0H${right - 2 * lobeX}a${lobeX} ${lobeY} 0 0 0 ${2 * lobeX} 0V${2 + corner}A${corner} ${corner} 0 0 0 ${right - corner} 2H${left + corner}A${corner} ${corner} 0 0 0 ${left} ${2 + corner}Z"/>` +
    `</g>`;
}

/**
 * How large a frame's fixed details (corners, ornaments) are drawn in a
 * w × h box, from 0 to 1: they shrink when the box is too small for them.
 */
export function detailFactor(glyph, w, h) {
  if (ornaments[glyph]) {
    const sourceWidth = glyph === 'tp-c-o' ? 273 : 134;
    return Math.max(0, Math.min(.72, (w - 8) / sourceWidth, (h - 12) / 100)) / .72;
  }
  if (glyph === 'tp-c-e') return Math.max(0, Math.min(1, w / 120, h / 110));
  if (glyph === 'tp-c-la') return laScale(w, h);
  const cap = bands[glyph];
  if (!cap || cap[2] === 0 && cap[3] === 0) return 1;
  return Math.max(0, frameLayout(glyph, w, h).scale) / .72;
}

// Markup for one glyph drawn into a w × h box whose origin is 0,0.
// `detail` scales a frame's fixed details (1 suits boxes a few hundred
// units across); the box itself stays w × h. With `hatOnTop`, a hatted
// container leaves its hat out, for hatMarkup to draw over its contents.
// `fills` colours numbered parts.
export function glyphMarkup(glyph, w, h, detail = 1, hatOnTop = false, fills = null) {
  if (fills) return paint(glyphMarkup(glyph, w, h, detail, hatOnTop), fills);
  if (glyph === 'group') return ''; // a typed utterance: only its contents show
  if (detail !== 1) return `<g transform="scale(${detail})">${glyphMarkup(glyph, w / detail, h / detail, 1, hatOnTop)}</g>`;
  if (hatOnTop && ornaments[glyph] && hatted.has(glyph)) return crownContainer(glyph, w, h, 'body');
  if (hatOnTop && hats[glyph]) return sliced(glyph, w, h, hats[glyph].body);
  if (glyph === 'tp-c-la') return contextContainer(w, h);
  if (ornaments[glyph]) return crownContainer(glyph, w, h);
  if (glyph === 'tp-c-e') return objectContainer(w, h);
  if (glyph === 'capsule') return `<rect data-part="c" data-closed="" x="2" y="2" width="${Math.max(1, w - 4)}" height="${Math.max(1, h - 4)}" rx="${Math.min(28, w / 3, h / 3)}" fill="white" stroke="currentColor" stroke-width="2"/>`;
  const source = glyphs[glyph];
  if (!source) return '';
  // Ordinary glyphs stretch freely in both directions.
  if (!bands[glyph]) return `<svg width="${w}" height="${h}" viewBox="${source.viewBox}" preserveAspectRatio="none" class="glyph-ink">${bodies[glyph]}</svg>`;
  return sliced(glyph, w, h, bodies[glyph]);
}

/** Markup for a hatted container's hat alone, placed as glyphMarkup places it. */
export function hatMarkup(glyph, w, h, detail = 1, fills = null) {
  if (fills) return paint(hatMarkup(glyph, w, h, detail), fills);
  if (!hatted.has(glyph)) return '';
  if (detail !== 1) return `<g transform="scale(${detail})">${hatMarkup(glyph, w / detail, h / detail)}</g>`;
  if (ornaments[glyph]) return crownContainer(glyph, w, h, 'hat');
  return sliced(glyph, w, h, hats[glyph].hat);
}

/**
 * The parts of a glyph a fill would show on: closed shapes (hollow ones
 * through their underlays) and filled open ones. Lines are left out.
 */
export function paintableParts(glyph) {
  const markup = glyphMarkup(glyph, 300, 300) + hatMarkup(glyph, 300, 300), parts = new Set();
  // Fills are inherited from enclosing groups; SVG's default is black.
  const fills = ['#000'];
  for (const [, closing, tag, attrs, selfClosing] of markup.matchAll(/<(\/?)(\w+)\b([^>]*?)(\/?)>/g)) {
    const own = (attrs.match(/\sfill="([^"]*)"/) || [])[1];
    if (tag === 'g' || tag === 'svg') {
      if (closing) fills.length > 1 && fills.pop();
      else if (!selfClosing) fills.push(own ?? fills[fills.length - 1]);
      continue;
    }
    const part = (attrs.match(/data-part="([\w-]+)"/) || [])[1];
    if (part != null && !closing && (/data-closed/.test(attrs) || (own ?? fills[fills.length - 1]) !== 'none')) parts.add(part);
  }
  return [...parts];
}

/**
 * Draw into a w × h box turned `turn` quarter turns clockwise: `draw(w, h)`
 * draws the glyph upright, given the size it has before turning.
 */
export function turned(draw, w, h, turn = 0) {
  const t = ((turn || 0) % 4 + 4) % 4;
  if (!t) return draw(w, h);
  const at = t === 1 ? `translate(${w} 0) rotate(90)` : t === 2 ? `translate(${w} ${h}) rotate(180)` : `translate(0 ${h}) rotate(270)`;
  return `<g transform="${at}">${t % 2 ? draw(h, w) : draw(w, h)}</g>`;
}

/** Whether a node's hat is drawn on top of its contents (the default). */
export const hatOnTop = node => hatted.has(node.glyph) && !node.hatBehind;

// Markup for a whole composition, nested the same way as the document:
// each node's group holds its own glyph, then its children, then its hat.
export function artworkMarkup(nodes, parentId = null) {
  return nodes.filter(n => n.parentId === parentId).map(n => {
    const b = worldBox(nodes, n.id),
      top = hatOnTop(n),
      at = `transform="translate(${b.x} ${b.y})"`;
    return `<g><g ${at}>${dither(turned((w, h) => glyphMarkup(n.glyph, w, h, n.s, top, n.fills), b.w, b.h, n.turn), b.x, b.y)}</g>${artworkMarkup(nodes, n.id)}` +
      (top ? `<g ${at}>${dither(turned((w, h) => hatMarkup(n.glyph, w, h, n.s, n.fills), b.w, b.h, n.turn), b.x, b.y)}</g>` : '') + '</g>';
  }).join('');
}

// ------------------------------------------------------------ reading aid

/**
 * The word a glyph spells, in Latin letters, or null for glyphs that are not
 * words (frames like the cartouche, punctuation footers, the utterance box).
 */
export function captionText(glyph) {
  const info = glyphInfo(glyph);
  if (!info || glyph === 'group' || glyph === 'capsule' || glyph === 'tp-c-cartouche') return null;
  if (info.kind === 'footer' && info.name !== 'la') return null;
  return info.name;
}

/**
 * Where a node's reading-aid caption goes: 'above', 'below', or null.
 * A caption set on an utterance applies to every glyph in it; a glyph's own
 * setting wins, and 'none' turns it off for that glyph alone.
 */
export function captionPlace(nodes, node) {
  for (let n = node; n; n = n.parentId && nodes.find(p => p.id === n.parentId)) {
    if (n.caption && (n === node || n.glyph === 'group')) return n.caption === 'none' ? null : n.caption;
  }
  return null;
}

/**
 * Small Latin letters under (or over) each captioned glyph, haloed in white
 * so they stay legible over the drawing. Drawn after all the artwork.
 */
export function captionMarkup(nodes) {
  // Every caption in one utterance is the same size, from its median glyph.
  const sizes = new Map();
  const sizeIn = group => {
    if (!sizes.has(group.id)) {
      const sides = nodes.filter(n => n.kind === 'word' || n.kind === 'syllable').filter(n => {
        for (let p = n; p; p = p.parentId && nodes.find(q => q.id === p.parentId)) if (p === group) return true;
        return false;
      }).map(n => worldBox(nodes, n.id)).filter(Boolean).map(b => Math.sqrt(b.w * b.h)).sort((a, b) => a - b);
      sizes.set(group.id, sides.length ? sides[sides.length >> 1] : null);
    }
    return sizes.get(group.id);
  };
  return nodes.map(n => {
    const place = captionPlace(nodes, n), text = place && captionText(n.glyph);
    if (!text) return '';
    const b = worldBox(nodes, n.id);
    if (!b) return '';
    let group = null;
    for (let p = n; p && !group; p = p.parentId && nodes.find(q => q.id === p.parentId)) if (p.glyph === 'group') group = p;
    const side = (group && sizeIn(group)) || Math.sqrt(b.w * b.h),
      size = Math.max(6, Math.min(40, side * .17)),
      y = place === 'above' ? b.y - size * .3 : b.y + b.h + size * .95,
      // A container's word sits at its left corner, clear of the words inside.
      at = n.kind === 'container' ? `x="${b.x + size * .5}" text-anchor="start"` : `x="${b.x + b.w / 2}"`;
    return `<text ${at} y="${y}" font-size="${size.toFixed(2)}" stroke-width="${(size * .22).toFixed(2)}">${escapeXml(text)}</text>`;
  }).join('');
}
export const CAPTION_STYLE = 'font-family="Helvetica,Arial,sans-serif" text-anchor="middle" fill="#272d26" stroke="white" stroke-linejoin="round" paint-order="stroke" pointer-events="none"';

export const PAGE = {
  width: 840,
  height: 1000
};
export const clone = value => structuredClone(value);
export const pageSize = doc => doc.page || { ...PAGE };

const COLOUR = /^#[0-9a-fA-F]{6}$/;
// Paint-bucket fills: { part: '#rrggbb' }, keyed by the artwork's part numbers.
function cleanFills(fills) {
  if (!fills || typeof fills !== 'object' || Array.isArray(fills)) return null;
  const entries = Object.entries(fills).filter(([part, colour]) => /^[a-z]{0,4}\d{0,4}$/.test(part) && part && (COLOUR.test(colour) || /^dither:(?:\d|1[0-6])$/.test(colour))).slice(0, 500);
  return entries.length ? Object.fromEntries(entries) : null;
}

// Positive direction moves toward the front of the paint order.
export function moveLayer(nodes, id, direction) {
  const node = nodes.find(n => n.id === id);
  if (!node) return nodes;
  const siblings = nodes.filter(n => n.parentId === node.parentId);
  const adjacent = siblings[siblings.indexOf(node) + direction];
  if (!adjacent) return nodes;
  const result = [...nodes], a = nodes.indexOf(node), b = nodes.indexOf(adjacent);
  [result[a], result[b]] = [result[b], result[a]];
  return result;
}

export function freeChildren(nodes, id) {
  const container = nodes.find(n => n.id === id);
  if (!container) return nodes;
  const children = nodes.filter(n => n.parentId === id);
  let result = nodes;
  for (const child of children) result = reparent(result, child.id, container.parentId);
  const ids = new Set(children.map(n => n.id));
  const freed = result.filter(n => ids.has(n.id));
  result = result.filter(n => !ids.has(n.id));
  result.splice(result.findIndex(n => n.id === id) + 1, 0, ...freed);
  return result;
}

export function fitPage(doc, margin = 32) {
  if (!doc.nodes.length) return doc;
  const boxes = doc.nodes.map(n => worldBox(doc.nodes, n.id));
  const left = Math.min(...boxes.map(b => b.x)), top = Math.min(...boxes.map(b => b.y));
  const right = Math.max(...boxes.map(b => b.x + b.w)), bottom = Math.max(...boxes.map(b => b.y + b.h));
  const width = Math.max(64, Math.ceil(right - left + margin * 2)), height = Math.max(64, Math.ceil(bottom - top + margin * 2));
  if (width > 10000 || height > 10000) throw new Error('Artwork exceeds the 10,000-unit page limit. Move the distant glyphs closer first.');
  return { ...doc, page: { width, height }, nodes: doc.nodes.map(n => n.parentId ? n : { ...n, x: n.x + margin - left, y: n.y + margin - top }) };
}
/**
 * A node's box in page units, given its parent's (or null at the top level).
 * A node with a locked shape (`ar`, its width ÷ height) keeps that shape
 * however its ancestors are stretched: it takes the largest box of that
 * shape that fits, centred, in the box it would otherwise fill.
 */
export function boxFromParent(n, p) {
  const b = p ? { x: p.x + n.x * p.w, y: p.y + n.y * p.h, w: n.w * p.w, h: n.h * p.h } : { x: n.x, y: n.y, w: n.w, h: n.h };
  if (!n.ar) return b;
  const w = Math.min(b.w, b.h * n.ar),
    h = w / n.ar;
  return { x: b.x + (b.w - w) / 2, y: b.y + (b.h - h) / 2, w, h };
}
export function worldBox(nodes, id, seen = new Set()) {
  const n = nodes.find(n => n.id === id);
  if (!n || seen.has(id)) return null;
  if (!n.parentId) return boxFromParent(n, null);
  seen.add(id);
  const p = worldBox(nodes, n.parentId, seen);
  return p && boxFromParent(n, p);
}
/**
 * Lock or unlock a node's proportions. Locked, it resizes in proportion and
 * keeps its current shape when a container around it is stretched.
 * The drawing does not move either way.
 */
export function setLocked(nodes, id, locked) {
  const box = worldBox(nodes, id);
  if (!box) return nodes;
  const next = nodes.map(n => {
    if (n.id !== id) return n;
    const { ar, ...rest } = n;
    return locked ? { ...rest, locked: true, ar: box.w / box.h } : { ...rest, locked: false };
  });
  return setWorldBox(next, id, box);
}
export function descendants(nodes, id) {
  const result = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodes) if (result.has(n.parentId) && !result.has(n.id)) {
      result.add(n.id);
      changed = true;
    }
  }
  return result;
}
export function setWorldBox(nodes, id, box) {
  const node = nodes.find(n => n.id === id);
  if (!node) return nodes;
  const p = node.parentId && worldBox(nodes, node.parentId);
  const coordinates = p ? {
    x: (box.x - p.x) / p.w,
    y: (box.y - p.y) / p.h,
    w: box.w / p.w,
    h: box.h / p.h
  } : box;
  return nodes.map(n => n.id === id ? {
    ...n,
    ...coordinates
  } : n);
}
export function reparent(nodes, id, parentId) {
  if (descendants(nodes, id).has(parentId)) return nodes;
  if (parentId && !nodes.some(n => n.id === parentId && n.kind === 'container')) return nodes;
  const box = worldBox(nodes, id);
  if (!box) return nodes;
  return setWorldBox(nodes.map(n => n.id === id ? {
    ...n,
    parentId
  } : n), id, box);
}
export function removeNode(nodes, id) {
  const ids = descendants(nodes, id);
  return nodes.filter(n => !ids.has(n.id));
}
export function duplicateNode(nodes, id, makeId = () => crypto.randomUUID()) {
  const ids = descendants(nodes, id),
    mapping = new Map([...ids].map(i => [i, makeId()]));
  const copies = nodes.filter(n => ids.has(n.id)).map(n => ({
    ...n,
    id: mapping.get(n.id),
    parentId: mapping.get(n.parentId) || n.parentId
  }));
  const newId = mapping.get(id),
    box = worldBox(nodes, id);
  return {
    nodes: setWorldBox([...nodes, ...copies], newId, {
      ...box,
      x: box.x + 20,
      y: box.y + 20
    }),
    id: newId
  };
}
export function validateDocument(value, catalog) {
  if (value?.format !== 'sitelen-studio' || value.version !== 1 || !Array.isArray(value.nodes) || value.nodes.length > 2000) throw new Error('Choose a Sitelen Studio document (.sitelen.json).');
  const page = pageSize(value);
  if (![page.width, page.height].every(v => Number.isFinite(v) && v >= 64 && v <= 10000)) throw new Error('Page dimensions must be between 64 and 10,000.');
  const ids = new Set();
  const nodes = value.nodes.map(n => {
    if (typeof n.id !== 'string' || !n.id || ids.has(n.id) || !catalog.some(g => g.key === n.glyph && g.kind === n.kind)) throw new Error('This document contains an invalid glyph or duplicate ID.');
    ids.add(n.id);
    if (![n.x, n.y, n.w, n.h].every(v => Number.isFinite(v) && Math.abs(v) <= 1e6) || n.w <= 0 || n.h <= 0) throw new Error('This document contains invalid dimensions.');
    return {
      id: n.id,
      glyph: n.glyph,
      kind: n.kind,
      x: n.x,
      y: n.y,
      w: n.w,
      h: n.h,
      parentId: n.parentId || null,
      locked: !!n.locked,
      ...(n.locked && Number.isFinite(n.ar) && n.ar > 1e-4 && n.ar < 1e4 ? { ar: n.ar } : {}),
      // A container's hat is drawn over its contents unless this is set.
      ...(n.hatBehind ? { hatBehind: true } : {}),
      // Quarter turns clockwise, 1–3.
      ...([1, 2, 3].includes(n.turn) ? { turn: n.turn } : {}),
      // Reading aid: the word in small Latin letters above or below.
      ...(['above', 'below', 'none'].includes(n.caption) ? { caption: n.caption } : {}),
      ...(cleanFills(n.fills) ? { fills: cleanFills(n.fills) } : {}),
      // Frame detail scale, set on glyphs drawn from typed text.
      ...(Number.isFinite(n.s) && n.s > 0 && n.s <= 1000 ? { s: n.s } : {}),
      // A typed utterance remembers its text and width so it can be redrawn.
      ...(n.glyph === 'group' ? {
        text: typeof n.text === 'string' ? n.text.slice(0, 5000) : '',
        cols: Number.isFinite(n.cols) && n.cols >= 1 && n.cols <= 100 ? n.cols : 4,
        fit: !!n.fit,
        // Utterances from before spacing was adjustable were drawn at 8.
        gap: Number.isFinite(n.gap) && n.gap >= -100 && n.gap <= 100 ? n.gap : 8,
        lock: !!n.lock,
        hats: n.hats !== false,
        // Congruent layout came later: an utterance saved without it was laid out the old way.
        congruent: n.congruent === true,
        ...(n.expand ? { expand: true } : {}),
        ...(n.ragged ? { ragged: true } : {}),
        ...(Number.isInteger(n.stacks) && n.stacks > 1 && n.stacks <= 20 ? { stacks: n.stacks } : {})
      } : {})
    };
  });
  for (const n of nodes) {
    if (n.parentId && !nodes.some(p => p.id === n.parentId && p.kind === 'container')) throw new Error('This document has a missing container.');
    const box = worldBox(nodes, n.id);
    if (!box || !Object.values(box).every(Number.isFinite) || box.w < .01 || box.h < .01 || box.w > 1e6 || box.h > 1e6) throw new Error('This document has invalid nesting or dimensions.');
  }
  return {
    title: typeof value.title === 'string' ? value.title.slice(0, 120) : 'Untitled composition',
    page: { width: page.width, height: page.height },
    ...(COLOUR.test(value.background) ? { background: value.background } : {}),
    nodes
  };
}
export function initialDocument() {
  // A title study, not a transcription of Gabel's full contract.
  return {
    title: 'lipu lawa pi esun kama',
    page: { ...PAGE },
    nodes: [{
      id: 'lipu',
      glyph: 'tp-wg-lipu',
      kind: 'word',
      x: 175,
      y: 140,
      w: 205,
      h: 205,
      parentId: null
    }, {
      id: 'lawa',
      glyph: 'tp-wg-lawa',
      kind: 'word',
      x: 395,
      y: 140,
      w: 230,
      h: 205,
      parentId: null
    }, {
      id: 'pi',
      glyph: 'tp-c-pi',
      kind: 'container',
      x: 175,
      y: 350,
      w: 450,
      h: 260,
      parentId: null
    }, {
      id: 'esun',
      glyph: 'tp-wg-esun',
      kind: 'word',
      x: .10,
      y: .10,
      w: .36,
      h: .69,
      parentId: 'pi'
    }, {
      id: 'kama',
      glyph: 'tp-wg-kama',
      kind: 'word',
      x: .51,
      y: .15,
      w: .39,
      h: .60,
      parentId: 'pi'
    }, {
      id: 'banner',
      glyph: 'tp-wg-banner',
      kind: 'footer',
      x: 155,
      y: 620,
      w: 490,
      h: 63,
      parentId: null
    }]
  };
}

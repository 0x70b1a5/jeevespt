import glyphs from './glyphs.mjs';
const footerNames = ['banner', 'colon', 'comma', 'exclamation', 'period', 'question', 'la'];
export const catalog = Object.keys(glyphs).map(key => {
  const name = key.replace(/^tp-(wg|c|syl)-/, '');
  const kind = key.startsWith('tp-c-') ? 'container' : key.startsWith('tp-syl-') ? 'syllable' : footerNames.includes(name) ? 'footer' : 'word';
  return {
    key,
    name: name === 'banner' ? 'ribbon' : name,
    kind
  };
}).concat({
  key: 'capsule',
  name: 'capsule',
  kind: 'container'
}, {
  key: 'tp-c-la',
  name: 'la',
  kind: 'container'
}, {
  // An invisible container holding one typed utterance (see utterance.js).
  key: 'group',
  name: 'utterance',
  kind: 'container'
});
export const glyphInfo = key => catalog.find(g => g.key === key);
// Keep older files readable, but omit these words from new compositions.
const omittedWords = new Set(['epiku', 'jasima', 'kijetesantakalu', 'lanpan', 'meso', 'n', 'kokosila', 'misikeke', 'tonsi']);
export const paletteCatalog = catalog.filter(g => g.key !== 'group' && !(g.kind === 'word' && omittedWords.has(g.name)));
export { glyphs };
// Source-space fixed bands: left, right, top, bottom. Only the center extends.
export const bands = {
  'tp-c-cartouche': [42, 42, 42, 38],
  'tp-c-e': [35, 53, 35, 35],
  'tp-c-kepeken': [108, 40, 143, 34],
  'tp-c-li': [35, 35, 35, 35],
  'tp-c-lon': [40, 78, 78, 35],
  'tp-c-o': [106, 108, 100, 40],
  'tp-c-pi': [49, 38, 38, 47],
  'tp-c-poka': [85, 52, 76, 38],
  'tp-c-sama': [102, 34, 65, 38],
  'tp-c-tan': [100, 36, 91, 38],
  'tp-c-tawa': [40, 95, 98, 38],
  'tp-wg-banner': [57, 57, 0, 0],
  'tp-wg-colon': [32, 32, 0, 0],
  'tp-wg-comma': [32, 32, 0, 0],
  'tp-wg-exclamation': [38, 38, 0, 0],
  'tp-wg-period': [16, 16, 0, 0],
  'tp-wg-question': [38, 38, 0, 0],
  'tp-wg-la': [53, 53, 0, 0]
};
export function defaultSize(item) {
  if (item.key === 'capsule' || item.key === 'tp-c-la' || item.key === 'group') return {
    w: 240,
    h: 200
  };
  const [,, w, h] = glyphs[item.key].viewBox.split(/\s+/).map(Number);
  const width = item.kind === 'container' ? 240 : item.kind === 'footer' ? 300 : 110;
  return {
    w: width,
    h: item.kind === 'container' ? Math.max(190, Math.min(280, width * h / w)) : width * h / w
  };
}

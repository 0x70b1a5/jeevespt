// Saving editable documents and exporting standalone SVG / PNG artwork.
import { artworkMarkup, captionMarkup, CAPTION_STYLE, escapeXml } from './art.mjs';
import { pageSize } from './model.mjs';

const ink = '.glyph-ink ellipse,.glyph-ink polygon,.glyph-ink polyline,.glyph-ink rect,.glyph-ink circle,.glyph-ink line,.glyph-ink path{stroke:#272d26!important;stroke-width:2!important;vector-effect:non-scaling-stroke;stroke-linecap:round;stroke-linejoin:round}.glyph-ink .filler{stroke:none!important}.glyph-ink .halo{stroke:#fff!important;stroke-width:6!important;fill:none!important}';
const credit = 'Composed with Sitelen Studio. Sitelen sitelen by Jonathan Gabel; vector glyphs based on jan Same and Olaf Janssen. https://github.com/olafjanssen/sitelen-sitelen-renderer';

function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function fileName(doc) {
  return (doc.title.trim() || 'sitelen').replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 100) || 'sitelen';
}

export function saveDocument(doc) {
  download(new Blob([JSON.stringify({
    format: 'sitelen-studio',
    version: 1,
    ...doc
  }, null, 2)], {
    type: 'application/json'
  }), `${fileName(doc)}.sitelen.json`);
}

// A self-contained SVG: no editor controls and no external references.
export function svgMarkup(doc) {
  const { width, height } = pageSize(doc);
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" color="#272d26">` +
    `<title>${escapeXml(doc.title)}</title><desc>${credit}</desc><style>${ink}</style>` +
    `<rect width="${width}" height="${height}" fill="${doc.background || 'white'}"/>` +
    artworkMarkup(doc.nodes) +
    `<g ${CAPTION_STYLE}>${captionMarkup(doc.nodes)}</g>` +
    '</svg>';
}

export async function exportArtwork(doc, type) {
  const page = pageSize(doc);
  const svg = new Blob([svgMarkup(doc)], {
    type: 'image/svg+xml'
  });
  if (type === 'svg') {
    download(svg, `${fileName(doc)}.svg`);
    return;
  }
  const url = URL.createObjectURL(svg);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    // Normally 2×, reduced for large pages to stay within 16 megapixels.
    const scale = Math.min(2, Math.sqrt(16000000 / (page.width * page.height)));
    canvas.width = Math.round(page.width * scale);
    canvas.height = Math.round(page.height * scale);
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('PNG export failed');
    download(png, `${fileName(doc)}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

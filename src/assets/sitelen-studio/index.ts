// Sitelen Studio renderer, vendored from /root/project-sitelen (GitHub 0x70b1a5/project-sitelen)
// at commit 638d251331f969ffb3b83a66d56bd90542c0770f. The .mjs files beside this one are unmodified
// copies of that repo's src/*.js, renamed to .mjs so Node loads them as ES modules (only their relative import specifiers changed); GLYPH-LICENSE covers the glyph artwork.
//
// Renders toki pona text exactly as Sitelen Studio does when you type it onto a fresh page:
// parse -> fit (Auto: the width and column count that draw it largest) -> groupNodes -> svgMarkup,
// on the default 840x1000 page with the Studio's default look.
import path from 'path';
import { pathToFileURL } from 'url';
import sharp from 'sharp';

// The Studio modules are ES modules; jeevespt is CommonJS run by ts-node, which would turn a
// plain `await import()` into `require()`. Hide the import from TypeScript so it stays native.
const dynImport = new Function('p', 'return import(p)') as (p: string) => Promise<any>;

let studioPromise: Promise<any> | null = null;
function loadStudio(): Promise<any> {
    if (!studioPromise) {
        const url = (file: string) => pathToFileURL(path.join(__dirname, file)).href;
        studioPromise = Promise.all([
            dynImport(url('utterance.mjs')),
            dynImport(url('export.mjs')),
            dynImport(url('model.mjs'))
        ]).then(([utterance, exportMod, model]) => ({ utterance, exportMod, model }));
    }
    return studioPromise;
}

export interface SitelenRender {
    svg: string;
    /** Words in the text that the Studio could not draw (skipped). */
    unknown: string[];
}

/** SVG of `text`, identical to what Sitelen Studio draws for it on a fresh page. */
export async function renderSitelenSvg(text: string): Promise<SitelenRender> {
    const { utterance, exportMod, model } = await loadStudio();
    const parsed = utterance.parse(text);
    if (!parsed.sentences.length) {
        throw new Error(parsed.unknown.length
            ? `Nothing to draw. Not drawn: ${parsed.unknown.join(', ')}.`
            : 'Nothing to draw.');
    }
    const page = { ...model.PAGE };
    const margin = Math.min(32, page.width / 8, page.height / 8);
    const area = { x: margin, y: margin, w: page.width - margin * 2, h: page.height - margin * 2 };
    const { columns, scale, layout: result } = utterance.fit(parsed, area.w, area.h, {});
    const world = {
        x: area.x + (area.w - result.w * scale) / 2,
        y: area.y + (area.h - result.h * scale) / 2,
        w: result.w * scale,
        h: result.h * scale
    };
    const group = {
        id: 'g', glyph: 'group', kind: 'container', parentId: null, ...world,
        locked: false, text, cols: columns, fit: true
    };
    const nodes = utterance.groupNodes(group, result, scale);
    const svg: string = exportMod.svgMarkup({ nodes, title: '', page });
    return { svg, unknown: parsed.unknown };
}

/** PNG of `text` at the Studio page size (840x1000). */
export async function renderSitelenPng(text: string): Promise<Buffer> {
    const { svg } = await renderSitelenSvg(text);
    return sharp(Buffer.from(svg), { density: 72 }).png().toBuffer();
}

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

/**
 * Layout settings, named as in the Studio's control bar and mapped to the Studio's layout options:
 *   width         -> cols    (Width slider, in word-widths; setting it turns Auto off)
 *   columns       -> stacks  (Columns slider: how many columns the sentences flow into)
 *   spacing       -> gap     (Spacing slider, -16..24, default 4)
 *   lock_shapes   -> lock    (Lock shapes)
 *   expand        -> expand  (Expand)
 *   straight_edges-> !ragged (Straight edges on = ragged off)
 *   hats_on_top   -> hats    (Hats on top)
 *   congruent     -> congruent (Congruent: glyphs in a row come out the same size, hats left out of sizes)
 * Any field left out gets the default below (computed from the glyph count for width and columns).
 */
export interface SitelenOptions {
    width?: number;
    columns?: number;
    spacing?: number;
    lock_shapes?: boolean;
    expand?: boolean;
    straight_edges?: boolean;
    hats_on_top?: boolean;
    congruent?: boolean;
}

/** The settings actually used for a render, after defaults, plus the glyph count they came from. */
export interface ResolvedSitelenOptions {
    width: number;
    columns: number;
    spacing: number;
    lock_shapes: boolean;
    expand: boolean;
    straight_edges: boolean;
    hats_on_top: boolean;
    congruent: boolean;
    glyphs: number;
}

/** Defaults fixed by the user: spacing 4, lock shapes off, expand / straight edges / hats on top on. */
export const SITELEN_FIXED_DEFAULTS = { spacing: 4, lock_shapes: false, expand: true, straight_edges: true, hats_on_top: true, congruent: true };

/**
 * Computed defaults from the number of drawn glyphs n:
 *   width   = max(1, floor(sqrt(n)))
 *   columns = max(1, floor(floor(sqrt(n)) / 4))
 * (both rounded down, as the user asked, and never below 1).
 */
export function defaultWidthAndColumns(glyphs: number): { width: number; columns: number } {
    const root = Math.floor(Math.sqrt(Math.max(0, glyphs)));
    return { width: Math.max(1, root), columns: Math.max(1, Math.floor(root / 4)) };
}

/**
 * Drawn glyphs: every glyph the Studio places for the text (layout items), including container
 * syllables and plain words, but not the end-of-sentence punctuation band and not any glyph that
 * contains another glyph (container frames, the la frame, capsules, cartouche frames). The count is the same
 * whatever the layout settings are.
 */
function countGlyphs(result: any): number {
    // Not counted (though still drawn): end-of-sentence punctuation bands (. ! ? : ,), and any glyph
    // that contains another glyph (container frames, the la frame, capsules, cartouche frames).
    const items: any[] = result.items;
    const parents = new Set(items.map(item => item.parent).filter((p: number) => p >= 0));
    return items.filter((item, i) => item.kind !== 'footer' && !parents.has(i)).length;
}

/** SVG of `text` with the given layout settings (defaults for anything left out). */
export async function renderSitelenSvg(text: string, opts: SitelenOptions = {}): Promise<SitelenRender & { options: ResolvedSitelenOptions }> {
    const { utterance, exportMod, model } = await loadStudio();
    const parsed = utterance.parse(text);
    if (!parsed.sentences.length) {
        throw new Error(parsed.unknown.length
            ? `Nothing to draw. Not drawn: ${parsed.unknown.join(', ')}.`
            : 'Nothing to draw.');
    }

    const glyphs = countGlyphs(utterance.layout(parsed, 1, {}));
    const defaults = defaultWidthAndColumns(glyphs);
    const used: ResolvedSitelenOptions = {
        width: opts.width ?? defaults.width,
        columns: opts.columns ?? defaults.columns,
        spacing: opts.spacing ?? SITELEN_FIXED_DEFAULTS.spacing,
        lock_shapes: opts.lock_shapes ?? SITELEN_FIXED_DEFAULTS.lock_shapes,
        expand: opts.expand ?? SITELEN_FIXED_DEFAULTS.expand,
        straight_edges: opts.straight_edges ?? SITELEN_FIXED_DEFAULTS.straight_edges,
        hats_on_top: opts.hats_on_top ?? SITELEN_FIXED_DEFAULTS.hats_on_top,
        congruent: opts.congruent ?? SITELEN_FIXED_DEFAULTS.congruent,
        glyphs
    };
    // Keep within the Studio's slider ranges: Width 1.., Columns 1.., Spacing -16..24.
    used.width = Math.max(1, used.width);
    used.columns = Math.max(1, Math.round(used.columns));
    used.spacing = Math.min(24, Math.max(-16, Math.round(used.spacing)));
    const settings = {
        gap: used.spacing,
        lock: used.lock_shapes,
        hats: used.hats_on_top,
        congruent: used.congruent,
        expand: used.expand,
        stacks: used.columns,
        ragged: !used.straight_edges
    };
    // Like the Studio with Auto off and a Width set: lay out at that width, then size the block
    // to fit the page (the page is fixed, so this only scales the whole block).
    const result = utterance.layout(parsed, used.width, settings);
    const page = { ...model.PAGE };
    const margin = Math.min(32, page.width / 8, page.height / 8);
    const area = { x: margin, y: margin, w: page.width - margin * 2, h: page.height - margin * 2 };
    const scale = Math.min(area.w / result.w, area.h / result.h);
    const world = {
        x: area.x + (area.w - result.w * scale) / 2,
        y: area.y + (area.h - result.h * scale) / 2,
        w: result.w * scale,
        h: result.h * scale
    };
    const group = {
        id: 'g', glyph: 'group', kind: 'container', parentId: null, ...world,
        locked: false, text, cols: used.width, fit: false,
        ...settings
    };
    const nodes = utterance.groupNodes(group, result, scale);
    const svg: string = exportMod.svgMarkup({ nodes, title: '', page });
    return { svg, unknown: parsed.unknown, options: used };
}

/** PNG of `text` at the Studio page size (840x1000). */
export async function renderSitelenPng(text: string, opts: SitelenOptions = {}): Promise<Buffer> {
    const { svg } = await renderSitelenSvg(text, opts);
    return sharp(Buffer.from(svg), { density: 72 }).png().toBuffer();
}

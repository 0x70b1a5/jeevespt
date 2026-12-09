// Smoke test: jeevespt's vendored Studio renderer vs /root/project-sitelen itself.
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { PNG } from 'pngjs';
import { renderSitelenPng, renderSitelenSvg } from '../src/assets/sitelen-studio';

const dynImport = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
const STUDIO = process.env.STUDIO_SRC || '/root/project-sitelen/src';

// Copy of Sitelen Studio's drawUtterance placement for a fresh page (fitted), using the Studio's own modules.
async function studioSvg(text: string): Promise<string> {
    const u = (f: string) => pathToFileURL(path.join(STUDIO, f)).href;
    const [utterance, exportMod, model] = await Promise.all([
        dynImport(u('utterance.js')), dynImport(u('export.js')), dynImport(u('model.js'))
    ]);
    const parsed = utterance.parse(text);
    const page = { ...model.PAGE };
    const margin = Math.min(32, page.width / 8, page.height / 8);
    const area = { x: margin, y: margin, w: page.width - margin * 2, h: page.height - margin * 2 };
    // The /sitelen defaults: width and columns from the glyph count (leaf glyphs, footer excluded), spacing 4,
    // expand / straight edges / hats on top / congruent on, shapes unlocked. (Not the Studio's Auto fit.)
    const probe = utterance.layout(parsed, 1, {});
    const parents = new Set(probe.items.map((i: any) => i.parent).filter((p: number) => p >= 0));
    const leaves = probe.items.filter((it: any, i: number) => it.kind !== 'footer' && !parents.has(i)).length;
    const root = Math.floor(Math.sqrt(leaves)), columns = Math.max(1, root);
    const look = { gap: 4, lock: false, hats: true, expand: true, stacks: Math.max(1, Math.floor(root / 4)), ragged: false, congruent: true };
    const result = utterance.layout(parsed, columns, look);
    const scale = Math.min(area.w / result.w, area.h / result.h);
    const world = {
        x: area.x + (area.w - result.w * scale) / 2,
        y: area.y + (area.h - result.h * scale) / 2,
        w: result.w * scale,
        h: result.h * scale
    };
    const group = { id: 'g', glyph: 'group', kind: 'container', parentId: null, ...world, locked: false, text, cols: columns, fit: false, ...look };
    return exportMod.svgMarkup({ nodes: utterance.groupNodes(group, result, scale), title: '', page });
}

// Share of pixels that are ink (dark), and bounding box of the ink.
function inkStats(png: Buffer) {
    const img = PNG.sync.read(png);
    let ink = 0, minX = img.width, minY = img.height, maxX = -1, maxY = -1;
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
        const i = (y * img.width + x) * 4;
        if (img.data[i] < 128 && img.data[i + 1] < 128 && img.data[i + 2] < 128) {
            ink++;
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
    }
    return { size: `${img.width}x${img.height}`, ink, bbox: maxX < 0 ? 'none' : `${minX},${minY}-${maxX},${maxY}` };
}

async function main() {
    const outDir = process.argv[2] || '/tmp/sitelen-new';
    fs.mkdirSync(outDir, { recursive: true });
    const cases: [string, string][] = [
        ['la', 'tenpo ni la mi tawa tomo.'],
        ['two-la', 'tenpo ni la mi tawa la ona pona.'],
        ['brackets', 'jan pi[kulupu pona] mute li pona.'],
        ['o', 'o kama pona.'],
        ['li-lon', 'ona li lon tomo.'],
        ['name', 'jan Pona li kama tawa ma Kanata.'],
    ];
    let allOk = true;
    for (const [name, text] of cases) {
        const mine = await renderSitelenSvg(text);
        const theirs = await studioSvg(text);
        const same = mine.svg === theirs;
        const png = await renderSitelenPng(text);
        fs.writeFileSync(path.join(outDir, `${name}.png`), png);
        fs.writeFileSync(path.join(outDir, `${name}.svg`), mine.svg);
        const st = inkStats(png);
        const ok = same && st.ink > 1000;
        allOk = allOk && ok;
        console.log(`${ok ? 'PASS' : 'FAIL'} ${name.padEnd(9)} ${JSON.stringify(text).padEnd(38)} svg==studio: ${same}  png ${st.size} ink px ${st.ink} bbox ${st.bbox}${mine.unknown.length ? '  unknown: ' + mine.unknown : ''}`);
    }
    process.exit(allOk ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(1); });

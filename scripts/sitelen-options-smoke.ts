// Smoke test: /sitelen with layout settings vs Sitelen Studio's own code (/root/project-sitelen).
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { PNG } from 'pngjs';
import { renderSitelenPng, renderSitelenSvg } from '../src/assets/sitelen-studio';
import { splitSitelenArgs as splitCmd } from '../src/commands/sitelen';

const dynImport = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
const STUDIO = '/root/project-sitelen/src';

// What the Studio draws when you type `text` on a fresh page, turn Auto off, set Width = width,
// Columns = stacks, and the look settings.
async function studioSvg(text: string, width: number, look: any): Promise<string> {
    const u = (f: string) => pathToFileURL(path.join(STUDIO, f)).href;
    const [utterance, exportMod, model] = await Promise.all([
        dynImport(u('utterance.js')), dynImport(u('export.js')), dynImport(u('model.js'))
    ]);
    const parsed = utterance.parse(text);
    const page = { ...model.PAGE };
    const margin = Math.min(32, page.width / 8, page.height / 8);
    const area = { x: margin, y: margin, w: page.width - margin * 2, h: page.height - margin * 2 };
    const result = utterance.layout(parsed, width, look);
    const scale = Math.min(area.w / result.w, area.h / result.h);
    const world = {
        x: area.x + (area.w - result.w * scale) / 2,
        y: area.y + (area.h - result.h * scale) / 2,
        w: result.w * scale,
        h: result.h * scale
    };
    const group = { id: 'g', glyph: 'group', kind: 'container', parentId: null, ...world, locked: false, text, cols: width, fit: false, ...look };
    return exportMod.svgMarkup({ nodes: utterance.groupNodes(group, result, scale), title: '', page });
}

function ink(png: Buffer) {
    const img = PNG.sync.read(png);
    let n = 0;
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i] < 128 && img.data[i + 1] < 128 && img.data[i + 2] < 128) n++;
    return { size: `${img.width}x${img.height}`, n };
}

async function main() {
    const outDir = '/tmp/sitelen-opts';
    fs.mkdirSync(outDir, { recursive: true });
    const cases: { name: string; text: string; args?: string[] }[] = [
        { name: 'la-default', text: 'tenpo ni la mi tawa tomo.' },
        { name: 'two-la-default', text: 'tenpo ni la mi tawa la ona pona.' },
        { name: 'brackets-default', text: 'jan pi[kulupu pona] mute li pona.' },
        { name: 'multi-default', text: 'mi moku. sina lape. ona li tawa tomo. jan li pona.' },
        { name: 'multi-columns2', text: 'mi moku. sina lape. ona li tawa tomo. jan li pona.', args: ['columns=2'] },
        { name: 'la-width4', text: 'tenpo ni la mi tawa tomo.', args: ['width=4'] },
        { name: 'la-spacing-neg', text: 'tenpo ni la mi tawa tomo.', args: ['spacing=-6'] },
        { name: 'la-lock', text: 'tenpo ni la mi tawa tomo.', args: ['lock_shapes=true'] },
        { name: 'la-noexpand', text: 'tenpo ni la mi tawa tomo.', args: ['expand=false'] },
        { name: 'multi-ragged', text: 'mi moku. sina lape. ona li tawa tomo. jan li pona.', args: ['straight_edges=false', 'columns=2'] },
        { name: 'lon-nohats', text: 'ona li lon tomo. jan o kama. mi tawa tomo.', args: ['hats_on_top=false'] },
        { name: 'la-notcongruent', text: 'tenpo ni la mi tawa tomo.', args: ['congruent=false'] },
        { name: 'hats-congruent', text: 'mi tan tomo. ona li lon tomo. mi kepeken ilo. o kama! sina poka mi.' },
        { name: 'combo', text: 'tenpo pini la mi moku e kili. tenpo ni la mi lape. jan Pona li kama.', args: ['columns=2', 'width=3', 'spacing=10', 'expand=false', 'hats_on_top=false'] },
    ];
    let allOk = true;
    for (const c of cases) {
        const split = splitCmd([...(c.args ?? []), ...c.text.split(' ')]);
        const r = await renderSitelenSvg(split.text, split.options);
        const o = r.options;
        const look = { gap: o.spacing, lock: o.lock_shapes, hats: o.hats_on_top, expand: o.expand, stacks: o.columns, ragged: !o.straight_edges, congruent: o.congruent };
        const theirs = await studioSvg(split.text, o.width, look);
        const same = r.svg === theirs;
        const png = await renderSitelenPng(split.text, split.options);
        fs.writeFileSync(path.join(outDir, `${c.name}.png`), png);
        const st = ink(png);
        const ok = same && st.n > 1000 && split.errors.length === 0 && split.text === c.text;
        allOk = allOk && ok;
        console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name.padEnd(16)} glyphs=${o.glyphs} width=${o.width} columns=${o.columns} spacing=${o.spacing} lock=${o.lock_shapes} expand=${o.expand} straight=${o.straight_edges} hats=${o.hats_on_top} | svg==studio: ${same} | png ${st.size} ink ${st.n}`);
    }
    // argument parsing
    const p1 = splitCmd(['width=3', 'spacing=8', 'expand=false', 'tenpo', 'ni', 'la', 'mi']);
    const p2 = splitCmd(['columns=x', 'mi']);
    console.log('parse ok:', JSON.stringify(p1), '| bad:', JSON.stringify(p2));
    process.exit(allOk ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(1); });

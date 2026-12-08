import { renderSitelenPng, renderSitelenSvg } from '../src/assets/sitelen-studio';
import fs from 'fs';

async function main() {
    const text = process.argv[2] || 'pilin pona li pana e sijelo pona.';
    const { svg, unknown } = await renderSitelenSvg(text);
    const png = await renderSitelenPng(text);
    const out = process.argv[3] || '/tmp/sitelen-smoke.png';
    fs.writeFileSync(out, png);
    fs.writeFileSync(out.replace(/\.png$/, '.svg'), svg);
    console.log(`Text: ${text}`);
    if (unknown.length) console.log(`Not drawn: ${unknown.join(', ')}`);
    console.log(`PNG bytes: ${png.length}`);
    console.log(`First 8 bytes: ${[...png.slice(0, 8)].map(b => b.toString(16).padStart(2, '0')).join(' ')}`);
    console.log(`Wrote: ${out}`);
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});

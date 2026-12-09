import { toFile } from 'openai';
import { PNG } from 'pngjs';
import { Command, CommandContext, CommandDependencies } from './types';
import { commandUtils, isSendableChannel } from './utils';
import { renderSitelenPng, SitelenOptions } from '../assets/sitelen-studio';

function padPngToSquare(input: Buffer): Buffer {
    const src = PNG.sync.read(input);
    const { width, height, data } = src;
    if (width === height) return input;
    const size = Math.max(width, height);
    const offX = (size - width) >> 1;
    const offY = (size - height) >> 1;
    const dst = new PNG({ width: size, height: size });
    dst.data.fill(0xff);
    for (let y = 0; y < height; y++) {
        const srcStart = y * width * 4;
        const dstStart = ((y + offY) * size + offX) * 4;
        data.copy(dst.data, dstStart, srcStart, srcStart + width * 4);
    }
    return PNG.sync.write(dst);
}

interface GlamPlan {
    translation: string;
    prompt: string;
}

async function planGlam(
    text: string,
    deps: CommandDependencies
): Promise<GlamPlan | null> {
    const response = await deps.anthropic.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 500,
        system:
            'You translate Toki Pona into English and write embellishment instructions for an image editor ' +
            'that will transform a black-and-white sitelen sitelen (Toki Pona hieroglyphic) image into a richly illustrated artifact. ' +
            'Given a Toki Pona sentence, respond with strict JSON containing two fields: ' +
            '`translation` (a literal English translation, one short sentence) and ' +
            '`prompt` (a one-to-two-sentence instruction telling the editor to keep the existing glyph shapes intact and recognizable, ' +
            'but to embellish them with colors, textures, and thematic decoration drawn from the translation\'s meaning — ' +
            'specify a concrete style/setting that frames the glyphs as an illuminated, decorated artifact). ' +
            'Example: input "mi o lawa e soweli mani" → translation: "I must govern the cows." → ' +
            'prompt: "Keep the hieroglyphs intact and recognizable, but embellish them as an illuminated Western frontier manuscript — sun-bleached leather and golden lasso filigree winding around the glyphs, dusty prairie palette." ' +
            'Output JSON only, no preamble.',
        messages: [{ role: 'user', content: text }]
    });
    const block = response.content.find(b => b.type === 'text') as { type: 'text'; text: string } | undefined;
    if (!block) return null;
    const match = block.text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
        const parsed = JSON.parse(match[0]);
        if (typeof parsed.translation === 'string' && typeof parsed.prompt === 'string') {
            return { translation: parsed.translation, prompt: parsed.prompt };
        }
    } catch {
        return null;
    }
    return null;
}

async function generateGlam(
    sitelenPng: Buffer,
    prompt: string,
    deps: CommandDependencies
): Promise<Buffer | null> {
    const image = await toFile(sitelenPng, 'sitelen.png', { type: 'image/png' });
    const result = await deps.openai.images.edit({
        model: 'gpt-image-2.5-flare',
        image,
        prompt,
        n: 1,
        size: '1024x1024',
        //input_fidelity: 'high'
    });
    const b64 = result.data?.[0]?.b64_json;
    if (!b64) return null;
    return Buffer.from(b64, 'base64');
}

/**
 * Layout settings for the `!sitelen` text form and the slash path alike. The slash bridge turns
 * the slash options into `name=value` tokens (see `named` in types.ts), so both paths arrive as
 * args. Any token `name=value` whose name is one of the layout settings is taken out of the text;
 * everything else is the toki pona text.
 */
const SETTING_NAMES = ['columns', 'width', 'spacing', 'lock_shapes', 'expand', 'straight_edges', 'hats_on_top', 'congruent'] as const;
type SettingName = typeof SETTING_NAMES[number];

function parseBoolean(value: string): boolean | null {
    const v = value.toLowerCase();
    if (['true', 'yes', 'on', '1'].includes(v)) return true;
    if (['false', 'no', 'off', '0'].includes(v)) return false;
    return null;
}

export function splitSitelenArgs(args: string[]): { text: string; options: SitelenOptions; errors: string[] } {
    const options: SitelenOptions = {};
    const errors: string[] = [];
    const words: string[] = [];
    for (const arg of args) {
        const m = /^([a-z_-]+)=(.*)$/i.exec(arg);
        const name = m ? m[1].toLowerCase().replace(/-/g, '_') : '';
        if (!m || !(SETTING_NAMES as readonly string[]).includes(name)) {
            words.push(arg);
            continue;
        }
        const key = name as SettingName;
        const raw = m[2];
        if (key === 'columns' || key === 'spacing') {
            const n = Number(raw);
            if (!Number.isInteger(n)) errors.push(`\`${key}\` needs a whole number, got "${raw}".`);
            else options[key] = n;
        } else if (key === 'width') {
            const n = Number(raw);
            if (!Number.isFinite(n)) errors.push(`\`width\` needs a number, got "${raw}".`);
            else options.width = n;
        } else {
            const b = parseBoolean(raw);
            if (b === null) errors.push(`\`${key}\` needs true or false, got "${raw}".`);
            else options[key] = b;
        }
    }
    return { text: words.join(' ').trim(), options, errors };
}

export const sitelenCommand: Command = {
    names: ['sitelen'],
    description: 'Render toki pona as sitelen sitelen (Sitelen Studio renderer) with a glammed-up companion image.',
    category: 'Sitelen Sitelen',
    options: [
        { name: 'text', description: 'Toki pona text. Brackets set containers: pi[pona mute]. la frames its context.', type: 'string', required: true, rest: true },
        { name: 'columns', description: 'Sentence columns (Studio: Columns). Default floor(floor(sqrt(glyphs))/4), min 1', type: 'integer', required: false, named: true },
        { name: 'width', description: 'Width in word-widths (Studio: Width). Default floor(sqrt(glyphs)), min 1', type: 'number', required: false, named: true },
        { name: 'spacing', description: 'Space between glyphs, -16 to 24 (Studio: Spacing). Default 4', type: 'integer', required: false, named: true },
        { name: 'lock_shapes', description: 'Keep every word at its natural shape (Studio: Lock shapes). Default false', type: 'boolean', required: false, named: true },
        { name: 'expand', description: 'Size cells by natural glyph size (Studio: Expand). Default true', type: 'boolean', required: false, named: true },
        { name: 'straight_edges', description: 'Draw all sentences as wide as the widest (Studio: Straight edges). Default true', type: 'boolean', required: false, named: true },
        { name: 'hats_on_top', description: 'Draw container hats over their contents (Studio: Hats on top). Default true', type: 'boolean', required: false, named: true },
        { name: 'congruent', description: 'Glyphs in a row come out the same size; hats not counted (Studio: Congruent). Default true', type: 'boolean', required: false, named: true }
    ],
    examples: [
        '!sitelen toki pona li pona',
        '!sitelen tenpo ni la mi tawa tomo',
        '!sitelen jan pi[kulupu pona] mute',
        '!sitelen width=3 spacing=8 expand=false tenpo ni la mi tawa tomo'
    ],
    deferred: true,
    async execute(ctx: CommandContext, deps: CommandDependencies) {
        const { text, options, errors } = splitSitelenArgs(ctx.args);
        if (errors.length) {
            await commandUtils.replyError(ctx.message, errors.join('\n'));
            return;
        }
        if (!text) {
            await commandUtils.reply(
                ctx.message,
                'Usage: `!sitelen <toki pona text>` — renders sitelen sitelen and a glammed-up companion image.'
            );
            return;
        }

        const channel = ctx.message.channel;
        if (!isSendableChannel(channel)) return;

        await channel.sendTyping();
        const typingInterval = setInterval(() => {
            channel.sendTyping().catch(() => {});
        }, 8000);

        try {
            let sitelenPng: Buffer;
            try {
                sitelenPng = padPngToSquare(await renderSitelenPng(text, options));
            } catch (error: any) {
                console.error('sitelen render error:', error);
                await commandUtils.replyError(ctx.message, `Renderer failed: ${error.message ?? error}`);
                return;
            }

            let plan: GlamPlan | null = null;
            try {
                plan = await planGlam(text, deps);
            } catch (error) {
                console.error('sitelen glam plan error:', error);
            }
            if (!plan) {
                await commandUtils.replyError(ctx.message, "Couldn't dream up a glam prompt.");
                return;
            }

            let glamPng: Buffer | null = null;
            try {
                glamPng = await generateGlam(sitelenPng, plan.prompt, deps);
            } catch (error: any) {
                console.error('sitelen glam generation error:', error);
                await commandUtils.replyError(ctx.message, `Glam image failed: ${error.message ?? error}`);
                return;
            }
            if (!glamPng) {
                await commandUtils.replyError(ctx.message, 'Image generator returned no data.');
                return;
            }

            await ctx.message.reply({
                files: [{ attachment: glamPng, name: 'glam.png' }]
            });
        } finally {
            clearInterval(typingInterval);
        }
    }
};

export const sitelenCommands: Command[] = [sitelenCommand];

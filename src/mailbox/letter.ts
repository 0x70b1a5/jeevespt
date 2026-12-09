import { APIEmbed } from 'discord.js';

/** Field size limits (characters). Body stays under Discord's 4096 embed-description limit. */
export const LETTER_LIMITS = { from: 100, onBehalfOf: 100, to: 100, subject: 200, body: 4000 } as const;

export interface Letter {
    from: string;
    onBehalfOf?: string;
    to: string;
    subject: string;
    body: string;
}

export type ParseResult =
    | { ok: true; letter: Letter }
    | { ok: false; field: string; message: string };

/** Strip control characters (keeping newline and tab) and normalise line endings. */
export function cleanText(text: string): string {
    return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
}

/** Validate an untrusted JSON value into a Letter. */
export function parseLetter(raw: unknown): ParseResult {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, field: 'body', message: 'The request body must be a JSON object.' };
    }
    const obj = raw as Record<string, unknown>;
    const out: Partial<Letter> = {};
    for (const field of ['from', 'to', 'subject', 'body'] as const) {
        const value = obj[field];
        if (typeof value !== 'string' || !cleanText(value).trim()) {
            return { ok: false, field, message: `"${field}" is required and must be a non-empty string.` };
        }
        const text = cleanText(value).trim();
        if (text.length > LETTER_LIMITS[field]) {
            return { ok: false, field, message: `"${field}" is too long (${text.length} characters; the limit is ${LETTER_LIMITS[field]}).` };
        }
        out[field] = text;
    }
    const behalf = obj.onBehalfOf;
    if (behalf !== undefined && behalf !== null) {
        if (typeof behalf !== 'string') return { ok: false, field: 'onBehalfOf', message: '"onBehalfOf" must be a string.' };
        const text = cleanText(behalf).trim();
        if (text.length > LETTER_LIMITS.onBehalfOf) {
            return { ok: false, field: 'onBehalfOf', message: `"onBehalfOf" is too long (${text.length} characters; the limit is ${LETTER_LIMITS.onBehalfOf}).` };
        }
        if (text) out.onBehalfOf = text;
    }
    return { ok: true, letter: out as Letter };
}

export type Recipient =
    | { kind: 'members' }
    | { kind: 'admin' }
    | { kind: 'jeeves' }
    | { kind: 'user'; userId: string };

const MEMBERS = new Set(['everyone', '@everyone', '@here', 'here', 'members', 'the members', 'all', 'guild', 'the guild', 'server', 'the server', 'all members', 'the guild members', 'guild members']);
const ADMINS = new Set(['admin', 'admins', 'the admin', 'the admins', 'administrator', 'administrators', 'the administrator', 'owner', 'the owner', 'server owner', 'guild owner']);
const JEEVES = new Set(['jeeves', 'jeevespt', 'reginald jeeves', 'the butler', 'butler']);

/** Map the `to` field onto a recipient; null when it is none of the accepted forms. */
export function parseRecipient(to: string): Recipient | null {
    const t = to.trim().toLowerCase().replace(/\s+/g, ' ');
    if (MEMBERS.has(t)) return { kind: 'members' };
    if (ADMINS.has(t)) return { kind: 'admin' };
    if (JEEVES.has(t)) return { kind: 'jeeves' };
    const id = /^(?:<@!?)?(\d{15,25})>?$/.exec(t);
    if (id) return { kind: 'user', userId: id[1] };
    return null;
}

function clip(text: string, max: number): string {
    return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** The embed with the raw fields, truncated to Discord's limits. */
export function buildLetterEmbed(letter: Letter, via?: string): APIEmbed {
    const fields = [
        { name: 'From', value: clip(letter.from, 1024), inline: true },
        ...(letter.onBehalfOf ? [{ name: 'On behalf of', value: clip(letter.onBehalfOf, 1024), inline: true }] : []),
        { name: 'To', value: clip(letter.to, 1024), inline: true }
    ];
    return {
        title: clip(`✉️ ${letter.subject}`, 256),
        description: clip(letter.body, 4096),
        color: 0xd4a27f,
        fields,
        footer: via ? { text: clip(`Mailbox · via ${via}`, 2048) } : { text: 'Mailbox' },
        timestamp: new Date().toISOString()
    };
}

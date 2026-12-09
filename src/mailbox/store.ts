import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { BotState, MailboxConfig, MailboxToken } from '../state';

/** Most tokens one guild can hold (one per sending bot is the intent). */
export const MAX_TOKENS_PER_GUILD = 10;
export const MAX_LABEL_LENGTH = 32;
const TOKEN_PREFIX = 'jvm_';
/** Longest bearer string we will even hash. */
const MAX_PRESENTED_TOKEN_LENGTH = 200;

const EMPTY: MailboxConfig = { allowEveryone: false, tokens: [] };

/** A fresh secret, e.g. `jvm_` + 43 url-safe characters (256 bits). */
export function generateToken(): string {
    return TOKEN_PREFIX + randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** The guild's mailbox settings (defaults when none are stored). Never creates a config. */
export function getMailbox(state: BotState, guildId: string): MailboxConfig {
    return state.peekConfig(guildId, false)?.mailbox ?? EMPTY;
}

function writeMailbox(state: BotState, guildId: string, mailbox: MailboxConfig): void {
    state.updateConfig(guildId, false, { mailbox });
}

export function setMailboxChannel(state: BotState, guildId: string, channelId: string | undefined): void {
    writeMailbox(state, guildId, { ...getMailbox(state, guildId), channelId });
}

export function setAllowEveryone(state: BotState, guildId: string, allowEveryone: boolean): void {
    writeMailbox(state, guildId, { ...getMailbox(state, guildId), allowEveryone });
}

export function isValidLabel(label: string): boolean {
    return label.length >= 1 && label.length <= MAX_LABEL_LENGTH && /^[A-Za-z0-9][A-Za-z0-9 _.\-]*$/.test(label);
}

export type CreateTokenResult =
    | { ok: true; token: string; entry: MailboxToken }
    | { ok: false; error: string };

/** Mint a token for `label`. The plaintext is returned once; only its hash is stored. */
export function createToken(state: BotState, guildId: string, labelInput: string, createdBy: string): CreateTokenResult {
    const label = labelInput.trim();
    if (!isValidLabel(label)) {
        return { ok: false, error: `A label is 1–${MAX_LABEL_LENGTH} characters: letters, digits, spaces, \`_\`, \`.\` or \`-\`, starting with a letter or digit.` };
    }
    const mailbox = getMailbox(state, guildId);
    if (mailbox.tokens.some(t => t.label.toLowerCase() === label.toLowerCase())) {
        return { ok: false, error: `A token labelled "${label}" already exists. Revoke it first, or pick another label.` };
    }
    if (mailbox.tokens.length >= MAX_TOKENS_PER_GUILD) {
        return { ok: false, error: `This server already has ${MAX_TOKENS_PER_GUILD} tokens. Revoke one first.` };
    }
    const token = generateToken();
    let id: string;
    do { id = randomBytes(3).toString('hex'); } while (mailbox.tokens.some(t => t.id === id));
    const entry: MailboxToken = { id, label, hash: hashToken(token), createdAt: Date.now(), createdBy };
    writeMailbox(state, guildId, { ...mailbox, tokens: [...mailbox.tokens, entry] });
    return { ok: true, token, entry };
}

/** Remove a token by id or label. Returns the removed entry, if any. */
export function revokeToken(state: BotState, guildId: string, ref: string): MailboxToken | undefined {
    const mailbox = getMailbox(state, guildId);
    const needle = ref.trim().toLowerCase();
    const found = mailbox.tokens.find(t => t.id === needle) ?? mailbox.tokens.find(t => t.label.toLowerCase() === needle);
    if (!found) return undefined;
    writeMailbox(state, guildId, { ...mailbox, tokens: mailbox.tokens.filter(t => t !== found) });
    return found;
}

/**
 * The token of THIS guild that matches `presented`, or null. Only this guild's tokens
 * are consulted, so a token never works for another guild. Every stored hash is compared
 * (constant-time, no early exit) so timing doesn't reveal which one matched or how far.
 */
export function findToken(state: BotState, guildId: string, presented: string): MailboxToken | null {
    if (!presented || presented.length > MAX_PRESENTED_TOKEN_LENGTH) return null;
    const digest = createHash('sha256').update(presented, 'utf8').digest();
    let match: MailboxToken | null = null;
    for (const token of getMailbox(state, guildId).tokens) {
        const stored = Buffer.from(token.hash, 'hex');
        if (stored.length === digest.length && timingSafeEqual(stored, digest) && !match) match = token;
    }
    return match;
}

export function touchToken(state: BotState, guildId: string, tokenId: string): void {
    const mailbox = getMailbox(state, guildId);
    writeMailbox(state, guildId, {
        ...mailbox,
        tokens: mailbox.tokens.map(t => (t.id === tokenId ? { ...t, lastUsedAt: Date.now() } : t))
    });
}

/** Sliding-window counter: at most `limit` hits per `windowMs` per key. */
export class RateLimiter {
    private hits = new Map<string, number[]>();

    constructor(private limit: number, private windowMs = 60_000) {}

    private recent(key: string, now: number): number[] {
        const list = (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs);
        if (list.length) this.hits.set(key, list); else this.hits.delete(key);
        return list;
    }

    /** Whether `key` is already at its limit (does not count a hit). */
    isLimited(key: string, now = Date.now()): boolean {
        return this.recent(key, now).length >= this.limit;
    }

    /** Count a hit, unless over the limit; `retryAfterSec` says when to try again. */
    take(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
        const list = this.recent(key, now);
        if (list.length >= this.limit) {
            return { ok: false, retryAfterSec: Math.max(1, Math.ceil((list[0] + this.windowMs - now) / 1000)) };
        }
        this.hits.set(key, [...list, now]);
        return { ok: true };
    }

    /** Count a hit unconditionally (for failed-auth tracking). */
    hit(key: string, now = Date.now()): void {
        this.hits.set(key, [...this.recent(key, now), now]);
    }

    /** Drop idle keys so the map can't grow without bound. */
    prune(now = Date.now()): void {
        for (const key of [...this.hits.keys()]) this.recent(key, now);
    }
}

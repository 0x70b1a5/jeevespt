import { RateLimiter, createToken, findToken, getMailbox, hashToken, revokeToken, setAllowEveryone, setMailboxChannel, touchToken, MAX_TOKENS_PER_GUILD } from './store';
import { fakeState } from './testing';

describe('mailbox tokens', () => {
    it('stores only a hash and returns the plaintext once', () => {
        const state = fakeState();
        const made = createToken(state, 'g1', 'weather-bot', 'u1');
        if (!made.ok) throw new Error('expected ok');
        expect(made.token).toMatch(/^jvm_[A-Za-z0-9_-]{43}$/);
        const stored = JSON.stringify(getMailbox(state, 'g1'));
        expect(stored).not.toContain(made.token);
        expect(getMailbox(state, 'g1').tokens[0].hash).toBe(hashToken(made.token));
    });

    it('finds a token only in its own guild', () => {
        const state = fakeState();
        const a = createToken(state, 'g1', 'a', 'u1');
        createToken(state, 'g2', 'b', 'u1');
        if (!a.ok) throw new Error('expected ok');
        expect(findToken(state, 'g1', a.token)?.label).toBe('a');
        expect(findToken(state, 'g2', a.token)).toBeNull();
        expect(findToken(state, 'g1', a.token + 'x')).toBeNull();
        expect(findToken(state, 'g1', '')).toBeNull();
        expect(findToken(state, 'never-seen', a.token)).toBeNull();
        expect(state.configs.has('never-seen')).toBe(false); // lookups don't create configs
    });

    it('rejects bad, duplicate and excess labels', () => {
        const state = fakeState();
        expect(createToken(state, 'g1', '', 'u').ok).toBe(false);
        expect(createToken(state, 'g1', '<script>', 'u').ok).toBe(false);
        expect(createToken(state, 'g1', 'x'.repeat(40), 'u').ok).toBe(false);
        expect(createToken(state, 'g1', 'Bot', 'u').ok).toBe(true);
        expect(createToken(state, 'g1', 'bot', 'u').ok).toBe(false);
        for (let i = 1; i < MAX_TOKENS_PER_GUILD; i++) expect(createToken(state, 'g1', `b${i}`, 'u').ok).toBe(true);
        expect(createToken(state, 'g1', 'one-too-many', 'u').ok).toBe(false);
    });

    it('revokes by label or id, and the token stops working', () => {
        const state = fakeState();
        const a = createToken(state, 'g1', 'alpha', 'u');
        const b = createToken(state, 'g1', 'beta', 'u');
        if (!a.ok || !b.ok) throw new Error('expected ok');
        expect(revokeToken(state, 'g1', 'ALPHA')?.id).toBe(a.entry.id);
        expect(findToken(state, 'g1', a.token)).toBeNull();
        expect(revokeToken(state, 'g1', b.entry.id)?.label).toBe('beta');
        expect(revokeToken(state, 'g1', 'nope')).toBeUndefined();
        expect(getMailbox(state, 'g1').tokens).toHaveLength(0);
    });

    it('keeps channel, everyone flag and tokens independent, and records last use', () => {
        const state = fakeState();
        const a = createToken(state, 'g1', 'alpha', 'u');
        if (!a.ok) throw new Error('expected ok');
        setMailboxChannel(state, 'g1', 'c1');
        setAllowEveryone(state, 'g1', true);
        touchToken(state, 'g1', a.entry.id);
        const m = getMailbox(state, 'g1');
        expect(m.channelId).toBe('c1');
        expect(m.allowEveryone).toBe(true);
        expect(m.tokens).toHaveLength(1);
        expect(m.tokens[0].lastUsedAt).toBeGreaterThan(0);
        setMailboxChannel(state, 'g1', undefined);
        expect(getMailbox(state, 'g1').channelId).toBeUndefined();
    });
});

describe('RateLimiter', () => {
    it('allows `limit` hits per window, then reports when to retry', () => {
        const rl = new RateLimiter(2, 60_000);
        expect(rl.take('k', 0).ok).toBe(true);
        expect(rl.take('k', 1000).ok).toBe(true);
        const third = rl.take('k', 2000);
        expect(third).toEqual({ ok: false, retryAfterSec: 58 });
        expect(rl.take('other', 2000).ok).toBe(true);
        expect(rl.take('k', 60_001).ok).toBe(true);
    });

    it('tracks failures with hit/isLimited', () => {
        const rl = new RateLimiter(2, 60_000);
        rl.hit('ip', 0); rl.hit('ip', 1);
        expect(rl.isLimited('ip', 2)).toBe(true);
        expect(rl.isLimited('ip', 61_000)).toBe(false);
    });
});

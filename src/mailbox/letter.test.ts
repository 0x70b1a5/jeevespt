import { LETTER_LIMITS, buildLetterEmbed, parseLetter, parseRecipient } from './letter';

const ok = { from: 'Rain Bot', to: 'everyone', subject: 'Frost', body: 'Cover the beds.' };

describe('parseLetter', () => {
    it('accepts a minimal letter and optional onBehalfOf', () => {
        expect(parseLetter(ok)).toEqual({ ok: true, letter: ok });
        const r = parseLetter({ ...ok, onBehalfOf: ' The Farm ' });
        expect(r.ok && r.letter.onBehalfOf).toBe('The Farm');
    });

    it('rejects non-objects, missing and non-string fields', () => {
        expect(parseLetter(null).ok).toBe(false);
        expect(parseLetter([ok]).ok).toBe(false);
        for (const field of ['from', 'to', 'subject', 'body']) {
            const bad = parseLetter({ ...ok, [field]: '  ' });
            expect(bad.ok).toBe(false);
            expect(!bad.ok && bad.field).toBe(field);
            expect(parseLetter({ ...ok, [field]: 5 }).ok).toBe(false);
        }
        expect(parseLetter({ ...ok, onBehalfOf: 5 }).ok).toBe(false);
    });

    it('enforces per-field limits and strips control characters', () => {
        expect(parseLetter({ ...ok, body: 'x'.repeat(LETTER_LIMITS.body) }).ok).toBe(true);
        const long = parseLetter({ ...ok, body: 'x'.repeat(LETTER_LIMITS.body + 1) });
        expect(long.ok).toBe(false);
        expect(parseLetter({ ...ok, subject: 'x'.repeat(LETTER_LIMITS.subject + 1) }).ok).toBe(false);
        const clean = parseLetter({ ...ok, body: 'a\u0000b\u001bc\r\nd' });
        expect(clean.ok && clean.letter.body).toBe('abc\nd');
    });
});

describe('parseRecipient', () => {
    it('maps the accepted forms', () => {
        expect(parseRecipient('Everyone')).toEqual({ kind: 'members' });
        expect(parseRecipient('the members')).toEqual({ kind: 'members' });
        expect(parseRecipient('@everyone')).toEqual({ kind: 'members' });
        expect(parseRecipient('admin')).toEqual({ kind: 'admin' });
        expect(parseRecipient('The Owner')).toEqual({ kind: 'admin' });
        expect(parseRecipient('Jeeves')).toEqual({ kind: 'jeeves' });
        expect(parseRecipient('123456789012345678')).toEqual({ kind: 'user', userId: '123456789012345678' });
        expect(parseRecipient('<@!123456789012345678>')).toEqual({ kind: 'user', userId: '123456789012345678' });
    });
    it('rejects anything else', () => {
        expect(parseRecipient('Fr. Mike')).toBeNull();
        expect(parseRecipient('123')).toBeNull();
    });
});

describe('buildLetterEmbed', () => {
    it('carries the raw fields and truncates to Discord limits', () => {
        const embed = buildLetterEmbed({ from: 'f', onBehalfOf: 'o', to: 't', subject: 's'.repeat(300), body: 'b'.repeat(5000) }, 'weather-bot');
        expect(embed.title!.length).toBeLessThanOrEqual(256);
        expect(embed.description!.length).toBeLessThanOrEqual(4096);
        expect(embed.fields!.map(f => f.name)).toEqual(['From', 'On behalf of', 'To']);
        expect(embed.footer!.text).toContain('weather-bot');
    });
    it('omits On behalf of when absent', () => {
        expect(buildLetterEmbed(ok).fields!.map(f => f.name)).toEqual(['From', 'To']);
    });
});

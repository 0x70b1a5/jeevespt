import http from 'http';
import { AddressInfo } from 'net';
import { createMailboxServer, MailboxServerOptions } from './http';
import { MailboxError } from './deliver';
import { createToken, getMailbox } from './store';
import { fakeState } from './testing';

const letter = { from: 'Rain Bot', to: 'everyone', subject: 'Frost', body: 'Cover the beds.' };

interface Res { status: number; json: any; headers: http.IncomingHttpHeaders }

function request(server: http.Server, path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Res> {
    const { port } = server.address() as AddressInfo;
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path, method: init.method ?? 'POST', headers: init.headers }, res => {
            let data = '';
            res.on('data', c => (data += c));
            res.on('end', () => resolve({ status: res.statusCode!, json: data ? JSON.parse(data) : null, headers: res.headers }));
        });
        req.on('error', reject);
        req.end(init.body);
    });
}

describe('mailbox HTTP endpoint', () => {
    let server: http.Server;
    let deliver: jest.Mock;
    let state: ReturnType<typeof fakeState>;
    let token: string;
    let otherToken: string;

    async function start(options: MailboxServerOptions = {}) {
        state = fakeState();
        const a = createToken(state, '11111', 'alpha', 'u');
        const b = createToken(state, '22222', 'beta', 'u');
        if (!a.ok || !b.ok) throw new Error('setup');
        token = a.token; otherToken = b.token;
        deliver = jest.fn(async () => ({ messageId: 'm1', channelId: 'c1', mode: 'llm' }));
        server = createMailboxServer({ state, deliver }, options);
        await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    }
    afterEach(async () => { await new Promise(r => server.close(r)); });

    const post = (headers: Record<string, string> = {}, body: unknown = letter, path = '/mail/11111') =>
        request(server, path, { headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const auth = (t = token) => ({ Authorization: `Bearer ${t}` });

    it('delivers a letter and returns the message id', async () => {
        await start();
        const res = await post(auth());
        expect(res.status).toBe(200);
        expect(res.json).toEqual({ ok: true, messageId: 'm1', channelId: 'c1', guildId: '11111', delivery: 'llm' });
        expect(deliver).toHaveBeenCalledWith('11111', letter, 'alpha');
        expect(getMailbox(state, '11111').tokens[0].lastUsedAt).toBeGreaterThan(0);
    });

    it('401 without a bearer token; 403 for a wrong token, another guild\'s token, or an unknown guild', async () => {
        await start();
        expect((await post()).status).toBe(401);
        expect((await post({ Authorization: 'Basic abc' })).status).toBe(401);
        expect((await post(auth('jvm_wrong'))).status).toBe(403);
        expect((await post(auth(otherToken))).status).toBe(403); // beta's token on alpha's guild
        expect((await post(auth(), letter, '/mail/99999')).status).toBe(403);
        expect(deliver).not.toHaveBeenCalled();
    });

    it('404 for other routes, 405 for other methods', async () => {
        await start();
        expect((await post(auth(), letter, '/nope')).status).toBe(404);
        expect((await post(auth(), letter, '/mail/abc')).status).toBe(404);
        const get = await request(server, '/mail/11111', { method: 'GET' });
        expect(get.status).toBe(405);
        expect(get.headers.allow).toBe('POST');
    });

    it('400 for bad JSON or an invalid letter', async () => {
        await start();
        expect((await post(auth(), '{nope')).json.error).toBe('invalid_json');
        const missing = await post(auth(), { ...letter, subject: '' });
        expect(missing.status).toBe(400);
        expect(missing.json.message).toContain('subject');
        expect((await post(auth(), { ...letter, body: 'x'.repeat(4001) })).status).toBe(400);
    });

    it('413 for an oversized body', async () => {
        await start({ maxBodyBytes: 200 });
        const res = await post(auth(), { ...letter, body: 'x'.repeat(500) });
        expect(res.status).toBe(413);
        expect(deliver).not.toHaveBeenCalled();
    });

    it('429 once a token exceeds its per-minute limit; other tokens are unaffected', async () => {
        await start({ ratePerMinute: 2 });
        expect((await post(auth())).status).toBe(200);
        expect((await post(auth())).status).toBe(200);
        const limited = await post(auth());
        expect(limited.status).toBe(429);
        expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
        expect((await post(auth(otherToken), letter, '/mail/22222')).status).toBe(200);
    });

    it('turns a client away after repeated failed authentications', async () => {
        await start();
        for (let i = 0; i < 10; i++) expect((await post(auth('jvm_bad'))).status).toBe(403);
        expect((await post(auth('jvm_bad'))).status).toBe(429);
    });

    it('maps delivery errors to their status, and unexpected ones to 502', async () => {
        await start();
        deliver.mockRejectedValueOnce(new MailboxError(404, 'channel_not_found', 'no channel'));
        const missing = await post(auth());
        expect(missing.status).toBe(404);
        expect(missing.json).toEqual({ ok: false, error: 'channel_not_found', message: 'no channel' });
        deliver.mockRejectedValueOnce(new Error('discord down'));
        const bad = await post(auth());
        expect(bad.status).toBe(502);
        expect(JSON.stringify(bad.json)).not.toContain('discord down');
    });
});

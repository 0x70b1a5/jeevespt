import http, { IncomingMessage, ServerResponse } from 'http';
import { BotState, MailboxToken } from '../state';
import { findToken, RateLimiter, touchToken } from './store';
import { Letter, parseLetter } from './letter';
import { DeliveryResult, MailboxError } from './deliver';

export interface MailboxServerOptions {
    /** Letters accepted per token per minute (default 5). */
    ratePerMinute?: number;
    /** Largest request body in bytes (default 16 KiB). */
    maxBodyBytes?: number;
    /** Trust the last X-Forwarded-For entry (set by your reverse proxy) as the client address. */
    trustProxy?: boolean;
}

export interface MailboxServerDeps {
    state: BotState;
    deliver(guildId: string, letter: Letter, tokenLabel: string): Promise<DeliveryResult>;
}

const DEFAULT_RATE_PER_MINUTE = 5;
const DEFAULT_MAX_BODY_BYTES = 16 * 1024;
/** Failed authentications per client address per minute before it is turned away with 429. */
const MAX_AUTH_FAILURES_PER_MINUTE = 10;

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
        ...headers
    });
    res.end(payload);
}

function fail(res: ServerResponse, status: number, error: string, message: string, headers: Record<string, string> = {}): void {
    sendJson(res, status, { ok: false, error, message }, headers);
}

/** Read the body, refusing anything over `max` bytes. Resolves null when too large. */
function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;
        req.on('data', (chunk: Buffer) => {
            if (tooLarge) return;
            size += chunk.length;
            if (size > max) { tooLarge = true; chunks.length = 0; return; }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(tooLarge ? null : Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

function clientKey(req: IncomingMessage, trustProxy: boolean): string {
    if (trustProxy) {
        const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').map(s => s.trim()).filter(Boolean);
        if (forwarded.length) return forwarded[forwarded.length - 1];
    }
    return req.socket.remoteAddress ?? 'unknown';
}

/**
 * The HTTP server for `POST /mail/:guildId`. Nothing here talks to Discord directly: `deps.deliver`
 * does that, so the server can be tested on its own.
 */
export function createMailboxServer(deps: MailboxServerDeps, options: MailboxServerOptions = {}): http.Server {
    const maxBody = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    const tokenLimiter = new RateLimiter(options.ratePerMinute ?? DEFAULT_RATE_PER_MINUTE);
    const authFailures = new RateLimiter(MAX_AUTH_FAILURES_PER_MINUTE);
    const prune = setInterval(() => { tokenLimiter.prune(); authFailures.prune(); }, 5 * 60_000);
    prune.unref();

    const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const match = /^\/mail\/(\d{5,25})\/?$/.exec(url.pathname);
        if (!match) return fail(res, 404, 'not_found', 'No such route. Use POST /mail/<guildId>.');
        const guildId = match[1];
        if (req.method !== 'POST') return fail(res, 405, 'method_not_allowed', 'Use POST.', { Allow: 'POST' });

        // Authenticate before anything else costs us work. Unknown guild, guild without
        // tokens and wrong token are indistinguishable (403), so guild ids can't be probed.
        const who = clientKey(req, options.trustProxy ?? false);
        if (authFailures.isLimited(who)) {
            return fail(res, 429, 'too_many_attempts', 'Too many failed attempts. Try again in a minute.', { 'Retry-After': '60' });
        }
        const header = req.headers.authorization ?? '';
        const bearer = /^Bearer\s+(\S+)\s*$/i.exec(header);
        if (!bearer) {
            authFailures.hit(who);
            return fail(res, 401, 'missing_token', 'Send "Authorization: Bearer <token>".', { 'WWW-Authenticate': 'Bearer realm="jeeves-mailbox"' });
        }
        const token: MailboxToken | null = findToken(deps.state, guildId, bearer[1]);
        if (!token) {
            authFailures.hit(who);
            return fail(res, 403, 'invalid_token', 'That token is not valid for this server.');
        }

        const taken = tokenLimiter.take(`${guildId}:${token.id}`);
        if (!taken.ok) {
            return fail(res, 429, 'rate_limited', 'Too many letters from this token. Slow down.', { 'Retry-After': String(taken.retryAfterSec) });
        }

        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBody) {
            return fail(res, 413, 'payload_too_large', `The request body may be at most ${maxBody} bytes.`, { Connection: 'close' });
        }
        const raw = await readBody(req, maxBody);
        if (!raw) return fail(res, 413, 'payload_too_large', `The request body may be at most ${maxBody} bytes.`, { Connection: 'close' });

        let json: unknown;
        try {
            json = JSON.parse(raw.toString('utf8'));
        } catch {
            return fail(res, 400, 'invalid_json', 'The request body is not valid JSON.');
        }
        const parsed = parseLetter(json);
        if (!parsed.ok) return fail(res, 400, 'invalid_letter', parsed.message);

        try {
            const result = await deps.deliver(guildId, parsed.letter, token.label);
            touchToken(deps.state, guildId, token.id);
            console.log(`✉️ Mailbox: letter delivered to guild ${guildId} via "${token.label}" (${result.mode}, message ${result.messageId})`);
            sendJson(res, 200, { ok: true, messageId: result.messageId, channelId: result.channelId, guildId, delivery: result.mode });
        } catch (error) {
            if (error instanceof MailboxError) return fail(res, error.status, error.code, error.message);
            console.error(`✉️ Mailbox: delivery failed for guild ${guildId}:`, (error as Error)?.message ?? error);
            fail(res, 502, 'delivery_failed', 'Could not post the letter to Discord.');
        }
    };

    const server = http.createServer((req, res) => {
        handle(req, res).catch(error => {
            console.error('✉️ Mailbox: unexpected error:', (error as Error)?.message ?? error);
            if (!res.headersSent) fail(res, 500, 'internal_error', 'Internal error.');
            else res.end();
        });
    });
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    server.on('close', () => clearInterval(prune));
    return server;
}

/** Start listening; resolves with the server, or null (logged) if the port can't be bound, so the bot itself keeps running. */
export function listenMailbox(server: http.Server, port: number, host: string): Promise<http.Server | null> {
    return new Promise(resolve => {
        server.once('error', error => {
            console.error(`✉️ Mailbox: could not listen on ${host}:${port}: ${(error as Error).message}`);
            resolve(null);
        });
        server.listen(port, host, () => {
            console.log(`✉️ Mailbox listening on http://${host}:${port}/mail/<guildId>`);
            resolve(server);
        });
    });
}

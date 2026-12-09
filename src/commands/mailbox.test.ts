import { mailboxCommand } from './mailbox';
import { configCommand } from './channel-config';
import { findToken, getMailbox } from '../mailbox/store';
import { fakeState } from '../mailbox/testing';

jest.mock('../getWebpage', () => ({ getWebpage: jest.fn() }));

const lastReply = (t: { reply: jest.Mock }): string => t.reply.mock.calls[t.reply.mock.calls.length - 1][0];

function setup(opts: { admin?: boolean; dmFails?: boolean } = {}) {
    const state = fakeState();
    const reply = jest.fn();
    const send = jest.fn(async (_text: string) => { if (opts.dmFails) throw new Error('Cannot send messages to this user'); });
    const channels = [{ id: '555', name: 'post-office' }];
    const message: any = {
        reply, author: { id: 'admin1', send },
        guild: { name: 'The Farm', channels: { cache: { get: (id: string) => channels.find(c => c.id === id), find: (fn: any) => channels.find(fn) } } },
        member: { permissions: { has: () => opts.admin !== false } }
    };
    const run = (...args: string[]) => mailboxCommand.execute({ message, id: 'g1', isDM: false, args }, { state } as any);
    return { state, reply, send, run, message };
}

describe('!config mailbox', () => {
    it('is admin-only', async () => {
        const t = setup({ admin: false });
        await t.run('token', 'create', 'bot');
        expect(t.reply.mock.calls[0][0]).toContain('administrator');
        expect(getMailbox(t.state, 'g1').tokens).toHaveLength(0);
    });

    it('creates a token, DMs the plaintext once, and never posts it in the channel', async () => {
        const t = setup();
        await t.run('token', 'create', 'weather', 'bot');
        const dm = t.send.mock.calls[0][0] as string;
        const secret = /jvm_[A-Za-z0-9_-]{43}/.exec(dm)![0];
        expect(findToken(t.state, 'g1', secret)?.label).toBe('weather bot');
        expect(dm).toContain('Authorization: Bearer');
        expect(dm).toContain('/mail/g1');
        const publicText = t.reply.mock.calls.map(c => c[0]).join('\n');
        expect(publicText).not.toContain(secret);
        expect(publicText).toContain('weather bot');
    });

    it('discards the token if the DM fails', async () => {
        const t = setup({ dmFails: true });
        await t.run('token', 'create', 'bot');
        expect(getMailbox(t.state, 'g1').tokens).toHaveLength(0);
        expect(t.reply.mock.calls[0][0]).toContain('could not DM');
    });

    it('lists and revokes tokens', async () => {
        const t = setup();
        await t.run('token', 'create', 'alpha');
        await t.run('token', 'list');
        expect(lastReply(t)).toContain('alpha');
        expect(lastReply(t)).not.toMatch(/jvm_/);
        await t.run('token', 'revoke', 'alpha');
        expect(getMailbox(t.state, 'g1').tokens).toHaveLength(0);
        await t.run('token', 'revoke', 'alpha');
        expect(lastReply(t)).toContain('No token');
    });

    it('sets and clears the channel, and toggles @everyone', async () => {
        const t = setup();
        await t.run('channel', '#post-office');
        expect(getMailbox(t.state, 'g1').channelId).toBe('555');
        await t.run('channel', 'clear');
        expect(getMailbox(t.state, 'g1').channelId).toBeUndefined();
        await t.run('channel', '#nowhere');
        expect(lastReply(t)).toContain('Could not find');
        await t.run('everyone', 'on');
        expect(getMailbox(t.state, 'g1').allowEveryone).toBe(true);
        await t.run('everyone', 'off');
        expect(getMailbox(t.state, 'g1').allowEveryone).toBe(false);
    });

    it('accepts the slash-style action words', async () => {
        const t = setup();
        await t.run('newtoken', 'slashbot');
        await t.run('tokens');
        await t.run('revoke', 'slashbot');
        expect(getMailbox(t.state, 'g1').tokens).toHaveLength(0);
    });

    it('is reachable as `!config mailbox ...` and shows status by default', async () => {
        const t = setup();
        await configCommand.execute({ message: t.message, id: 'g1', isDM: false, args: ['mailbox'] }, { state: t.state } as any);
        expect(t.reply.mock.calls[0][0]).toContain('Mailbox');
        await configCommand.execute({ message: t.message, id: 'g1', isDM: false, args: ['MAILBOX', 'token', 'create', 'viaconfig'] }, { state: t.state } as any);
        expect(getMailbox(t.state, 'g1').tokens[0].label).toBe('viaconfig');
    });
});

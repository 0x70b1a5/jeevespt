import { ChannelType } from 'discord.js';
import { MailboxError, deliverLetter, resolveMailboxChannel } from './deliver';
import { setAllowEveryone, setMailboxChannel } from './store';
import { fakeState } from './testing';

const letter = { from: 'Rain Bot', to: 'everyone', subject: 'Frost', body: 'Cover the beds.' };

function makeGuild(opts: { members?: string[]; texts?: string[] } = {}) {
    const sent: any[] = [];
    const channels = new Map<string, any>();
    for (const name of opts.texts ?? ['general']) {
        channels.set(`c-${name}`, {
            id: `c-${name}`, name, type: ChannelType.GuildText,
            send: jest.fn(async (payload: any) => { sent.push({ channel: name, ...payload }); return { id: `m-${sent.length}` }; })
        });
    }
    const guild: any = {
        id: 'g1', ownerId: 'owner1', systemChannel: null,
        channels: { cache: { get: (id: string) => channels.get(id), values: () => channels.values() } },
        members: { fetch: jest.fn(async (id: string) => { if (!(opts.members ?? ['u1']).includes(id)) throw new Error('Unknown Member'); return {}; }) }
    };
    return { guild, sent, channels };
}

function setup(guildOpts?: Parameters<typeof makeGuild>[0]) {
    const state = fakeState();
    const g = makeGuild(guildOpts);
    const client: any = { guilds: { cache: { get: (id: string) => (id === 'g1' ? g.guild : undefined) }, fetch: jest.fn(async () => { throw new Error('nope'); }) } };
    return { state, deps: { state, client } as any, ...g };
}

describe('deliverLetter', () => {
    afterEach(() => { delete process.env.TARGET_CHANNEL_NAME; });

    it('posts only the raw embed, with no commentary, and returns the message id', async () => {
        const t = setup();
        const result = await deliverLetter(t.deps, 'g1', letter, 'rain');
        expect(result).toEqual({ messageId: 'm-1', channelId: 'c-general', mode: 'raw' });
        expect(t.sent[0]).not.toHaveProperty('content');
        expect(t.sent[0].embeds).toHaveLength(1);
        expect(t.sent[0].embeds[0].description).toBe('Cover the beds.');
        expect(t.sent[0].embeds[0].footer.text).toContain('rain');
    });

    it('does not ping for "everyone" unless an admin enabled it', async () => {
        const t = setup();
        await deliverLetter(t.deps, 'g1', letter, 'rain');
        expect(t.sent[0].allowedMentions).toEqual({ parse: [], users: [], roles: [], repliedUser: false });
        expect(t.sent[0].content ?? '').not.toMatch(/@(everyone|here)/);

        setAllowEveryone(t.state, 'g1', true);
        await deliverLetter(t.deps, 'g1', letter, 'rain');
        expect(t.sent[1].content).toBe('@everyone');
        expect(t.sent[1].allowedMentions.parse).toEqual(['everyone']);
        expect(t.sent[1].allowedMentions.roles).toEqual([]);
    });

    it('mentions only the addressed user, and rejects non-members', async () => {
        const t = setup({ members: ['111111111111111111'] });
        await deliverLetter(t.deps, 'g1', { ...letter, to: '111111111111111111' }, 'rain');
        expect(t.sent[0].content).toBe('<@111111111111111111>');
        expect(t.sent[0].allowedMentions.users).toEqual(['111111111111111111']);
        await expect(deliverLetter(t.deps, 'g1', { ...letter, to: '222222222222222222' }, 'rain'))
            .rejects.toMatchObject({ status: 404, code: 'recipient_not_found' });
    });

    it('addresses the owner for "admin"', async () => {
        const t = setup();
        await deliverLetter(t.deps, 'g1', { ...letter, to: 'admin' }, 'rain');
        expect(t.sent[0].content).toBe('<@owner1>');
        expect(t.sent[0].allowedMentions.users).toEqual(['owner1']);
    });

    it('posts a letter addressed to Jeeves as the raw embed, with no mentions', async () => {
        const t = setup();
        await deliverLetter(t.deps, 'g1', { ...letter, to: 'Jeeves' }, 'rain');
        expect(t.sent[0]).not.toHaveProperty('content');
        expect(t.sent[0].embeds[0].description).toBe('Cover the beds.');
        expect(t.sent[0].allowedMentions.users).toEqual([]);
    });

    it('fails clearly for an unknown guild, a bad "to", or no channel', async () => {
        const t = setup();
        await expect(deliverLetter(t.deps, 'g9', letter, 'x')).rejects.toMatchObject({ status: 404, code: 'guild_not_found' });
        await expect(deliverLetter(t.deps, 'g1', { ...letter, to: 'Fr. Mike' }, 'x')).rejects.toMatchObject({ status: 400, code: 'invalid_to' });
        const empty = setup({ texts: [] });
        await expect(deliverLetter(empty.deps, 'g1', letter, 'x')).rejects.toBeInstanceOf(MailboxError);
    });
});

describe('resolveMailboxChannel', () => {
    afterEach(() => { delete process.env.TARGET_CHANNEL_NAME; });

    it('prefers the configured channel, then TARGET_CHANNEL_NAME, then an "all" channel, then any text channel', () => {
        const t: any = setup({ texts: ['alpha', 'beta', 'gamma', 'delta'] });
        expect(resolveMailboxChannel(t.deps, t.guild).name).toBe('alpha');
        t.state.getConfig('g1').channelMemberships.set('c-gamma', { responseFrequency: 'all' });
        expect(resolveMailboxChannel(t.deps, t.guild).name).toBe('gamma');
        process.env.TARGET_CHANNEL_NAME = 'beta';
        expect(resolveMailboxChannel(t.deps, t.guild).name).toBe('beta');
        setMailboxChannel(t.state, 'g1', 'c-delta');
        expect(resolveMailboxChannel(t.deps, t.guild).name).toBe('delta');
        setMailboxChannel(t.state, 'g1', 'c-deleted');
        expect(resolveMailboxChannel(t.deps, t.guild).name).toBe('beta');
    });
});

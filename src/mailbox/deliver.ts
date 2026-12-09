import { ChannelType } from 'discord.js';
import { BotState } from '../state';
import { getMailbox } from './store';
import {
    Letter, MAILBOX_SYSTEM_ADDENDUM, Recipient, buildLetterEmbed, buildLetterPrompt,
    neutralizeMassMentions, parseRecipient
} from './letter';

/** Discord's message content limit. */
const CONTENT_LIMIT = 2000;
/** How long to wait for the LLM before posting the plain fallback. */
const COMPOSE_TIMEOUT_MS = 90_000;

/** A failure with an HTTP status and a machine-readable code. */
export class MailboxError extends Error {
    constructor(public status: number, public code: string, message: string) {
        super(message);
    }
}

export interface DeliverDeps {
    state: BotState;
    /** discord.js Client, or anything shaped like one (tests). */
    client: { guilds: { cache: { get(id: string): any }; fetch(id: string): Promise<any> }; user?: { id: string } | null };
    /**
     * Ask the model (the guild's selected model, in its persona) to relay the letter. `system`
     * is appended to the persona prompt. No tools, no web search. Returns null/throws on failure.
     */
    compose(guildId: string, system: string, prompt: string): Promise<string | null>;
}

export interface DeliveryResult {
    messageId: string;
    channelId: string;
    /** 'llm' when Jeeves wrote the message, 'raw' when the model failed and a plain note was posted. */
    mode: 'llm' | 'raw';
}

function canSend(channel: any, me: any): boolean {
    if (!channel || channel.type !== ChannelType.GuildText || typeof channel.send !== 'function') return false;
    if (!me || typeof channel.permissionsFor !== 'function') return true;
    const perms = channel.permissionsFor(me);
    return !!perms && perms.has('ViewChannel') && perms.has('SendMessages') && perms.has('EmbedLinks');
}

/**
 * Where letters go: the `!config mailbox channel`, else TARGET_CHANNEL_NAME (the bot's usual
 * channel for muse/learning), else a channel set to respond to every message, else the
 * server's system channel, else the first text channel the bot can post in.
 */
export function resolveMailboxChannel(deps: DeliverDeps, guild: any): any | null {
    const me = guild.members?.me ?? null;
    const channels = guild.channels?.cache;
    const texts: any[] = channels ? [...channels.values()].filter((c: any) => c.type === ChannelType.GuildText) : [];
    const mailbox = getMailbox(deps.state, guild.id);

    const candidates: any[] = [];
    if (mailbox.channelId) candidates.push(channels?.get(mailbox.channelId));
    // A configured channel that was deleted or became unwritable falls through to the defaults,
    // so letters still arrive.
    if (process.env.TARGET_CHANNEL_NAME) candidates.push(texts.find(c => c.name === process.env.TARGET_CHANNEL_NAME));
    const memberships = deps.state.getAllChannelMemberships(guild.id, false);
    for (const [channelId, m] of memberships) {
        if (m.responseFrequency === 'all') candidates.push(channels?.get(channelId));
    }
    candidates.push(guild.systemChannel);
    candidates.push(...texts);
    return candidates.find(c => canSend(c, me)) ?? null;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** Post `letter` to the guild's mailbox channel. Throws MailboxError for client-visible problems. */
export async function deliverLetter(deps: DeliverDeps, guildId: string, letter: Letter, tokenLabel?: string): Promise<DeliveryResult> {
    const recipient: Recipient | null = parseRecipient(letter.to);
    if (!recipient) {
        throw new MailboxError(400, 'invalid_to',
            '"to" must be one of: "everyone" (the server\'s members), "admin" (the owner), "jeeves", or a Discord user id.');
    }

    let guild: any = deps.client.guilds.cache.get(guildId);
    if (!guild) {
        try { guild = await deps.client.guilds.fetch(guildId); } catch { guild = null; }
    }
    if (!guild) throw new MailboxError(404, 'guild_not_found', 'Jeeves is not in that server.');

    const channel = resolveMailboxChannel(deps, guild);
    if (!channel) throw new MailboxError(404, 'channel_not_found', 'No channel is available to post letters in. Set one with `!config mailbox channel #channel`.');

    // Who gets pinged, and the real mention text placed at the top of the message.
    let mention = '';
    const users: string[] = [];
    let parse: ('everyone')[] = [];
    if (recipient.kind === 'user') {
        try {
            await guild.members.fetch(recipient.userId);
        } catch {
            throw new MailboxError(404, 'recipient_not_found', 'That user is not a member of the server.');
        }
        mention = `<@${recipient.userId}>`;
        users.push(recipient.userId);
    } else if (recipient.kind === 'admin') {
        if (guild.ownerId) { mention = `<@${guild.ownerId}>`; users.push(guild.ownerId); }
    } else if (recipient.kind === 'members' && getMailbox(deps.state, guildId).allowEveryone) {
        mention = '@everyone';
        parse = ['everyone'];
    }

    let text: string | null = null;
    try {
        const prompt = buildLetterPrompt(letter, recipient);
        text = await withTimeout(deps.compose(guildId, MAILBOX_SYSTEM_ADDENDUM, prompt), COMPOSE_TIMEOUT_MS);
    } catch (error) {
        console.error(`✉️ Mailbox: LLM relay failed for guild ${guildId}:`, (error as Error)?.message ?? error);
    }
    text = text ? neutralizeMassMentions(text.trim()) : null;
    const fallback = !text;
    if (!text) {
        text = recipient.kind === 'jeeves'
            ? 'A letter has arrived for me, though I cannot compose a reply just now. The particulars are below.'
            : 'A letter has arrived, though I am unable to put it in my own words just now. The particulars are below.';
    }
    const prefix = recipient.kind === 'jeeves' ? '' : mention ? `${mention} ` : '';
    let content = prefix + text;
    if (content.length > CONTENT_LIMIT) content = `${content.slice(0, CONTENT_LIMIT - 1)}…`;

    const sent = await channel.send({
        content,
        embeds: [buildLetterEmbed(letter, tokenLabel)],
        // Nothing but the intended recipient can be pinged, whatever the letter or model said.
        allowedMentions: { parse, users: recipient.kind === 'jeeves' ? [] : users, roles: [], repliedUser: false }
    });
    return { messageId: sent.id, channelId: channel.id, mode: fallback ? 'raw' : 'llm' };
}

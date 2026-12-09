import { ChannelType } from 'discord.js';
import { BotState } from '../state';
import { getMailbox } from './store';
import { Letter, Recipient, buildLetterEmbed, parseRecipient } from './letter';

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
}

export interface DeliveryResult {
    messageId: string;
    channelId: string;
    /** Always 'raw': letters are posted as the raw embed, with no model-written commentary. */
    mode: 'raw';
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

    // No model call: the message carries only the recipient's mention (if any) above the raw
    // letter embed, so no tokens are spent and nothing repeats the letter's contents.
    const content = recipient.kind === 'jeeves' ? '' : mention;

    const sent = await channel.send({
        // Omit content entirely when there is no mention: the embed alone is the letter.
        ...(content ? { content } : {}),
        embeds: [buildLetterEmbed(letter, tokenLabel)],
        // Nothing but the intended recipient can be pinged, whatever the letter says.
        allowedMentions: { parse, users: recipient.kind === 'jeeves' ? [] : users, roles: [], repliedUser: false }
    });
    return { messageId: sent.id, channelId: channel.id, mode: 'raw' };
}

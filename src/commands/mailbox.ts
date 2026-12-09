import { Command, CommandContext, CommandDependencies } from './types';
import { commandUtils, isAdmin } from './utils';
import {
    MAX_LABEL_LENGTH, createToken, getMailbox, revokeToken, setAllowEveryone, setMailboxChannel
} from '../mailbox/store';

/** Where senders reach the endpoint, for display: MAILBOX_PUBLIC_URL (your reverse proxy), else a placeholder. */
function endpointUrl(guildId: string): string {
    const base = (process.env.MAILBOX_PUBLIC_URL || 'https://<your-host>').replace(/\/+$/, '');
    return `${base}/mail/${guildId}`;
}

export function curlExample(guildId: string, token = '<token>'): string {
    return [
        `curl -X POST ${endpointUrl(guildId)} \\`,
        `  -H "Authorization: Bearer ${token}" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -d '{"from":"Rain Gauge Bot","onBehalfOf":"The Farm","to":"everyone","subject":"Frost tonight","body":"Low of 24F expected; cover the beds."}'`
    ].join('\n');
}

const USAGE =
    '**Mailbox**: lets bots post letters that Jeeves reads out (administrators only).\n' +
    '• `!config mailbox` — show the settings\n' +
    '• `!config mailbox channel #chan` (or `channel clear`) — where letters are posted\n' +
    '• `!config mailbox everyone on|off` — whether a letter "to everyone" really pings @everyone (default off)\n' +
    '• `!config mailbox token create <label>` — make a token for one sending bot (the secret is DMed to you once)\n' +
    '• `!config mailbox token list` — list tokens\n' +
    '• `!config mailbox token revoke <label or id>`';

/** Normalise `token create` / `newtoken` etc. into one action word, plus the remaining args. */
function parseAction(args: string[]): { action: string; rest: string[] } {
    const [first = 'status', second, ...more] = args;
    const a = first.toLowerCase();
    if (a === 'token' || a === 'tokens') {
        const b = (second ?? 'list').toLowerCase();
        if (['create', 'new', 'add', 'make'].includes(b)) return { action: 'create', rest: more };
        if (['list', 'ls'].includes(b)) return { action: 'list', rest: more };
        if (['revoke', 'remove', 'delete', 'rm'].includes(b)) return { action: 'revoke', rest: more };
        return { action: 'unknown', rest: [] };
    }
    if (a === 'newtoken') return { action: 'create', rest: args.slice(1) };
    if (a === 'revoke') return { action: 'revoke', rest: args.slice(1) };
    return { action: a, rest: args.slice(1) };
}

export const mailboxCommand: Command = {
    names: ['mailbox'],
    requiresGuild: true,
    description: 'Let bots send letters through Jeeves: set the channel, and manage sending tokens (admins only). Also `!config mailbox ...`.',
    category: 'Admin',
    ephemeral: true,
    options: [
        {
            name: 'action', description: 'What to do', type: 'string', required: false,
            choices: [
                { name: 'status', value: 'status' },
                { name: 'channel (set where letters are posted)', value: 'channel' },
                { name: 'everyone (allow real @everyone pings)', value: 'everyone' },
                { name: 'newtoken (create a sending token)', value: 'newtoken' },
                { name: 'tokens (list tokens)', value: 'tokens' },
                { name: 'revoke (remove a token)', value: 'revoke' }
            ]
        },
        { name: 'value', description: 'Channel, on/off, or token label/id', type: 'string', required: false, rest: true }
    ],
    examples: [
        '!config mailbox',
        '!config mailbox channel #post-office',
        '!config mailbox token create weather-bot',
        '!config mailbox token list',
        '!config mailbox token revoke weather-bot',
        '!config mailbox everyone on'
    ],
    async execute(ctx: CommandContext, deps: CommandDependencies) {
        const { message } = ctx;
        if (!isAdmin(message)) {
            await commandUtils.reply(message, 'You must be a server administrator to manage the mailbox.');
            return;
        }
        const guildId = ctx.id;
        const { action, rest } = parseAction(ctx.args);
        const mailbox = () => getMailbox(deps.state, guildId);

        switch (action) {
            case 'status': {
                const m = mailbox();
                const where = m.channelId ? `<#${m.channelId}>` : 'not set (falls back to my usual channel)';
                await message.reply(
                    `✉️ **Mailbox**\n• Endpoint: \`POST ${endpointUrl(guildId)}\`\n• Channel: ${where}\n` +
                    `• Real @everyone for letters to everyone: **${m.allowEveryone ? 'on' : 'off'}**\n` +
                    `• Tokens: **${m.tokens.length}** (\`!config mailbox token list\`)\n\n${USAGE}`
                );
                return;
            }
            case 'channel': {
                const input = rest.join(' ').trim();
                if (!input) {
                    await commandUtils.reply(message, 'Usage: `!config mailbox channel #channel` (or `channel clear`).');
                    return;
                }
                if (['clear', 'none', 'off', 'default', 'reset'].includes(input.toLowerCase())) {
                    setMailboxChannel(deps.state, guildId, undefined);
                    await commandUtils.reply(message, 'Mailbox channel cleared; letters go to my usual channel.');
                    return;
                }
                const channelId = commandUtils.getChannelIdFromName(message, input);
                if (!channelId) {
                    await commandUtils.reply(message, `Could not find channel "${input}".`);
                    return;
                }
                setMailboxChannel(deps.state, guildId, channelId);
                await commandUtils.reply(message, `✅ Letters will be posted in <#${channelId}>.`);
                return;
            }
            case 'everyone': {
                const v = (rest[0] ?? '').toLowerCase();
                if (!['on', 'off', 'true', 'false', 'yes', 'no'].includes(v)) {
                    await commandUtils.reply(message, `Usage: \`!config mailbox everyone on|off\`. Currently **${mailbox().allowEveryone ? 'on' : 'off'}**.`);
                    return;
                }
                const on = ['on', 'true', 'yes'].includes(v);
                setAllowEveryone(deps.state, guildId, on);
                await commandUtils.reply(message, on
                    ? '✅ Letters addressed to everyone will now ping @everyone. Only holders of a token can do this; revoke any you do not trust.'
                    : '✅ Letters addressed to everyone will not ping anyone.');
                return;
            }
            case 'create': {
                const label = rest.join(' ').trim();
                if (!label) {
                    await commandUtils.reply(message, `Usage: \`!config mailbox token create <label>\` (label up to ${MAX_LABEL_LENGTH} characters, e.g. the bot's name).`);
                    return;
                }
                const created = createToken(deps.state, guildId, label, message.author.id);
                if (!created.ok) {
                    await commandUtils.reply(message, created.error);
                    return;
                }
                try {
                    await message.author.send(
                        `🔑 **Mailbox token "${created.entry.label}"** (id \`${created.entry.id}\`) for **${message.guild?.name ?? 'your server'}**\n` +
                        `||${created.token}||\n` +
                        `This is the only time it will be shown; I keep just a hash. It works only for this server. Send it as \`Authorization: Bearer <token>\`.\n` +
                        `\`\`\`\n${curlExample(guildId, created.token)}\n\`\`\`` +
                        `Valid \`to\` values: \`everyone\`, \`admin\`, \`jeeves\`, or a Discord user id.`
                    );
                } catch {
                    // Never fall back to posting the secret where others can read it.
                    revokeToken(deps.state, guildId, created.entry.id);
                    await commandUtils.reply(message, 'I could not DM you the token (are your DMs from server members closed?), so I discarded it. Open your DMs and try again.');
                    return;
                }
                await commandUtils.reply(message, `✅ Created token **${created.entry.label}** (id \`${created.entry.id}\`). I have sent the secret to you by DM; it is shown only once.`);
                return;
            }
            case 'list': {
                const tokens = mailbox().tokens;
                if (!tokens.length) {
                    await commandUtils.reply(message, 'No mailbox tokens yet. Create one with `!config mailbox token create <label>`.');
                    return;
                }
                const lines = tokens.map(t =>
                    `• **${t.label}** (\`${t.id}\`) — created <t:${Math.floor(t.createdAt / 1000)}:R> by <@${t.createdBy}>` +
                    (t.lastUsedAt ? `, last used <t:${Math.floor(t.lastUsedAt / 1000)}:R>` : ', never used'));
                await message.reply(`🔑 **Mailbox tokens**\n${lines.join('\n')}`);
                return;
            }
            case 'revoke': {
                const ref = rest.join(' ').trim();
                if (!ref) {
                    await commandUtils.reply(message, 'Usage: `!config mailbox token revoke <label or id>`.');
                    return;
                }
                const removed = revokeToken(deps.state, guildId, ref);
                await commandUtils.reply(message, removed
                    ? `✅ Revoked token **${removed.label}** (\`${removed.id}\`); it stops working immediately.`
                    : `No token with label or id "${ref}". See \`!config mailbox token list\`.`);
                return;
            }
            default:
                await commandUtils.reply(message, USAGE);
        }
    }
};

export const mailboxCommands: Command[] = [mailboxCommand];

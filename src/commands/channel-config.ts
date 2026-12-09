import { Command, CommandContext, CommandDependencies } from './types';
import { commandUtils } from './utils';
import { BotConfig, ResponseFrequency } from '../state';
import { mailboxCommand } from './mailbox';

const VALID_FREQUENCIES = ['all', 'ambient', 'mentions', 'none'] as const;

const FREQUENCY_MAP: Record<string, ResponseFrequency> = {
    'all': ResponseFrequency.EveryMessage,
    'ambient': ResponseFrequency.Ambient,
    'mentions': ResponseFrequency.WhenMentioned,
    'none': ResponseFrequency.None
};

const FREQUENCY_DESCRIPTIONS: Record<string, string> = {
    'all': 'respond to every message',
    'ambient': 'join the conversation when I have something worth saying (see Sociability in `/settings`), and always answer when mentioned or replied to',
    'mentions': 'only respond when mentioned',
    'none': 'ignore all messages'
};

/**
 * !config - Configure channel membership
 */
export const configCommand: Command = {
    names: ['config'],
    requiresGuild: true,
    description: 'Show channel config, or set how the bot responds in a channel.',
    category: 'Configuration',
    ephemeral: true,
    options: [
        { name: 'channel', description: 'Channel to configure', type: 'channel', required: false },
        {
            name: 'frequency', description: 'How often to respond', type: 'string', required: false,
            choices: [
                { name: 'all (every message)', value: 'all' },
                { name: 'ambient (join in when worthwhile)', value: 'ambient' },
                { name: 'mentions (only when mentioned)', value: 'mentions' },
                { name: 'none (ignore)', value: 'none' }
            ]
        }
    ],
    examples: ['!config', '!config #general ambient', '!config #random mentions', '!config mailbox (letters from bots; see !mailbox)'],
    async execute(ctx: CommandContext, deps: CommandDependencies) {
        // `!config mailbox ...` manages the bot-to-Jeeves mailbox (commands/mailbox.ts).
        if (ctx.args[0]?.toLowerCase() === 'mailbox') {
            await mailboxCommand.execute({ ...ctx, args: ctx.args.slice(1) }, deps);
            return;
        }
        // Show current configuration if no args
        if (ctx.args.length === 0) {
            await showChannelConfiguration(ctx, deps);
            return;
        }

        // Show usage if only one arg
        if (ctx.args.length < 2) {
            await commandUtils.reply(
                ctx.message,
                `Usage: \`!config <#channel> <responseFrequency>\`\n` +
                `Response frequencies: \`all\`, \`ambient\`, \`mentions\`, \`none\`\n` +
                `Example: \`!config #general all\` - respond to every message in #general\n` +
                `Example: \`!config #chat ambient\` - join in when there's something worth saying\n` +
                `Example: \`!config #random mentions\` - only respond when mentioned in #random\n` +
                `Example: \`!config #off-topic none\` - ignore messages in #off-topic\n` +
                `Mailbox for bot letters (admins): \`!config mailbox\` shows its commands`
            );
            return;
        }

        const channelName = ctx.args[0];
        const frequencyStr = ctx.args[1].toLowerCase();

        // Validate response frequency
        if (!VALID_FREQUENCIES.includes(frequencyStr as any)) {
            await commandUtils.reply(
                ctx.message,
                `Invalid response frequency: \`${frequencyStr}\`\n${ctx.args.join()}\n` +
                `Valid options: ${VALID_FREQUENCIES.map(f => `\`${f}\``).join(', ')}`
            );
            return;
        }

        // Find the channel
        const channelId = commandUtils.getChannelIdFromName(ctx.message, channelName);
        if (!channelId) {
            await commandUtils.reply(ctx.message, `Could not find channel "${channelName}".`);
            return;
        }

        const responseFrequency = FREQUENCY_MAP[frequencyStr];
        deps.state.setChannelMembership(ctx.id, ctx.isDM, channelId, { responseFrequency });

        const channel = ctx.message.guild!.channels.cache.get(channelId);
        const channelMention = channel ? `<#${channelId}>` : channelName;
        const behaviorDescription = FREQUENCY_DESCRIPTIONS[frequencyStr];

        await commandUtils.reply(
            ctx.message,
            `Configured ${channelMention} to **${responseFrequency}** mode.\n` +
            `I will ${behaviorDescription} in that channel.`
        );
    }
};

/**
 * Show current channel configuration
 */
async function showChannelConfiguration(ctx: CommandContext, deps: CommandDependencies): Promise<void> {
    const memberships = deps.state.getAllChannelMemberships(ctx.id, ctx.isDM);
    const voice = describeChannelVoice(deps.state.getConfig(ctx.id, ctx.isDM));

    if (memberships.size === 0 && !voice) {
        await commandUtils.reply(
            ctx.message,
            `No channels are currently configured.\n` +
            `Use \`!config <#channel> <responseFrequency>\` to configure a channel.\n` +
            `Response frequencies: \`all\`, \`ambient\`, \`mentions\`, \`none\``
        );
        return;
    }

    let configList = '📋 **Channel Configuration:**\n\n';
    for (const [channelId, membership] of memberships) {
        const channel = ctx.message.guild!.channels.cache.get(channelId);
        const channelName = channel ? `<#${channelId}>` : `Unknown (${channelId})`;
        configList += `• ${channelName}: **${membership.responseFrequency}**\n`;
    }
    if (voice) configList += `\n${voice}\n`;

    await ctx.message.reply(configList);
}

/** "🔊 Voice here: on in #a, off in #b · 🔉 by default: off", or '' when no channel has its own. */
export function describeChannelVoice(config: BotConfig): string {
    const on: string[] = [], off: string[] = [];
    for (const [channelId, own] of Object.entries(config.channelSettings ?? {})) {
        if (typeof own.useVoiceResponse === 'boolean') (own.useVoiceResponse ? on : off).push(`<#${channelId}>`);
    }
    if (!on.length && !off.length) return '';
    const parts = [on.length && `on in ${on.join(', ')}`, off.length && `off in ${off.join(', ')}`].filter(Boolean);
    return `🔊 **Voice here:** ${parts.join('; ')} · 🔉 **by default:** ${config.useVoiceResponse ? 'on' : 'off'} (change either in \`/settings\`, Features, from that channel)`;
}

// Export channel config commands
export const channelConfigCommands: Command[] = [
    configCommand
];

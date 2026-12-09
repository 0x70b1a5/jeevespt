/**
 * Shared types for state management
 */

export enum ResponseFrequency {
    None = 'none',
    EveryMessage = 'all',
    WhenMentioned = 'mentions',
    /** Join in when there's something worth saying (see chat/ambient.ts). */
    Ambient = 'ambient'
}

export interface ChannelMembershipConfig {
    responseFrequency: ResponseFrequency;
}

export interface AutotranslateChannel {
    channelId: string;
    language: string;
}

export interface AutotranslateUser {
    userId: string;
    language: string;
}

export interface LearningTracker {
    lastQuestionTimes: Map<string, number>;
    dailyQuestionCount: Map<string, number>;
    lastResetDate: string;
}

export interface ReactionHistory {
    emoji: string;
    timestamp: number;
    messageContent: string;
    channelId: string;
}

export interface ReactionTracker {
    recentReactions: ReactionHistory[];
}

export interface ScheduledReminder {
    id: string;
    userId: string;
    channelId: string;
    content: string;
    triggerTime: Date;
    recurring?: {
        interval: number;
        type: 'daily' | 'weekly' | 'custom';
    };
    isDM: boolean;
    /**
     * Set when the bot scheduled this itself to check in on the user (the
     * schedule_followup tool): it asks about `about` in the channel, in
     * character, instead of posting a plain reminder.
     */
    followup?: { about: string };
}

/**
 * Structured recurrence rule produced by the natural-language task parser.
 * Absent on one-shot tasks.
 */
export type TaskRecurrence =
    | { type: 'interval'; intervalMs: number }
    | { type: 'daily'; hour: number; minute: number }
    | { type: 'weekly'; dayOfWeek: number; hour: number; minute: number }
    | { type: 'monthly'; dayOfMonth: number; hour: number; minute: number };

export interface ScheduledTask {
    id: string;
    userId: string;
    channelId: string;
    isDM: boolean;
    /** What the agent should actually do when fired. */
    instructions: string;
    /** Original schedule phrase the user typed, for display. */
    rawScheduleText: string;
    nextRun: Date;
    recurrence?: TaskRecurrence;
    createdAt: Date;
    lastRun?: Date;
    /** Consecutive failed agent runs; resets on success. */
    consecutiveFailures: number;
    /** True after MAX_TASK_FAILURES consecutive failures; no further runs until manually cancelled. */
    paused: boolean;
}

export type BotMode = 'jeeves' | 'tokipona' | 'whisper' | 'customprompt' | 'lugso';

export const THINKING_EFFORTS = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingEffort = typeof THINKING_EFFORTS[number];

/** One sending credential for the mailbox endpoint. Only the SHA-256 hash of the secret is stored. */
export interface MailboxToken {
    /** Short public id, shown in `!config mailbox token list`; usable to revoke. */
    id: string;
    /** Human label, e.g. the bot that holds the token. Unique per guild (case-insensitive). */
    label: string;
    /** Hex SHA-256 of the plaintext token. */
    hash: string;
    createdAt: number;
    createdBy: string;
    lastUsedAt?: number;
}

/** Per-guild settings of the mailbox (POST /mail/:guildId) feature; see src/mailbox/. */
export interface MailboxConfig {
    /** Channel letters are posted in; unset falls back to the bot's usual channel. */
    channelId?: string;
    /** Letters "to everyone" ping @everyone only when this is on. */
    allowEveryone: boolean;
    tokens: MailboxToken[];
}

export interface BotConfig {
    mode: BotMode;
    messageLimit: number;
    temperature: number;
    maxResponseLength: number;
    shouldSaveData: boolean;
    responseDelayMs: number;
    museInterval: number;
    shouldMuseRegularly: boolean;
    model: string;
    allowDMs: boolean;
    useVoiceResponse: boolean;
    reactionModeEnabled: boolean;
    reactionChannels: string[];
    learningEnabled: boolean;
    learningSubjects: string[];
    channelMemberships: Map<string, ChannelMembershipConfig>;
    autotranslateChannels: AutotranslateChannel[];
    autotranslateUsers: AutotranslateUser[];
    transcriptionSpeedScalar: number;
    /** When enabled, only admins can change settings/run commands */
    adminMode: boolean;
    /** Commands that non-admins can still run when adminMode is enabled */
    commandWhitelist: string[];
    /** When enabled, adds 3000 thinking tokens to LLM API calls */
    extendedThinking: boolean;
    /** Claude effort (output_config.effort) on models that take it; 'auto' = high with extended thinking, else the model default */
    thinkingEffort: ThinkingEffort;
    /** When enabled, grants the model the server-side web_search tool */
    webSearchEnabled: boolean;
    /** Maximum web searches the model may perform per response */
    webSearchMaxUses: number;
    /** 0–1: how much of the conversation the bot takes part in unprompted (ambient channels) */
    sociability: number;
    /** Channels with no explicit /config behave as ambient */
    ambientEverywhere: boolean;
    /** Ambient decisions are made and logged, but nothing is posted */
    ambientShadow: boolean;
    /** Chat context starts after this time (ms); set when the persona changes */
    contextResetAt: number;
    /**
     * Channels' own values for per-channel settings (`perChannel` in
     * settings/schema.ts), by channel id then setting key. A channel without
     * one follows the server-wide field. Replace it, never mutate it: configs
     * may share the default object.
     */
    channelSettings: Record<string, Record<string, boolean>>;
    /** Mailbox endpoint settings. Replace, never mutate: configs may share the default object. */
    mailbox: MailboxConfig;
}

// Valid Anthropic Claude models
export const VALID_ANTHROPIC_MODELS = [
    // Current models
    'claude-sonnet-4-5-20250929',
    'claude-sonnet-4-5',
    'claude-haiku-4-5-20251001',
    'claude-haiku-4-5',
    'claude-opus-4-1-20250805',
    'claude-opus-4-1',
    // Legacy models
    'claude-sonnet-4-20250514',
    'claude-sonnet-4-0',
    'claude-3-7-sonnet-20250219',
    'claude-3-7-sonnet-latest',
    'claude-opus-4-20250514',
    'claude-opus-4-0',
] as const;

export function isValidAnthropicModel(model: string): boolean {
    return VALID_ANTHROPIC_MODELS.includes(model as any);
}

/** Whether this model id should be served by the xAI (Grok) API. */
export function isXaiModel(model: string): boolean {
    return model.startsWith('grok-');
}

/** Whether this model id should be served by the Poolside API. */
export function isPoolsideModel(model: string): boolean {
    return model.startsWith('poolside/');
}

// Valid xAI Grok models (static fallback; !model also fetches live list)
export const VALID_XAI_MODELS = [
    'grok-4.5',
    'grok-4.3',
    'grok-4.20-0309-reasoning',
    'grok-4.20-0309-non-reasoning',
    'grok-4',
    'grok-3',
    'grok-3-mini',
    'grok-3-fast',
    'grok-3-mini-fast',
    'grok-2',
    'grok-2-latest',
] as const;

export function isValidXaiModel(model: string): boolean {
    return VALID_XAI_MODELS.includes(model as any) || isXaiModel(model);
}

// Valid Poolside models (static fallback; !model also fetches live list)
export const VALID_POOLSIDE_MODELS = [
    'poolside/laguna-m.1',
    'poolside/laguna-xs-2.1',
    'poolside/laguna-s-2.1',
] as const;

export function isValidPoolsideModel(model: string): boolean {
    return VALID_POOLSIDE_MODELS.includes(model as any) || isPoolsideModel(model);
}

/**
 * Whether this model id should be served by Amazon Bedrock (Amazon Ergo).
 * Bedrock only accepts Ergo through a cross-Region inference profile — the base
 * `amazon.ergo-1.0` id is rejected — so only `global.`/`us.` profile ids route here.
 */
export function isErgoModel(model: string): boolean {
    return /^(global|us)\.amazon\.ergo-/.test(model);
}

// Valid Amazon Ergo models on Bedrock (inference profile ids; no live listing endpoint)
export const VALID_ERGO_MODELS = [
    'global.amazon.ergo-1.0',
    'us.amazon.ergo-1.0',
] as const;

export function isValidErgoModel(model: string): boolean {
    return VALID_ERGO_MODELS.includes(model as any) || isErgoModel(model);
}

/** Combined static model list used when live API fetch is unavailable. */
export const VALID_MODELS = [
    ...VALID_ANTHROPIC_MODELS,
    ...VALID_XAI_MODELS,
    ...VALID_POOLSIDE_MODELS,
    ...VALID_ERGO_MODELS,
] as const;

export function isValidModel(model: string): boolean {
    return isValidAnthropicModel(model) || isValidXaiModel(model) || isValidPoolsideModel(model) || isValidErgoModel(model);
}

/**
 * Amazon Bedrock (Amazon Ergo) client setup and the pieces of Ergo's API
 * contract that the rest of the bot needs to know about.
 *
 * Auth is IAM: the AWS SDK reads AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
 * (and optional AWS_SESSION_TOKEN) from the environment. Region comes from
 * BEDROCK_REGION (default us-west-2) so the leftover AWS_POLLY_REGION is not
 * reused. With no credentials the client is simply not created: the bot starts
 * normally, other providers are unaffected, and choosing Ergo fails with
 * BEDROCK_NOT_CONFIGURED_MESSAGE.
 */

import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import type { ThinkingEffort } from '../state/types';

/** The one method of the SDK client that generate.ts uses (also what tests mock). */
export interface BedrockClientLike {
    send(command: any): Promise<any>;
}

export const DEFAULT_BEDROCK_REGION = 'us-west-2';

/**
 * Ergo always reasons, and reasoning is billed against the output limit: below
 * this the model can spend the whole budget thinking and return an empty answer.
 */
export const ERGO_MIN_OUTPUT_TOKENS = 8192;

export const BEDROCK_NOT_CONFIGURED_MESSAGE =
    'Amazon Ergo needs AWS credentials, and none are configured on the bot yet ' +
    '(AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY). Your current model is unchanged.';

export class BedrockNotConfiguredError extends Error {
    constructor(message = BEDROCK_NOT_CONFIGURED_MESSAGE) {
        super(message);
        this.name = 'BedrockNotConfiguredError';
    }
}

/** Whether IAM credentials for Bedrock are present in the environment. */
export function isBedrockConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
    return Boolean(env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim());
}

/** Region for Bedrock calls (BEDROCK_REGION, default us-west-2). */
export function bedrockRegion(env: NodeJS.ProcessEnv = process.env): string {
    return env.BEDROCK_REGION?.trim() || DEFAULT_BEDROCK_REGION;
}

/** A Bedrock Runtime client, or undefined when no credentials are configured. */
export function createBedrockClient(env: NodeJS.ProcessEnv = process.env): BedrockClientLike | undefined {
    if (!isBedrockConfigured(env)) return undefined;
    return new BedrockRuntimeClient({
        region: bedrockRegion(env),
        maxAttempts: 4,
        requestHandler: { requestTimeout: 360000 }
    });
}

/**
 * Reasoning effort to send to Ergo. It always reasons — "none" is a 400 — so
 * there is always a value: the user's effort if they picked one, else `high`
 * with extended thinking on, else `medium`.
 */
export function ergoReasoningEffort(
    effort: ThinkingEffort | undefined,
    extendedThinking: boolean
): Exclude<ThinkingEffort, 'auto'> {
    if (effort && effort !== 'auto') return effort;
    return extendedThinking ? 'high' : 'medium';
}

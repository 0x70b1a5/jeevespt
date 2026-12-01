/**
 * Multi-provider LLM generation (Anthropic Claude + xAI Grok + Poolside + Amazon Ergo).
 *
 * Routes by model id: `grok-*` → xAI Responses API; `poolside/*` → Poolside chat completions;
 * `global.amazon.ergo-*` / `us.amazon.ergo-*` → Amazon Bedrock Converse API (IAM auth);
 * everything else → Anthropic.
 *
 * Agent loop: when `tools` are supplied, each provider keeps calling the model —
 * running whatever tools it asks for and feeding the results back — until it
 * stops on its own (or hits `maxSteps`, at which point it's told to wrap up).
 * Each provider speaks its native tool protocol; only the loop shape is shared.
 */

import OpenAI from 'openai';
import { Anthropic } from '@anthropic-ai/sdk';
import type {
    ContentBlock,
    MessageCreateParamsNonStreaming,
    MessageParam,
    Tool,
    ToolResultBlockParam,
    ToolUnion,
    ToolUseBlock
} from '@anthropic-ai/sdk/resources/messages';
import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { isXaiModel, isPoolsideModel, isErgoModel, ThinkingEffort } from '../state/types';
import {
    BedrockClientLike,
    BedrockNotConfiguredError,
    ERGO_MIN_OUTPUT_TOKENS,
    ergoReasoningEffort
} from './bedrock';
import { effortForModel, modelSupportsTemperature, modelThinksByDefault, modelUsesAdaptiveThinking } from '../commands/constants';

export interface ChatMessage {
    role: 'user' | 'assistant' | 'system';
    content: string;
}

export interface GenerateOptions {
    model: string;
    system?: string;
    messages: { role: string; content: string }[];
    maxTokens: number;
    temperature?: number;
    /** Anthropic extended thinking; no-op on xAI (Grok reasons natively). */
    extendedThinking?: boolean;
    /** Claude output_config.effort on models that take it; 'auto' follows extendedThinking. */
    effort?: ThinkingEffort;
    webSearchEnabled?: boolean;
    webSearchMaxUses?: number;
    /** Client-side tools the model may call; enables the agent loop. */
    tools?: LlmTool[];
    /** Cap on model round-trips per generation (default DEFAULT_MAX_STEPS). */
    maxSteps?: number;
}

export interface GenerateResult {
    content: string | null;
    sources: Map<string, string>;
    searchesPerformed: number;
    /** Client-side tool invocations across the whole loop. */
    toolCalls: number;
}

/** A client-side tool, described once and translated per provider. */
export interface LlmTool {
    name: string;
    description: string;
    /** JSON Schema for the tool's input object. */
    parameters: Record<string, unknown>;
    /** Returns text for the model. Throwing is fine — the error is reported to the model. */
    run(input: any): Promise<string>;
}

/**
 * Safety valve, not a budget: the model decides when it's done, this only stops
 * a runaway loop. On the last step tools are disabled so it must answer.
 */
export const DEFAULT_MAX_STEPS = 20;

export interface LlmClients {
    anthropic: Anthropic;
    xai: OpenAI;
    poolside?: OpenAI; // Poolside API (OpenAI-compatible)
    bedrock?: BedrockClientLike; // Amazon Bedrock Runtime (IAM); absent until AWS credentials are configured
}

/**
 * Generate a completion from the appropriate provider for `options.model`.
 */
export async function generateText(
    clients: LlmClients,
    options: GenerateOptions
): Promise<GenerateResult> {
    if (isXaiModel(options.model)) {
        return generateWithXai(clients.xai, options);
    }
    if (isPoolsideModel(options.model)) {
        if (!clients.poolside) {
            throw new Error(`Poolside client not initialized for model: ${options.model}`);
        }
        return generateWithPoolside(clients.poolside, options);
    }
    if (isErgoModel(options.model)) {
        if (!clients.bedrock) {
            throw new BedrockNotConfiguredError();
        }
        return generateWithBedrock(clients.bedrock, options);
    }
    return generateWithAnthropic(clients.anthropic, options);
}

/** Run one tool call; failures become error text for the model rather than exceptions. */
async function runTool(
    tools: LlmTool[],
    name: string,
    input: unknown
): Promise<{ output: string; isError: boolean }> {
    const tool = tools.find(t => t.name === name);
    if (!tool) return { output: `Unknown tool: ${name}`, isError: true };
    console.log(`🔧 Tool call: ${name} ${JSON.stringify(input).slice(0, 200)}`);
    try {
        return { output: await tool.run(input ?? {}), isError: false };
    } catch (error: any) {
        console.error(`❌ Tool ${name} failed:`, error);
        return { output: `Tool error: ${error?.message ?? String(error)}`, isError: true };
    }
}

/** The reply hit the output cap, so whatever text came back is cut off. */
function warnTruncated(model: string, limit: number): void {
    console.warn(`⚠️ ${model} hit the ${limit}-token output cap — reply is truncated`);
}

function parseToolArguments(raw: string | undefined): unknown {
    try {
        return raw ? JSON.parse(raw) : {};
    } catch {
        return {};
    }
}

/**
 * Folds per-response results into one. A new turn's text supersedes the last —
 * text beside a tool call is narration ("let me check…"), and the final turn
 * carries the answer — except continuations of a paused turn, which pick up
 * mid-stream and are appended. Sources and counts accumulate across all turns.
 */
class ResultAccumulator {
    private text = '';
    readonly sources = new Map<string, string>();
    searchesPerformed = 0;
    toolCalls = 0;

    add(turn: GenerateResult, continuesPreviousTurn = false): void {
        const part = turn.content ?? '';
        if (continuesPreviousTurn) {
            this.text += part;
        } else if (part.trim()) {
            this.text = part;
        }
        for (const [url, title] of turn.sources) this.sources.set(url, title);
        this.searchesPerformed += turn.searchesPerformed;
    }

    result(): GenerateResult {
        const text = this.text.trim();
        return {
            content: text || null,
            sources: this.sources,
            searchesPerformed: this.searchesPerformed,
            toolCalls: this.toolCalls
        };
    }
}

async function generateWithAnthropic(
    anthropic: Anthropic,
    options: GenerateOptions
): Promise<GenerateResult> {
    const messages: MessageParam[] = options.messages
        .map(msg => ({
            role: msg.role === 'assistant' ? 'assistant' as const : 'user' as const,
            content: msg.content
        }))
        .filter(m => Boolean(m.content));

    const apiOptions: MessageCreateParamsNonStreaming = {
        model: options.model,
        messages,
        max_tokens: options.maxTokens,
        system: options.system || ''
    };

    const effort = effortForModel(options.model, options.effort, Boolean(options.extendedThinking));
    if (effort) apiOptions.output_config = { effort };

    if (options.extendedThinking) {
        // budget_tokens is rejected on Opus 4.7+/5.x, Sonnet 5 and Fable; depth is effort.
        apiOptions.thinking = modelUsesAdaptiveThinking(options.model)
            ? { type: 'adaptive' }
            : { type: 'enabled', budget_tokens: 3000 };
    } else if (
        options.temperature !== undefined &&
        modelSupportsTemperature(options.model)
    ) {
        apiOptions.temperature = options.temperature;
    }
    // Thinking shares max_tokens with the reply; without headroom a small cap
    // (e.g. ambient replies) is eaten by reasoning and the text stops mid-sentence.
    if (options.extendedThinking || modelThinksByDefault(options.model)) {
        apiOptions.max_tokens = options.maxTokens + 3000;
    }

    const tools: ToolUnion[] = [];
    if (options.webSearchEnabled) {
        tools.push({
            type: 'web_search_20250305',
            name: 'web_search',
            max_uses: options.webSearchMaxUses ?? 5
        });
    }
    const clientTools = options.tools ?? [];
    for (const tool of clientTools) {
        tools.push({
            name: tool.name,
            description: tool.description,
            input_schema: tool.parameters as Tool['input_schema']
        });
    }
    if (tools.length) apiOptions.tools = tools;

    const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
    const acc = new ResultAccumulator();
    let paused = false;

    for (let step = 1; step <= maxSteps; step++) {
        const request: MessageCreateParamsNonStreaming = { ...apiOptions, messages: [...messages] };
        if (step === maxSteps && clientTools.length) {
            request.tool_choice = { type: 'none' };
        }

        const completion = await anthropic.messages.create(request);
        acc.add(parseAnthropicResponse(completion.content), paused);
        paused = false;
        if (completion.stop_reason === 'max_tokens') warnTruncated(options.model, request.max_tokens);

        if (completion.stop_reason === 'pause_turn') {
            // Server-side tool loop (web search) hit its iteration limit;
            // sending the partial turn back lets the model resume where it left off.
            messages.push({ role: 'assistant', content: completion.content });
            paused = true;
            continue;
        }
        if (completion.stop_reason !== 'tool_use') break;

        const toolUses = completion.content.filter((b): b is ToolUseBlock => b.type === 'tool_use');
        if (!toolUses.length) break;

        messages.push({ role: 'assistant', content: completion.content });
        const results: ToolResultBlockParam[] = [];
        // Sequential on purpose: tools like fetch_webpage drive a shared headless browser.
        for (const use of toolUses) {
            const { output, isError } = await runTool(clientTools, use.name, use.input);
            acc.toolCalls++;
            results.push({ type: 'tool_result', tool_use_id: use.id, content: output, is_error: isError });
        }
        messages.push({ role: 'user', content: results });
    }

    return acc.result();
}

function parseAnthropicResponse(blocks: ContentBlock[]): GenerateResult {
    const textParts: string[] = [];
    const sources = new Map<string, string>();
    let searchesPerformed = 0;

    for (const block of blocks) {
        if (block.type === 'text') {
            textParts.push(block.text);
            if (Array.isArray(block.citations)) {
                for (const citation of block.citations) {
                    if (citation.type === 'web_search_result_location' && citation.url) {
                        sources.set(citation.url, citation.title || citation.url);
                    }
                }
            }
        } else if (block.type === 'server_tool_use' && block.name === 'web_search') {
            searchesPerformed++;
        }
    }

    // Concatenate directly: web-search responses arrive fragmented into many
    // blocks split mid-sentence at citation boundaries, each carrying its own
    // spacing — any separator here injects breaks into the middle of prose.
    // Untrimmed: a paused turn resumes mid-sentence, so edge whitespace matters
    // (ResultAccumulator trims the final text).
    const text = textParts.join('');
    return {
        content: text.trim() ? text : null,
        sources,
        searchesPerformed,
        toolCalls: 0
    };
}

async function generateWithXai(
    xai: OpenAI,
    options: GenerateOptions
): Promise<GenerateResult> {
    // Stateless multi-turn: we manage history ourselves (matches Anthropic path).
    const input: any[] = [];

    if (options.system) {
        input.push({ role: 'system', content: options.system });
    }

    for (const msg of options.messages) {
        if (!msg.content) continue;
        const role = msg.role === 'assistant' ? 'assistant' : msg.role === 'system' ? 'system' : 'user';
        input.push({ role, content: msg.content });
    }

    const apiOptions: any = {
        model: options.model,
        input,
        store: false,
        max_output_tokens: options.extendedThinking
            ? options.maxTokens + 3000
            : options.maxTokens
    };

    if (options.temperature !== undefined) {
        apiOptions.temperature = options.temperature;
    }

    const tools: any[] = [];
    if (options.webSearchEnabled) {
        tools.push({ type: 'web_search' });
    }
    const clientTools = options.tools ?? [];
    for (const tool of clientTools) {
        tools.push({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters });
    }
    if (tools.length) apiOptions.tools = tools;

    const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
    const acc = new ResultAccumulator();

    for (let step = 1; step <= maxSteps; step++) {
        const request = { ...apiOptions, input: [...input] };
        if (step === maxSteps && clientTools.length) {
            request.tool_choice = 'none';
        }

        const response: any = await xai.responses.create(request);
        acc.add(parseXaiResponse(response));
        if (response.incomplete_details?.reason === 'max_output_tokens') {
            warnTruncated(options.model, request.max_output_tokens);
        }

        const output: any[] = Array.isArray(response.output) ? response.output : [];
        const calls = output.filter(item => item?.type === 'function_call');
        if (!calls.length) break;

        // Echo the model's own turn back (store:false means the server keeps nothing).
        input.push(...output.filter(item => item?.type === 'function_call' || item?.type === 'message'));
        for (const call of calls) {
            const { output: result } = await runTool(clientTools, call.name, parseToolArguments(call.arguments));
            acc.toolCalls++;
            input.push({ type: 'function_call_output', call_id: call.call_id, output: result });
        }
    }

    return acc.result();
}

function parseXaiResponse(response: any): GenerateResult {
    const sources = new Map<string, string>();
    let searchesPerformed = 0;
    let text = '';

    // Prefer the convenience field when present
    if (typeof response.output_text === 'string' && response.output_text.trim()) {
        text = response.output_text.trim();
    }

    const output: any[] = Array.isArray(response.output) ? response.output : [];
    for (const item of output) {
        if (item?.type === 'web_search_call' || item?.type === 'server_tool_use') {
            searchesPerformed++;
        }
        if (item?.type === 'message' && Array.isArray(item.content)) {
            for (const part of item.content) {
                if (part.type === 'output_text' && typeof part.text === 'string') {
                    if (!text) text += part.text;
                    if (Array.isArray(part.annotations)) {
                        for (const ann of part.annotations) {
                            if (ann.url) {
                                sources.set(ann.url, ann.title || ann.url);
                            }
                        }
                    }
                }
            }
        }
    }

    // Top-level citations array (URLs only)
    if (Array.isArray(response.citations)) {
        for (const url of response.citations) {
            if (typeof url === 'string' && !sources.has(url)) {
                sources.set(url, url);
            }
        }
    }

    // server_side_tool_usage may report search counts
    const usage = response.server_side_tool_usage || response.serverSideToolUsage;
    if (usage && typeof usage === 'object') {
        const web = usage.web_search ?? usage.WEB_SEARCH ?? usage.SERVER_SIDE_TOOL_WEB_SEARCH;
        if (typeof web === 'number' && web > searchesPerformed) {
            searchesPerformed = web;
        }
    }

    text = text.trim();
    return {
        content: text || null,
        sources,
        searchesPerformed,
        toolCalls: 0
    };
}

/**
 * Generate with the Poolside API — OpenAI-compatible chat completions.
 *
 * Web search is a no-op here: Poolside has no server-side web search tool, and
 * its chat API rejects any tool type other than `function`. Client tools
 * (which are `function` tools) work normally.
 */
async function generateWithPoolside(
    poolside: OpenAI,
    options: GenerateOptions
): Promise<GenerateResult> {
    const messages: any[] =
        options.messages
            .map(msg => ({
                role: msg.role === 'assistant' ? 'assistant' as const : 'user' as const,
                content: msg.content
            }))
            .filter(m => Boolean(m.content));

    if (options.system) {
        messages.unshift({ role: 'system', content: options.system });
    }

    const apiOptions: any = {
        model: options.model,
        messages,
        max_tokens: options.maxTokens
    };

    if (options.temperature !== undefined) {
        apiOptions.temperature = options.temperature;
    }

    const clientTools = options.tools ?? [];
    if (clientTools.length) {
        apiOptions.tools = clientTools.map(tool => ({
            type: 'function',
            function: { name: tool.name, description: tool.description, parameters: tool.parameters }
        }));
    }

    const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
    const acc = new ResultAccumulator();

    for (let step = 1; step <= maxSteps; step++) {
        const request = { ...apiOptions, messages: [...messages] };
        if (step === maxSteps && clientTools.length) {
            request.tool_choice = 'none';
        }

        const response: any = await poolside.chat.completions.create(request);
        acc.add(parsePoolsideResponse(response));
        if (response.choices?.[0]?.finish_reason === 'length') warnTruncated(options.model, request.max_tokens);

        const message = response.choices?.[0]?.message;
        const calls: any[] = message?.tool_calls ?? [];
        if (!calls.length) break;

        messages.push({ role: 'assistant', content: message.content ?? null, tool_calls: calls });
        for (const call of calls) {
            const { output } = await runTool(clientTools, call.function?.name, parseToolArguments(call.function?.arguments));
            acc.toolCalls++;
            messages.push({ role: 'tool', tool_call_id: call.id, content: output });
        }
    }

    return acc.result();
}

function parsePoolsideResponse(response: any): GenerateResult {
    const text = (response.choices?.[0]?.message?.content || '').trim();
    return {
        content: text || null,
        sources: new Map(),
        searchesPerformed: 0,
        toolCalls: 0
    };
}

/**
 * Whether Bedrock rejected `reasoning_effort` as an unknown request field.
 * The Converse docs don't spell out how Ergo takes reasoning effort (the
 * Chat Completions API calls it `reasoning_effort`), so we send it in
 * `additionalModelRequestFields` and, if Bedrock refuses it, retry without.
 */
function isReasoningFieldRejection(error: any): boolean {
    const name = error?.name ?? '';
    const message = String(error?.message ?? '');
    return /Validation/i.test(name) && /reasoning_effort|additionalModelRequestFields|unknown field|extraneous/i.test(message);
}

/** Flips to false (for this process) once a call succeeds only after Bedrock rejected the reasoning_effort field. */
let sendReasoningEffort = true;

/** Test hook: restore the default of sending reasoning_effort. */
export function resetBedrockReasoningState(): void {
    sendReasoningEffort = true;
}

/** Merge consecutive same-role turns and make the conversation start with a user turn (Converse requires both). */
function toConverseMessages(messages: { role: string; content: string }[]): any[] {
    const out: { role: 'user' | 'assistant'; content: any[] }[] = [];
    for (const msg of messages) {
        if (!msg.content) continue;
        const role = msg.role === 'assistant' ? 'assistant' as const : 'user' as const;
        const last = out[out.length - 1];
        if (last && last.role === role) {
            last.content.push({ text: msg.content });
        } else {
            out.push({ role, content: [{ text: msg.content }] });
        }
    }
    if (out.length && out[0].role === 'assistant') {
        out.unshift({ role: 'user', content: [{ text: '(earlier conversation omitted)' }] });
    }
    return out;
}

/** Plain text of one Converse reply (reasoning blocks are not part of the answer). */
function parseBedrockResponse(response: any): GenerateResult {
    const blocks: any[] = response?.output?.message?.content ?? [];
    const text = blocks
        .filter(b => typeof b?.text === 'string')
        .map(b => b.text)
        .join('')
        .trim();
    return { content: text || null, sources: new Map(), searchesPerformed: 0, toolCalls: 0 };
}

/**
 * Generate with Amazon Ergo on Bedrock via the Converse API (IAM / SigV4, handled
 * by the AWS SDK). Ergo always reasons, so: a reasoning effort is always sent
 * (never "none"), the output limit is floored at ERGO_MIN_OUTPUT_TOKENS for every
 * call, and temperature is left to the model. Server-side web search is not
 * offered; client tools are passed as Converse `toolSpec`s.
 */
async function generateWithBedrock(
    bedrock: BedrockClientLike,
    options: GenerateOptions
): Promise<GenerateResult> {
    const messages = toConverseMessages(options.messages);
    const clientTools = options.tools ?? [];

    const baseInput: any = {
        modelId: options.model,
        inferenceConfig: { maxTokens: Math.max(ERGO_MIN_OUTPUT_TOKENS, options.maxTokens) }
    };
    const effort = ergoReasoningEffort(options.effort, Boolean(options.extendedThinking));
    if (clientTools.length) {
        baseInput.toolConfig = {
            tools: clientTools.map(tool => ({
                toolSpec: {
                    name: tool.name,
                    description: tool.description,
                    inputSchema: { json: tool.parameters }
                }
            })),
            toolChoice: { auto: {} }
        };
    }

    const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
    const acc = new ResultAccumulator();

    for (let step = 1; step <= maxSteps; step++) {
        const input: any = { ...baseInput, messages: [...messages] };
        const system = options.system || '';
        const lastStep = step === maxSteps && clientTools.length > 0;
        // Converse has no tool_choice "none", and toolConfig must stay while the
        // history holds tool blocks — so the last step is told in words to answer.
        const systemText = lastStep
            ? `${system}\n\n[Tool use is no longer available. Answer now with what you have.]`.trim()
            : system;
        if (systemText) input.system = [{ text: systemText }];

        let response: any;
        let triedWithoutEffort = false;
        if (sendReasoningEffort) {
            try {
                response = await bedrock.send(new ConverseCommand({
                    ...input,
                    additionalModelRequestFields: { reasoning_effort: effort }
                }));
            } catch (error: any) {
                if (!isReasoningFieldRejection(error)) throw error;
                console.warn(`⚠️ Bedrock rejected reasoning_effort for ${options.model} (${error?.message}); retrying without it`);
                triedWithoutEffort = true;
            }
        }
        if (!response) {
            response = await bedrock.send(new ConverseCommand(input));
            // Only stop sending the field once the call succeeds without it.
            if (triedWithoutEffort) sendReasoningEffort = false;
        }

        acc.add(parseBedrockResponse(response));
        if (response?.stopReason === 'max_tokens') warnTruncated(options.model, input.inferenceConfig.maxTokens);
        if (response?.stopReason !== 'tool_use' || lastStep) break;

        const message = response.output?.message;
        const toolUses: any[] = (message?.content ?? []).filter((b: any) => b?.toolUse).map((b: any) => b.toolUse);
        if (!toolUses.length) break;

        // Echo the model's own turn back as-is (including any reasoning blocks).
        messages.push(message);
        const results: any[] = [];
        for (const use of toolUses) {
            const { output, isError } = await runTool(clientTools, use.name, use.input);
            acc.toolCalls++;
            results.push({
                toolResult: {
                    toolUseId: use.toolUseId,
                    content: [{ text: output || '(no output)' }],
                    status: isError ? 'error' : 'success'
                }
            });
        }
        messages.push({ role: 'user', content: results });
    }

    return acc.result();
}

/** Append a Sources footer when citations are present (shared formatting). */
export function withSourcesFooter(content: string, sources: Map<string, string>): string {
    if (sources.size === 0) return content;
    const sourceLines = Array.from(sources.entries())
        .map(([url, title]) => `- [${title}](${url})`)
        .join('\n');
    return `${content}\n\n**Sources:**\n${sourceLines}`;
}

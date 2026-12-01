import {
  BEDROCK_NOT_CONFIGURED_MESSAGE,
  DEFAULT_BEDROCK_REGION,
  ERGO_MIN_OUTPUT_TOKENS,
  bedrockRegion,
  createBedrockClient,
  ergoReasoningEffort,
  isBedrockConfigured
} from './bedrock';
import { isErgoModel, isValidModel, VALID_ERGO_MODELS } from '../state/types';

describe('Ergo model ids', () => {
  it('recognises the global and US inference profiles', () => {
    expect(isErgoModel('global.amazon.ergo-1.0')).toBe(true);
    expect(isErgoModel('us.amazon.ergo-1.0')).toBe(true);
    expect(VALID_ERGO_MODELS.every(isValidModel)).toBe(true);
  });

  it('does not claim the uncallable base id or other providers', () => {
    expect(isErgoModel('amazon.ergo-1.0')).toBe(false);
    expect(isErgoModel('grok-4.5')).toBe(false);
    expect(isErgoModel('poolside/laguna-xs-2.1')).toBe(false);
    expect(isErgoModel('claude-sonnet-4-5')).toBe(false);
    expect(isErgoModel('us.anthropic.claude-sonnet-5')).toBe(false);
  });
});

describe('Bedrock configuration', () => {
  it('needs both halves of the IAM access key', () => {
    expect(isBedrockConfigured({})).toBe(false);
    expect(isBedrockConfigured({ AWS_ACCESS_KEY_ID: 'AKIA' })).toBe(false);
    expect(isBedrockConfigured({ AWS_ACCESS_KEY_ID: 'AKIA', AWS_SECRET_ACCESS_KEY: ' ' })).toBe(false);
    expect(isBedrockConfigured({ AWS_ACCESS_KEY_ID: 'AKIA', AWS_SECRET_ACCESS_KEY: 'secret' })).toBe(true);
  });

  it('creates no client without credentials, so startup and other providers are unaffected', () => {
    expect(createBedrockClient({})).toBeUndefined();
  });

  it('creates a client when credentials exist', () => {
    const client = createBedrockClient({ AWS_ACCESS_KEY_ID: 'AKIA', AWS_SECRET_ACCESS_KEY: 'secret' });
    expect(typeof client?.send).toBe('function');
  });

  it('uses BEDROCK_REGION, defaulting to us-west-2, and ignores AWS_POLLY_REGION', () => {
    expect(bedrockRegion({})).toBe(DEFAULT_BEDROCK_REGION);
    expect(DEFAULT_BEDROCK_REGION).toBe('us-west-2');
    expect(bedrockRegion({ AWS_POLLY_REGION: 'eu-west-1' })).toBe('us-west-2');
    expect(bedrockRegion({ BEDROCK_REGION: 'us-east-1' })).toBe('us-east-1');
  });

  it('has a clear not-configured message', () => {
    expect(BEDROCK_NOT_CONFIGURED_MESSAGE).toContain('AWS_ACCESS_KEY_ID');
  });
});

describe('ergoReasoningEffort', () => {
  it('never returns "none" and follows the chosen effort', () => {
    expect(ergoReasoningEffort('low', false)).toBe('low');
    expect(ergoReasoningEffort('max', true)).toBe('max');
    expect(ergoReasoningEffort(undefined, false)).toBe('medium');
    expect(ergoReasoningEffort('auto', false)).toBe('medium');
    expect(ergoReasoningEffort('auto', true)).toBe('high');
  });

  it('floors output at 8192', () => {
    expect(ERGO_MIN_OUTPUT_TOKENS).toBe(8192);
  });
});

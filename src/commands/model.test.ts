import { modelCommand } from './config';

jest.mock('../getWebpage', () => ({ getWebpage: jest.fn() }));

describe('!model with Amazon Ergo', () => {
  const realFetch = global.fetch;
  const savedEnv = { ...process.env };
  let reply: jest.Mock;
  let updateConfig: jest.Mock;
  let ctx: any;
  let deps: any;

  beforeEach(() => {
    // Live model lists fail → static fallback lists
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as any;
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
    reply = jest.fn();
    updateConfig = jest.fn();
    ctx = { message: { reply }, id: 'g1', isDM: false, args: [] };
    deps = { state: { getConfig: jest.fn().mockReturnValue({ model: 'claude-sonnet-4-5' }), updateConfig } };
  });

  afterEach(() => {
    global.fetch = realFetch;
    process.env = { ...savedEnv };
  });

  it('lists Ergo among the models, noting that credentials are missing', async () => {
    await modelCommand.execute(ctx, deps);
    const text = reply.mock.calls[0][0];
    expect(text).toContain('Amazon (Ergo)');
    expect(text).toContain('global.amazon.ergo-1.0');
    expect(text).toContain('us.amazon.ergo-1.0');
    expect(text).toContain('not configured yet');
  });

  it('refuses to select Ergo without AWS credentials, keeping the current model', async () => {
    ctx.args = ['global.amazon.ergo-1.0'];
    await modelCommand.execute(ctx, deps);
    expect(updateConfig).not.toHaveBeenCalled();
    expect(reply.mock.calls[0][0]).toContain('AWS_ACCESS_KEY_ID');
  });

  it('selects Ergo once credentials exist', async () => {
    process.env.AWS_ACCESS_KEY_ID = 'AKIAEXAMPLE';
    process.env.AWS_SECRET_ACCESS_KEY = 'example-secret';
    ctx.args = ['us.amazon.ergo-1.0'];
    await modelCommand.execute(ctx, deps);
    expect(updateConfig).toHaveBeenCalledWith('g1', false, { model: 'us.amazon.ergo-1.0' });
    expect(reply.mock.calls[0][0]).toContain('Amazon Ergo');
  });

  it('still switches other models without AWS credentials', async () => {
    ctx.args = ['grok-4.5'];
    await modelCommand.execute(ctx, deps);
    expect(updateConfig).toHaveBeenCalledWith('g1', false, { model: 'grok-4.5' });
  });
});

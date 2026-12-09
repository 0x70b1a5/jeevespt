import type { BotState } from '../state';

/** Minimal in-memory stand-in for BotState, enough for the mailbox modules. Test helper only. */
export function fakeState(initial: Record<string, any> = {}): BotState & { configs: Map<string, any> } {
    const configs = new Map<string, any>(Object.entries(initial));
    const state: any = {
        configs,
        peekConfig: (id: string) => configs.get(id),
        getConfig: (id: string) => {
            if (!configs.has(id)) configs.set(id, { model: 'claude-sonnet-4-5', channelMemberships: new Map(), mailbox: { allowEveryone: false, tokens: [] } });
            return configs.get(id);
        },
        updateConfig: (id: string, _isDM: boolean, updates: any) => {
            state.getConfig(id);
            configs.set(id, { ...configs.get(id), ...updates });
        },
        getAllChannelMemberships: (id: string) => state.getConfig(id).channelMemberships
    };
    return state;
}

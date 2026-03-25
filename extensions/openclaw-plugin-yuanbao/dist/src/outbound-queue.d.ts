import type { ResolvedYuanbaoAccount } from './types.js';
import type { MessageHandlerContext } from './message-handler/context.js';
export type OutboundQueueStrategy = 'immediate' | 'merge-text';
export type OutboundQueueItem = {
    type: 'text';
    text: string;
} | {
    type: 'media';
    mediaUrl: string;
    text?: string;
};
export type SendTextFn = (text: string) => Promise<{
    ok: boolean;
    error?: string;
}>;
export type SendMediaFn = (mediaUrl: string, text?: string) => Promise<{
    ok: boolean;
    error?: string;
}>;
export interface OutboundQueueSession {
    readonly strategy: OutboundQueueStrategy;
    readonly msgId: string;
    push(item: OutboundQueueItem): Promise<void>;
    flush(): Promise<void>;
    abort(): void;
}
export interface RegisterSessionOptions {
    chatType: 'c2c' | 'group';
    account: ResolvedYuanbaoAccount;
    target: string;
    fromAccount?: string;
    refMsgId?: string;
    ctx: MessageHandlerContext;
    msgId: string;
    sendMediaOverride?: SendMediaFn;
    mergeOnFlush?: boolean;
}
export interface OutboundQueueManager {
    readonly strategy: OutboundQueueStrategy;
    registerSession(sessionKey: string, options: RegisterSessionOptions): OutboundQueueSession;
    getSession(sessionKey: string): OutboundQueueSession | null;
    unregisterSession(sessionKey: string): void;
}
export interface OutboundQueueConfig {
    strategy: OutboundQueueStrategy;
}
export declare function initOutboundQueue(accountId: string, config: OutboundQueueConfig): OutboundQueueManager;
export declare function getOutboundQueue(accountId: string): OutboundQueueManager | null;
export declare function destroyOutboundQueue(accountId: string): void;
export declare function getAllOutboundQueues(): ReadonlyMap<string, OutboundQueueManager>;
//# sourceMappingURL=outbound-queue.d.ts.map
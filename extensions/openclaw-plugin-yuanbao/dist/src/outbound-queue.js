import { createLog } from './logger.js';
import { sendYuanbaoMessage, sendYuanbaoGroupMessage } from './message-handler/outbound.js';
const activeManagers = new Map();
export function initOutboundQueue(accountId, config) {
    const log = createLog('outbound-queue');
    log.info(`[${accountId}] 初始化出站队列管理器，策略: ${config.strategy}`);
    const manager = createManager(config);
    activeManagers.set(accountId, manager);
    return manager;
}
export function getOutboundQueue(accountId) {
    return activeManagers.get(accountId) ?? null;
}
export function destroyOutboundQueue(accountId) {
    if (activeManagers.has(accountId)) {
        activeManagers.delete(accountId);
        const log = createLog('outbound-queue');
        log.info(`[${accountId}] 出站队列管理器已销毁`);
    }
}
export function getAllOutboundQueues() {
    return activeManagers;
}
function createManager(config) {
    const { strategy } = config;
    const sessions = new Map();
    const log = createLog('outbound-queue');
    return {
        strategy,
        registerSession(sessionKey, options) {
            const existing = sessions.get(sessionKey);
            if (existing) {
                log.warn(`[${sessionKey}] 覆盖已有未完成的 session (msgId=${existing.msgId})，先中止旧 session`);
                existing.abort();
            }
            const onComplete = () => sessions.delete(sessionKey);
            const { chatType, account, target, fromAccount, refMsgId, ctx, msgId, sendMediaOverride, mergeOnFlush } = options;
            const sendText = async (text) => {
                try {
                    const result = chatType === 'group'
                        ? await sendYuanbaoGroupMessage({ account, groupCode: target, text, fromAccount, refMsgId, ctx })
                        : await sendYuanbaoMessage({ account, toAccount: target, text, fromAccount, ctx });
                    return { ok: result.ok, error: result.error };
                }
                catch (err) {
                    return { ok: false, error: err instanceof Error ? err.message : String(err) };
                }
            };
            const sendMedia = sendMediaOverride ?? (async (mediaUrl, text) => {
                const fallbackText = text ? `${text}\n${mediaUrl}` : mediaUrl;
                return sendText(fallbackText);
            });
            let session;
            if (mergeOnFlush) {
                session = createMergeOnFlushSession({ sendText, sendMedia }, msgId, onComplete, log);
            }
            else {
                switch (strategy) {
                    case 'immediate':
                        session = createImmediateSession({ sendText, sendMedia }, msgId, onComplete, log);
                        break;
                    case 'merge-text':
                        session = createMergeTextSession({ sendText, sendMedia }, msgId, onComplete, log);
                        break;
                    default:
                        throw new Error(`未知的出站队列策略: ${strategy}`);
                }
            }
            sessions.set(sessionKey, session);
            log.debug(`[${sessionKey}] 注册会话队列，策略: ${mergeOnFlush ? 'mergeOnFlush' : strategy}，msgId: ${msgId}`);
            return session;
        },
        getSession(sessionKey) {
            return sessions.get(sessionKey) ?? null;
        },
        unregisterSession(sessionKey) {
            sessions.delete(sessionKey);
        },
    };
}
function createImmediateSession(callbacks, msgId, onComplete, log) {
    const { sendText, sendMedia } = callbacks;
    let aborted = false;
    let sendChain = Promise.resolve();
    return {
        strategy: 'immediate',
        msgId,
        push(item) {
            if (aborted)
                return Promise.resolve();
            sendChain = sendChain.then(async () => {
                if (aborted)
                    return;
                if (item.type === 'text') {
                    if (!item.text.trim())
                        return;
                    const result = await sendText(item.text);
                    if (!result.ok) {
                        log.error(`immediate 发送文本失败: ${result.error}`);
                    }
                }
                else {
                    const result = await sendMedia(item.mediaUrl, item.text);
                    if (!result.ok) {
                        log.error(`immediate 发送媒体失败: ${result.error}`);
                    }
                }
            });
            return sendChain;
        },
        async flush() {
            await sendChain;
            onComplete();
        },
        abort() {
            aborted = true;
            onComplete();
        },
    };
}
function createMergeOnFlushSession(callbacks, msgId, onComplete, log) {
    const { sendText, sendMedia } = callbacks;
    let aborted = false;
    const collectedTexts = [];
    const collectedMedias = [];
    return {
        strategy: 'immediate',
        msgId,
        push(item) {
            if (aborted)
                return Promise.resolve();
            if (item.type === 'text') {
                if (item.text.trim())
                    collectedTexts.push(item.text);
            }
            else {
                collectedMedias.push({ mediaUrl: item.mediaUrl, text: item.text });
            }
            return Promise.resolve();
        },
        async flush() {
            if (aborted)
                return;
            if (collectedTexts.length > 0) {
                const merged = collectedTexts.join('\n\n');
                collectedTexts.length = 0;
                if (merged.trim()) {
                    const result = await sendText(merged);
                    if (!result.ok) {
                        log.error(`mergeOnFlush 发送合并文本失败: ${result.error}`);
                    }
                }
            }
            for (const media of collectedMedias) {
                if (aborted)
                    break;
                const result = await sendMedia(media.mediaUrl, media.text);
                if (!result.ok) {
                    log.error(`mergeOnFlush 发送媒体失败: ${result.error}`);
                }
            }
            collectedMedias.length = 0;
            onComplete();
        },
        abort() {
            aborted = true;
            collectedTexts.length = 0;
            collectedMedias.length = 0;
            onComplete();
        },
    };
}
function createMergeTextSession(callbacks, msgId, onComplete, log) {
    const { sendText, sendMedia } = callbacks;
    let aborted = false;
    const textBuffer = [];
    let sendChain = Promise.resolve();
    async function flushTextBuffer() {
        if (textBuffer.length === 0)
            return;
        const merged = textBuffer.join('\n\n');
        textBuffer.length = 0;
        if (!merged.trim())
            return;
        const result = await sendText(merged);
        if (!result.ok) {
            log.error(`merge-text 发送合并文本失败: ${result.error}`);
        }
    }
    return {
        strategy: 'merge-text',
        msgId,
        push(item) {
            if (aborted)
                return Promise.resolve();
            sendChain = sendChain.then(async () => {
                if (aborted)
                    return;
                if (item.type === 'text') {
                    if (item.text.trim()) {
                        textBuffer.push(item.text);
                    }
                }
                else {
                    await flushTextBuffer();
                    if (aborted)
                        return;
                    const result = await sendMedia(item.mediaUrl, item.text);
                    if (!result.ok) {
                        log.error(`merge-text 发送媒体失败: ${result.error}`);
                    }
                }
            });
            return sendChain;
        },
        async flush() {
            await sendChain;
            if (aborted)
                return;
            await flushTextBuffer();
            onComplete();
        },
        abort() {
            aborted = true;
            textBuffer.length = 0;
            onComplete();
        },
    };
}
//# sourceMappingURL=outbound-queue.js.map
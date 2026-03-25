import { createLog } from '../logger.js';
import { prepareOutboundContent, buildOutboundMsgBody } from './handlers/index.js';
import { getMember } from '../module/member.js';
import { YUANBAO_OVERFLOW_NOTICE_TEXT, } from './context.js';
import { getOutboundQueue } from '../outbound-queue.js';
export async function sendYuanbaoMessageBody(params) {
    const { toAccount, msgBody, fromAccount, ctx } = params;
    const log = createLog('outbound', ctx?.log);
    if (!ctx?.wsClient) {
        log.error('发送失败: WebSocket 客户端不可用');
        return { ok: false, error: 'wsClient not available' };
    }
    const msgRandom = Math.floor(Math.random() * 4294967295);
    try {
        const result = await ctx.wsClient.sendC2CMessage({
            to_account: toAccount,
            msg_body: msgBody,
            msg_random: msgRandom,
            ...(fromAccount ? { from_account: fromAccount } : {}),
        });
        if (result.code !== 0) {
            log.error(`发送失败: code=${result.code}, message=${result.message}`);
            return { ok: false, error: result.message || `code: ${result.code}` };
        }
        log.info(`[私聊] 发送成功 -> ${toAccount}, code: ${result.code}, msgId: ${result.msgId}`);
        return { ok: true, messageId: result.msgId };
    }
    catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        log.error(`发送异常: ${errMsg}`);
        return { ok: false, error: errMsg };
    }
}
export async function sendYuanbaoMessage(params) {
    const { text, ...rest } = params;
    const items = prepareOutboundContent(text);
    const msgBody = buildOutboundMsgBody(items);
    return sendYuanbaoMessageBody({ ...rest, msgBody });
}
export async function sendYuanbaoGroupMessageBody(params) {
    const { groupCode, msgBody, fromAccount, refMsgId, ctx } = params;
    const log = createLog('outbound', ctx?.log);
    if (!ctx?.wsClient) {
        log.error('发送群消息失败: WebSocket 客户端不可用');
        return { ok: false, error: 'wsClient not available' };
    }
    const msgRandom = String(Math.floor(Math.random() * 4294967295));
    try {
        const result = await ctx.wsClient.sendGroupMessage({
            msg_id: refMsgId,
            group_code: groupCode,
            random: msgRandom,
            msg_body: msgBody,
            ...(fromAccount ? { from_account: fromAccount } : {}),
            ...(refMsgId ? { ref_msg_id: refMsgId } : {}),
        });
        if (result.code !== 0) {
            log.error(`群消息发送失败: code=${result.code}, message=${result.message}, msg=${result.msgId}`);
            return { ok: false, error: result.message || `code: ${result.code}` };
        }
        log.info(`群消息发送成功 -> ${groupCode}, msgId: ${result.msgId}`);
        return { ok: true, messageId: result.msgId };
    }
    catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        log.error(`群消息发送异常: ${errMsg}`);
        return { ok: false, error: errMsg };
    }
}
export async function sendYuanbaoGroupMessage(params) {
    const { text, groupCode, ...rest } = params;
    const items = prepareOutboundContent(text, groupCode, getMember(params.account.accountId));
    const msgBody = buildOutboundMsgBody(items);
    return sendYuanbaoGroupMessageBody({ ...rest, groupCode, msgBody });
}
export async function sendMsgBodyDirect(params) {
    const { account, config, target, msgBody, wsClient, core } = params;
    if (target?.startsWith('group:')) {
        const groupCode = target.slice('group:'.length);
        return sendYuanbaoGroupMessageBody({
            account,
            groupCode,
            msgBody,
            fromAccount: account.botId,
            ctx: {
                account,
                config,
                core,
                log: { info: () => { }, warn: () => { }, error: () => { }, verbose: () => { } },
                wsClient,
            },
        });
    }
    const toAccount = target?.startsWith('direct:') ? target.slice('direct:'.length) : target;
    return sendYuanbaoMessageBody({
        account,
        toAccount,
        msgBody,
        fromAccount: account.botId,
        ctx: {
            account,
            config,
            core,
            log: { info: () => { }, warn: () => { }, error: () => { }, verbose: () => { } },
            wsClient,
        },
    });
}
export async function executeReply(params) {
    const { transport, ctx, account, core, replyRuntime, tableMode, splitFinalText, overflowPolicy, ctxPayload, sessionKey, } = params;
    const rlog = createLog('outbound', ctx.log);
    if (ctx.abortSignal?.aborted) {
        rlog.warn(`[${account.accountId}] 回复已中止，跳过执行`);
        return;
    }
    const L = transport.label;
    const queueManager = getOutboundQueue(account.accountId);
    const session = (queueManager && sessionKey)
        ? queueManager.getSession(sessionKey)
        : null;
    const collectedTexts = [];
    let hasFinalInfo = false;
    await core.channel.reply.dispatchReplyWithBufferedBlockDispatcher({
        ctx: ctxPayload,
        cfg: replyRuntime.config,
        replyOptions: {
            disableBlockStreaming: replyRuntime.disableBlockStreaming,
        },
        dispatcherOptions: {
            deliver: async (payload, info) => {
                if (ctx.abortSignal?.aborted) {
                    rlog.warn(`[${account.accountId}] 回复已中止，停止处理后续回复块`);
                    return;
                }
                if (hasFinalInfo) {
                    rlog.warn(`[${account.accountId}] 出现多次final回复，忽略后续回复 ${payload.text}`);
                }
                if (info.kind === 'final') {
                    hasFinalInfo = true;
                }
                const text = core.channel.text.convertMarkdownTables(payload.text ?? '', tableMode);
                if (session) {
                    if (text.trim()) {
                        await session.push({ type: 'text', text });
                    }
                    const mediaUrls = payload.mediaUrls ?? [];
                    for (const mediaUrl of mediaUrls) {
                        if (mediaUrl) {
                            await session.push({ type: 'media', mediaUrl });
                        }
                    }
                    return;
                }
                if (!text.trim()) {
                    return;
                }
                collectedTexts.push(text);
            },
            onError: (err, info) => {
                if (ctx.abortSignal?.aborted) {
                    rlog.warn(`[${account.accountId}] 回复已中止，忽略 onError`);
                    return;
                }
                rlog.error(`yuanbao ${L}${info.kind} reply failed`, { error: String(err) });
            },
        },
    });
    if (session) {
        await session.flush();
        ctx.statusSink?.({ lastOutboundAt: Date.now() });
        return;
    }
    if (collectedTexts.length === 0) {
        const { fallbackReply } = account;
        if (fallbackReply) {
            rlog.info(`[${L}] AI 未返回回复内容，使用兜底回复`);
            await sendTextReply({ text: fallbackReply, transport, ctx, overflowPolicy, splitFinalText, L, log: rlog });
        }
        else {
            rlog.warn(`[${L}] AI 未返回任何回复内容`);
        }
        return;
    }
    await sendTextReply({ text: collectedTexts.join('\n\n'), transport, ctx, overflowPolicy, splitFinalText, L, log: rlog });
    ctx.statusSink?.({ lastOutboundAt: Date.now() });
}
async function sendTextReply(params) {
    const { text, transport, overflowPolicy, splitFinalText, L, log, groupCode, memberInst } = params;
    const sendChunk = async (chunk) => {
        const items = prepareOutboundContent(chunk, groupCode, memberInst);
        const result = transport.sendItems && items.some(i => i.type !== 'text')
            ? await transport.sendItems({ items })
            : await transport.sendText({ text: chunk });
        if (!result.ok)
            log.error(`[${L}] 发送文本失败: ${result.error}`);
        return result.ok;
    };
    const chunks = splitFinalText(text);
    if (chunks.length <= 1) {
        await sendChunk(text);
        return;
    }
    if (overflowPolicy === 'stop') {
        await sendChunk(chunks[0]);
        await transport.sendText({ text: YUANBAO_OVERFLOW_NOTICE_TEXT });
        return;
    }
    for (const chunk of chunks) {
        if (!await sendChunk(chunk))
            break;
    }
}
//# sourceMappingURL=outbound.js.map
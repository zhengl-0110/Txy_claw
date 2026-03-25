import { execSync } from 'node:child_process';
import { dirname } from 'node:path';
import { resolveDefaultYuanbaoAccountId, resolveYuanbaoAccount } from '../accounts.js';
import { createLog } from '../logger.js';
const log = createLog('upgrade');
function resolveNpmBin() {
    try {
        const result = execSync('which npm', {
            encoding: 'utf8',
            timeout: 5000,
        }).trim();
        if (result)
            return result;
    }
    catch {
    }
    return 'npm';
}
function resolveOpenclawBin() {
    try {
        const result = execSync('which openclaw', {
            encoding: 'utf8',
            timeout: 5000,
        }).trim();
        if (result)
            return result;
    }
    catch {
    }
    return 'openclaw';
}
function makeEnv() {
    const nodeBinDir = dirname(process.execPath);
    const currentPath = process.env.PATH ?? '';
    return {
        ...process.env,
        PATH: currentPath.includes(nodeBinDir)
            ? currentPath
            : `${nodeBinDir}:${currentPath}`,
    };
}
const PLUGIN_ID = 'openclaw-plugin-yuanbao';
const INSTALL_SCRIPT_URL = 'https://static.yuanbao.tencent.com/m/yb-claw/install.sh';
const EXEC_TIMEOUT_MS = 3 * 60 * 1000;
const INSTALL_SCRIPT_TIMEOUT_MS = 5 * 60 * 1000;
function compareStableVersions(a, b) {
    const [aMaj, aMin, aPatch] = a.split('.').map(Number);
    const [bMaj, bMin, bPatch] = b.split('.').map(Number);
    return (aMaj - bMaj) || (aMin - bMin) || (aPatch - bPatch);
}
function isStableVersion(version) {
    return /^\d+\.\d+\.\d+$/.test(version);
}
function fetchLatestStableVersion() {
    const npmBin = resolveNpmBin();
    log.debug('npm 路径', { npmBin, nodeExecPath: process.execPath });
    try {
        const registry = execSync(`"${npmBin}" config get registry`, {
            encoding: 'utf8',
            env: makeEnv(),
            stdio: ['pipe', 'pipe', 'pipe'],
            timeout: 5000,
        }).trim();
        log.debug('当前 npm registry', { registry });
    }
    catch {
        log.debug('无法读取 npm registry 配置');
    }
    log.debug('查询 npm 最新正式版本', { package: PLUGIN_ID });
    try {
        const raw = execSync(`"${npmBin}" view ${PLUGIN_ID} versions --json`, {
            encoding: 'utf8',
            env: makeEnv(),
            stdio: ['pipe', 'pipe', 'pipe'],
            timeout: EXEC_TIMEOUT_MS,
        });
        log.debug('npm view 输出', { raw });
        const parsed = JSON.parse(raw.trim());
        const allVersions = Array.isArray(parsed) ? parsed : [parsed];
        const stable = allVersions.filter(isStableVersion);
        log.debug('npm 版本列表', { total: allVersions.length, stable: stable.length });
        if (stable.length === 0) {
            log.warn('npm 上未找到任何正式发布版本');
            return null;
        }
        const latest = stable.sort(compareStableVersions).at(-1) ?? null;
        log.info('获取到最新正式版本', { latestVersion: latest });
        return latest;
    }
    catch (e) {
        const stderr = extractStderr(e);
        log.error('npm view 执行失败', {
            summary: firstLine(e),
            ...(stderr ? { stderr } : {}),
        });
        return null;
    }
}
function readInstalledVersion(pluginId) {
    log.debug('读取已安装版本', { pluginId });
    try {
        const openclawBin = resolveOpenclawBin();
        log.debug('openclaw 路径', { openclawBin });
        const output = execSync(`"${openclawBin}" plugins list`, {
            encoding: 'utf8',
            env: makeEnv(),
            stdio: ['pipe', 'pipe', 'pipe'],
            timeout: EXEC_TIMEOUT_MS,
        });
        for (const line of output.split('\n')) {
            if (line.toLowerCase().includes(pluginId.toLowerCase())) {
                const match = line.match(/(\d+\.\d+\.\d+(?:-[\w.]+)?)/);
                if (match) {
                    log.debug('已安装版本', { pluginId, version: match[1] });
                    return match[1];
                }
            }
        }
        log.debug('未检测到已安装版本', { pluginId });
        return null;
    }
    catch (e) {
        const stderr = extractStderr(e);
        log.warn('openclaw plugins list 执行失败', {
            summary: firstLine(e),
            ...(stderr ? { stderr } : {}),
        });
        return null;
    }
}
function installPlugin(version) {
    const openclawBin = resolveOpenclawBin();
    log.info('执行安装命令', { command: `"${openclawBin}" plugins install ${PLUGIN_ID}@${version}` });
    try {
        execSync(`"${openclawBin}" plugins install ${PLUGIN_ID}@${version}`, {
            encoding: 'utf8',
            env: makeEnv(),
            stdio: ['pipe', 'pipe', 'pipe'],
            timeout: EXEC_TIMEOUT_MS,
        });
        log.info('安装命令执行完毕');
        return { ok: true };
    }
    catch (e) {
        const stderr = extractStderr(e);
        log.error('安装命令执行失败', {
            summary: firstLine(e),
            ...(stderr ? { stderr } : {}),
        });
        return { ok: false, error: firstLine(e) };
    }
}
function updatePlugin() {
    const openclawBin = resolveOpenclawBin();
    log.info('执行更新命令', { command: `"${openclawBin}" plugins update ${PLUGIN_ID}` });
    try {
        execSync(`"${openclawBin}" plugins update ${PLUGIN_ID}`, {
            encoding: 'utf8',
            env: makeEnv(),
            stdio: ['pipe', 'pipe', 'pipe'],
            timeout: EXEC_TIMEOUT_MS,
        });
        log.info('更新命令执行完毕');
        return { ok: true };
    }
    catch (e) {
        const stderr = extractStderr(e);
        log.warn('更新命令执行失败，将尝试 CDN 重装', {
            summary: firstLine(e),
            ...(stderr ? { stderr } : {}),
        });
        return { ok: false, error: firstLine(e) };
    }
}
function reinstallViaCdn(params) {
    const { appKey, appSecret, token } = params;
    const botToken = (appKey && appSecret) ? `${appKey}:${appSecret}` : token;
    if (!botToken) {
        log.error('CDN 重装缺少认证信息', { hasAppKey: !!appKey, hasAppSecret: !!appSecret, hasToken: !!token });
        return { ok: false, error: '缺少认证信息（token / appKey+appSecret），无法执行重装' };
    }
    const tokenSource = (appKey && appSecret) ? 'appKey:appSecret' : 'token';
    log.info('执行 CDN 重装', { scriptUrl: INSTALL_SCRIPT_URL, tokenSource });
    const cmd = [
        `bash <(curl -fsSL ${INSTALL_SCRIPT_URL})`,
        `--bot-token ${shellQuote(botToken)}`,
    ].join(' ');
    try {
        execSync(cmd, {
            encoding: 'utf8',
            shell: '/bin/bash',
            env: makeEnv(),
            stdio: ['pipe', 'pipe', 'pipe'],
            timeout: INSTALL_SCRIPT_TIMEOUT_MS,
        });
        log.info('CDN 重装脚本执行完毕');
        return { ok: true };
    }
    catch (e) {
        const stderr = extractStderr(e);
        log.error('CDN 重装脚本执行失败', {
            summary: firstLine(e),
            ...(stderr ? { stderr } : {}),
        });
        return { ok: false, error: firstLine(e) };
    }
}
function performUpgrade(config, accountId) {
    const lines = [];
    log.info('开始升级流程');
    const latestVersion = fetchLatestStableVersion();
    if (!latestVersion) {
        log.error('无法获取最新版本，升级流程中止');
        return '❌ 无法从 npm 获取最新版本信息，请检查网络连接或稍后重试。';
    }
    const currentVersion = readInstalledVersion(PLUGIN_ID);
    log.info('版本对比', { currentVersion: currentVersion ?? '(未安装)', latestVersion });
    if (!currentVersion) {
        log.info('插件未安装，执行首次安装', { targetVersion: latestVersion });
        lines.push(`📦 未检测到已安装版本，正在安装 v${latestVersion}...`);
        const installResult = installPlugin(latestVersion);
        const installedVersion = readInstalledVersion(PLUGIN_ID);
        log.info('安装后版本检查', { installedVersion: installedVersion ?? '(未检测到)', expected: latestVersion });
        if (installedVersion === latestVersion) {
            log.info('安装成功', { version: installedVersion });
            lines.push(`✅ 安装成功！当前版本：v${installedVersion}`);
        }
        else if (installResult.ok) {
            log.warn('安装命令成功但版本未确认', { installedVersion });
            lines.push('⚠️ 安装命令已执行，但未能确认版本。请运行 openclaw plugins list 检查。');
        }
        else {
            log.error('安装失败', { error: installResult.error });
            lines.push('❌ 自动安装失败，请在 OpenClaw 上手动进行安装。');
        }
        return lines.join('\n');
    }
    if (isStableVersion(currentVersion) && currentVersion === latestVersion) {
        log.info('已是最新正式版本，跳过升级', { version: latestVersion });
        return `✅ 当前已是最新正式版本（v${latestVersion}），无需更新。`;
    }
    log.info('发现可用更新，开始升级', { from: currentVersion, to: latestVersion });
    lines.push(`🔄 当前版本 v${currentVersion} → 目标版本 v${latestVersion}，开始升级...`);
    updatePlugin();
    const afterUpdateVersion = readInstalledVersion(PLUGIN_ID);
    log.info('常规升级后版本检查', { afterUpdateVersion: afterUpdateVersion ?? '(未检测到)', expected: latestVersion });
    if (afterUpdateVersion === latestVersion) {
        log.info('常规升级成功', { from: currentVersion, to: afterUpdateVersion });
        lines.push(`✅ 升级成功！v${currentVersion} → v${afterUpdateVersion}`);
        return lines.join('\n');
    }
    log.warn('常规升级未达到目标版本，回退到 CDN 脚本重装', {
        afterUpdateVersion: afterUpdateVersion ?? currentVersion,
        targetVersion: latestVersion,
    });
    lines.push('⚙️ 常规升级失败，尝试通过脚本安装...');
    const resolvedAccountId = accountId ?? resolveDefaultYuanbaoAccountId(config);
    log.debug('解析账号信息', { accountId: resolvedAccountId });
    const resolvedAccount = resolveYuanbaoAccount({
        cfg: config,
        accountId: resolvedAccountId,
    });
    const { appKey, appSecret, token } = resolvedAccount;
    lines.push('执行openclaw plugins update失败，尝试重新安装最新版本，预计2分钟后自动升级成功，请稍后确认是否能正常使用');
    reinstallViaCdn({ appKey, appSecret, token });
    const finalVersion = readInstalledVersion(PLUGIN_ID);
    log.info('CDN 重装后版本检查', { finalVersion: finalVersion ?? '(未检测到)', expected: latestVersion });
    if (finalVersion === latestVersion) {
        log.info('CDN 重装升级成功', { from: currentVersion, to: finalVersion });
        lines.push(`✅ 升级成功，已更新至v${finalVersion}`);
    }
    else {
        log.error('所有升级方式均失败', { currentVersion, latestVersion, finalVersion: finalVersion ?? '(未检测到)' });
        lines.push('❌ 自动升级失败，请在 OpenClaw 上手动进行更新。');
    }
    return lines.join('\n');
}
export const UPGRADE_COMMAND_NAMES = ['/yuanbao-upgrade', '/yuanbaobot-upgrade'];
function makeUpgradeCommand(name, description) {
    return {
        name,
        description,
        requireAuth: false,
        handler: (ctx) => {
            const text = performUpgrade(ctx.config, ctx.accountId);
            return { text };
        },
    };
}
export const yuanbaoUpgradeCommand = makeUpgradeCommand(UPGRADE_COMMAND_NAMES[0].slice(1), '升级 openclaw-plugin-yuanbao 插件到最新正式版本');
export const yuanbaobotUpgradeCommand = makeUpgradeCommand(UPGRADE_COMMAND_NAMES[1].slice(1), '升级 openclaw-plugin-yuanbao 插件到最新正式版本（别名）');
function shellQuote(value) {
    return `'${value.replace(/'/g, '\'\\\'\'')}'`;
}
function firstLine(e) {
    if (e instanceof Error) {
        const { stderr } = e;
        if (stderr) {
            const stderrStr = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr);
            const trimmed = stderrStr.trim();
            if (trimmed)
                return trimmed.split('\n')[0];
        }
        return e.message.split('\n')[0] ?? String(e);
    }
    return String(e).split('\n')[0];
}
function extractStderr(e) {
    if (!(e instanceof Error))
        return undefined;
    const { stderr } = e;
    if (!stderr)
        return undefined;
    const s = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr);
    return s.trim() || undefined;
}
//# sourceMappingURL=upgrade.js.map
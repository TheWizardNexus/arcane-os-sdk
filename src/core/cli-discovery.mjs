import {access, constants, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Is from 'strong-type';

const is = new Is(false);

function homeDirectory(env = process.env) {
    return env.HOME || env.USERPROFILE || os.homedir();
}

async function isExecutableCandidate(candidate, platform = process.platform) {
    if (!is.string(candidate) || !candidate.trim()) return false;
    try {
        const info = await stat(candidate);
        if (!info.isFile()) return false;
        if (platform !== 'win32') {
            await access(candidate, constants.X_OK);
        }
        return true;
    } catch {
        return false;
    }
}

async function isExistingPath(candidate) {
    try {
        await stat(candidate);
        return true;
    } catch {
        return false;
    }
}

function searchDirectoriesForCli(names, {env = process.env, platform = process.platform, extraDirs = []} = {}) {
    const dirs = [];
    const envPath = env.PATH ?? env.Path ?? '';
    const delimiter = platform === 'win32' ? ';' : ':';
    for (const part of envPath.split(delimiter)) {
        const trimmed = part.trim();
        if (trimmed && !dirs.includes(trimmed)) dirs.push(trimmed);
    }
    const home = homeDirectory(env);
    if (platform === 'win32') {
        const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
        const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
        const standardWinDirs = [
            path.join(localAppData, 'Programs', 'antigravity', 'bin'),
            path.join(home, '.gemini', 'antigravity', 'bin'),
            path.join(home, '.local', 'bin'),
            path.join(appData, 'npm'),
            path.join(localAppData, 'Microsoft', 'WinGet', 'Links')
        ];
        for (const dir of standardWinDirs) {
            if (!dirs.includes(dir)) dirs.push(dir);
        }
    } else {
        const standardPosixDirs = [
            path.join(home, '.gemini', 'antigravity', 'bin'),
            path.join(home, '.local', 'bin'),
            path.join(home, '.npm-global', 'bin'),
            '/opt/homebrew/bin',
            '/usr/local/bin'
        ];
        for (const dir of standardPosixDirs) {
            if (!dirs.includes(dir)) dirs.push(dir);
        }
    }
    for (const dir of extraDirs) {
        if (is.string(dir) && dir.trim() && !dirs.includes(dir.trim())) {
            dirs.push(dir.trim());
        }
    }

    const candidates = [];
    const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    for (const dir of dirs) {
        for (const baseName of names) {
            const hasExt = Boolean(path.extname(baseName));
            if (hasExt) {
                candidates.push(path.join(dir, baseName));
            } else {
                for (const ext of extensions) {
                    candidates.push(path.join(dir, `${baseName}${ext}`));
                }
            }
        }
    }
    return candidates;
}

/**
 * Locate an existing user-installed CLI binary via explicit path, PATH, or
 * standard OS install directories. Never downloads, installs, or bundles tools.
 * @param {string | string[]} names
 * @param {{ explicitPath?: string, env?: Record<string, string>, platform?: string, extraDirs?: string[] }} [options]
 * @returns {Promise<{ installed: boolean, executablePath: string | null, source: 'explicit' | 'path-or-standard' | null }>}
 */
export async function findUserExecutable(names, options = {}) {
    const {explicitPath, env = process.env, platform = process.platform, extraDirs = []} = options ?? {};
    const list = (is.array(names) ? names : [names]).filter(function validName(entry) {
        return is.string(entry) && entry.trim();
    });

    if (is.string(explicitPath) && explicitPath.trim()) {
        const resolved = path.resolve(explicitPath.trim());
        if (await isExecutableCandidate(resolved, platform)) {
            return {installed: true, executablePath: resolved, source: 'explicit'};
        }
        return {installed: false, executablePath: null, source: null};
    }

    const candidates = searchDirectoriesForCli(list, {env, platform, extraDirs});
    for (const candidate of candidates) {
        if (await isExecutableCandidate(candidate, platform)) {
            return {installed: true, executablePath: candidate, source: 'path-or-standard'};
        }
    }
    return {installed: false, executablePath: null, source: null};
}

/**
 * Read-only detection of user-installed Google Antigravity CLI (`agy`) and desktop IDE.
 * @param {{ executable?: string, env?: Record<string, string>, platform?: string }} [options]
 * @returns {Promise<{ installed: boolean, executablePath: string | null, source: string | null, desktopAppFound: boolean, desktopAppPath: string | null }>}
 */
export async function detectAntigravityInstallation({executable, env = process.env, platform = process.platform} = {}) {
    const cli = await findUserExecutable(['agy'], {explicitPath: executable, env, platform});
    const home = homeDirectory(env);
    let desktopAppPath = null;
    const desktopCandidates = platform === 'win32'
        ? [path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'antigravity', 'Antigravity.exe')]
        : platform === 'darwin'
            ? ['/Applications/Antigravity.app', path.join(home, 'Applications', 'Antigravity.app')]
            : ['/usr/bin/antigravity', '/usr/local/bin/antigravity', path.join(home, '.local', 'bin', 'antigravity')];

    for (const candidate of desktopCandidates) {
        if (await isExistingPath(candidate)) {
            desktopAppPath = candidate;
            break;
        }
    }

    return {
        installed: cli.installed,
        executablePath: cli.executablePath,
        source: cli.source,
        desktopAppFound: desktopAppPath !== null,
        desktopAppPath
    };
}

/**
 * Read-only detection of user-installed AI coding CLIs supported by the
 * consented Roshi MCP bootstrap helper.
 * @param {{ env?: Record<string, string>, platform?: string, overrides?: Record<string, string> }} [options]
 */
export async function detectInstalledAiClis({env = process.env, platform = process.platform, overrides = {}} = {}) {
    const definitions = [
        {id: 'agy', label: 'Google Antigravity CLI (`agy`)', commands: ['agy']},
        {id: 'claude', label: 'Claude Code CLI (`claude`)', commands: ['claude']},
        {id: 'codex', label: 'OpenAI Codex CLI (`codex`)', commands: ['codex']},
        {id: 'hermes', label: 'Hermes Agent CLI (`hermes`)', commands: ['hermes']},
        {id: 'openclaw', label: 'OpenClaw CLI (`openclaw`)', commands: ['openclaw']}
    ];

    const entries = await Promise.all(definitions.map(async function checkCli(definition) {
        const detection = definition.id === 'agy'
            ? await detectAntigravityInstallation({executable: overrides.agy, env, platform})
            : await findUserExecutable(definition.commands, {explicitPath: overrides[definition.id], env, platform});
        return {
            id: definition.id,
            label: definition.label,
            installed: detection.installed,
            executablePath: detection.executablePath,
            source: detection.source,
            ...(definition.id === 'agy'
                ? {desktopAppFound: detection.desktopAppFound, desktopAppPath: detection.desktopAppPath}
                : {})
        };
    }));
    return entries;
}

/**
 * Normalize subprocess invocation for Windows `.cmd`/`.bat` shims without enabling
 * arbitrary shell string concatenation.
 * @param {string} executable
 * @param {string[]} [args]
 * @param {{ env?: Record<string, string>, platform?: string }} [options]
 * @returns {{ command: string, args: string[] }}
 */
export function resolveProcessInvocation(executable, args = [], {env = process.env, platform = process.platform} = {}) {
    if (platform === 'win32' && /\.(cmd|bat)$/iu.test(executable)) {
        const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
        return {
            command: comspec,
            args: ['/d', '/c', executable, ...args]
        };
    }
    return {
        command: executable,
        args: [...args]
    };
}

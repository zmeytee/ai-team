#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { EvalAggregate, LaunchMetadata } from './eval-output.mts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const DEFAULT_PLUGIN = REPO;
const DEFAULT_EVALS = path.join(REPO, 'evals/team');
const STAGED_EVALS = 'evals';
const SESSION_VARS = new Set(['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_PID', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'TEAM_ROLE']);
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'inherit'];
const SKIP_NAMES = new Set(['.git', '__pycache__', '.DS_Store']);
const LOAD_ERROR = /^✗ (\S+): ((?:prompt\.md|case\.yaml|graders\/).*)$/;
const CASE_LIMIT = /^(runs|timeout_seconds):\s*(\d+)\s*$/gm;
const DEFAULT_CASE_RUNS = 3;
const UNKNOWN_CASE_TIMEOUT_S = 1800;
const RUN_OVERHEAD_S = 180;
const STARTUP_S = 300;
const STOP_GRACE_S = 30;
const EXIT_REFUSED = 3;
const EXIT_CUT = 4;

class Refuse extends Error {}

type CaseLimits = Partial<Record<'runs' | 'timeout_seconds', number>>;
interface EvalProcessResult {
    code: number | null;
    signal: NodeJS.Signals | null;
    timedOut: boolean;
    interrupted: NodeJS.Signals | null;
}
interface RunOptions {
    label: string | null;
    out: string | null;
    plugin: string;
    evals: string;
    case: string;
    tag: string[];
    runs: number | null;
    effort: string;
    concurrency: number;
    role: string | null;
    timeoutMin: number | null;
    claude: string | null;
    evalCmd: string | null;
    allowTools: string[];
    bgWaitMs: string;
    help: boolean;
}

type ScalarOption = Exclude<keyof RunOptions, 'tag' | 'allowTools' | 'help'>;

function refuse(message: string): never {
    throw new Refuse(message);
}

function realpath(value: string): string {
    try {
        return fs.realpathSync(value);
    } catch {
        return path.resolve(value);
    }
}

function inside(value: string, root: string): boolean {
    const itemPath = realpath(value);
    const rootPath = realpath(root);
    return itemPath === rootPath || itemPath.startsWith(`${rootPath}${path.sep}`);
}

function expandHome(value: string): string {
    if (value === '~') return os.homedir();
    if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
    return value;
}

function executable(filePath: string): boolean {
    try {
        fs.accessSync(filePath, fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

function which(command: string, searchPath: string): string | null {
    for (const directory of searchPath.split(path.delimiter)) {
        if (!directory) continue;
        const candidate = path.join(directory, command);
        if (executable(candidate)) return candidate;
    }
    return null;
}

function readablePath(pathValue: string): [string[], string[]] {
    const kept: string[] = [];
    const dropped: string[] = [];
    for (const directory of pathValue.split(path.delimiter)) {
        if (!directory || kept.includes(directory)) continue;
        let readable = false;
        try {
            readable = fs.statSync(directory).isDirectory();
            fs.accessSync(directory, fs.constants.R_OK | fs.constants.X_OK);
        } catch {
            readable = false;
        }
        if (readable) kept.push(directory);
        else if (!dropped.includes(directory)) dropped.push(directory);
    }
    return [kept, dropped];
}

export function treeFiles(root: string, skipTop: string[] = []): string[] {
    const output: string[] = [];
    function walk(directory: string, relativeBase: string) {
        let entries;
        try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch {
            return;
        }
        const directories = entries.filter(entry => {
            if (SKIP_NAMES.has(entry.name) || (!relativeBase && skipTop.includes(entry.name))) return false;
            return entry.isDirectory() && !entry.isSymbolicLink();
        }).map(entry => entry.name).sort();
        const files = entries.filter(entry => {
            if (SKIP_NAMES.has(entry.name)) return false;
            if (entry.isFile()) return true;
            if (entry.isSymbolicLink()) {
                try {
                    return fs.statSync(path.join(directory, entry.name)).isFile();
                } catch {
                    return true;
                }
            }
            return false;
        }).map(entry => entry.name).sort();
        for (const file of files) output.push(path.normalize(path.join(relativeBase, file)));
        for (const directoryName of directories) walk(path.join(directory, directoryName), path.join(relativeBase, directoryName));
    }
    walk(root, '');
    return output;
}

function fileSha(filePath: string): string {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function treeSha(root: string, skipTop: string[] = []): string {
    const hash = crypto.createHash('sha256');
    for (const relative of treeFiles(root, skipTop)) {
        hash.update(relative, 'utf8');
        hash.update('\0');
        hash.update(fileSha(path.join(root, relative)), 'ascii');
        hash.update('\n');
    }
    return hash.digest('hex');
}

function wildcardPattern(pattern: string): RegExp {
    let source = '^';
    for (let index = 0; index < pattern.length; index += 1) {
        const char = pattern[index];
        if (char === '*') source += '.*';
        else if (char === '?') source += '.';
        else if (char === '[') {
            const end = pattern.indexOf(']', index + 1);
            if (end >= 0) {
                let content = pattern.slice(index + 1, end);
                if (content.startsWith('!')) content = `^${content.slice(1)}`;
                source += `[${content.replace(/\\/g, '\\\\')}]`;
                index = end;
            } else source += '\\[';
        } else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`${source}$`);
}

export function selectedCases(evalsRoot: string, pattern: string): string[] {
    const matcher = wildcardPattern(pattern);
    return fs.readdirSync(evalsRoot).sort().filter(name => {
        const directory = path.join(evalsRoot, name);
        return !SKIP_NAMES.has(name) && name !== 'results' && matcher.test(name) && fs.statSync(directory).isDirectory();
    }).map(name => path.join(evalsRoot, name));
}

export function casesSha(evalsRoot: string, pattern = '*'): string {
    const hash = crypto.createHash('sha256');
    for (const directory of selectedCases(evalsRoot, pattern)) {
        hash.update(`${path.basename(directory)}/\0`, 'utf8');
        hash.update(treeSha(directory), 'ascii');
        hash.update('\n');
    }
    return hash.digest('hex');
}

export function caseLimits(caseDir: string): CaseLimits {
    const found: CaseLimits = {};
    for (const name of ['case.yaml', 'prompt.md']) {
        const filePath = path.join(caseDir, name);
        if (!fs.existsSync(filePath)) continue;
        let text = fs.readFileSync(filePath, 'utf8');
        if (name === 'prompt.md') text = text.startsWith('---') ? text.split('\n---', 1)[0] : '';
        for (const match of text.matchAll(CASE_LIMIT)) {
            const key = match[1] as keyof CaseLimits; // только группы из CASE_LIMIT
            found[key] = Math.max(found[key] || 0, Number(match[2]));
        }
    }
    return found;
}

export function launchLimitMin(evalsRoot: string, pattern: string, runsOverride: number | null, concurrency: number): number {
    let totalRuns = 0;
    let longest = 0;
    for (const caseDir of selectedCases(evalsRoot, pattern)) {
        const limits = caseLimits(caseDir);
        totalRuns += runsOverride || limits.runs || DEFAULT_CASE_RUNS;
        longest = Math.max(longest, limits.timeout_seconds || UNKNOWN_CASE_TIMEOUT_S);
    }
    const waves = totalRuns ? Math.ceil(totalRuns / Math.max(concurrency, 1)) + 1 : 0;
    return Math.round((waves * (longest + RUN_OVERHEAD_S) + STARTUP_S) / 60 * 10) / 10;
}

export function stagePlugin(plugin: string, evals: string, destination: string): void {
    const copy = (source: string, target: string, root: string, topExcluded: string) => {
        fs.cpSync(source, target, {
            recursive: true,
            verbatimSymlinks: true,
            filter: item => {
                const relative = path.relative(root, item);
                if (SKIP_NAMES.has(path.basename(item))) return false;
                return relative !== topExcluded;
            },
        });
    };
    copy(plugin, destination, plugin, STAGED_EVALS);
    copy(evals, path.join(destination, STAGED_EVALS), evals, 'results');
}

function pluginName(plugin: string): string {
    for (const relative of ['.claude-plugin/plugin.json', 'plugin.json']) {
        const filePath = path.join(plugin, relative);
        if (fs.existsSync(filePath)) {
            const manifest: { name?: string } = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            return manifest.name || path.basename(plugin);
        }
    }
    refuse(`в ${plugin} нет .claude-plugin/plugin.json`);
}

function copyFile(source: string, destination: string): void {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
    const stat = fs.statSync(source);
    fs.utimesSync(destination, stat.atime, stat.mtime);
}

function walkFiles(root: string): string[] {
    const output: string[] = [];
    if (!fs.existsSync(root)) return output;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        const item = path.join(root, entry.name);
        if (entry.isDirectory()) output.push(...walkFiles(item));
        else output.push(item);
    }
    return output;
}

export function copyRaw(aggregate: EvalAggregate, launch: string): string[] {
    const kept: string[] = [];
    for (const caseResult of aggregate.cases || []) {
        for (const [arm, runs] of Object.entries(caseResult.arms || {})) {
            runs.forEach((run, index) => {
                const tracePath = run.tracePath || '';
                if (!tracePath || !fs.existsSync(tracePath)) return;
                const root = path.dirname(path.dirname(tracePath));
                kept.push(root);
                const destination = path.join(launch, 'raw', caseResult.name, `${arm}-${index + 1}`);
                fs.mkdirSync(destination, { recursive: true });
                copyFile(tracePath, path.join(destination, 'trace.jsonl'));
                const projects = path.join(root, 'config/projects');
                for (const source of walkFiles(projects)) {
                    if (!source.endsWith('.jsonl') && !source.endsWith('.meta.json')) continue;
                    copyFile(source, path.join(destination, 'transcripts', path.relative(projects, source)));
                }
            });
        }
    }
    return kept;
}

function caseLoadErrors(stderrPath: string) {
    const errors = [];
    for (const line of fs.readFileSync(stderrPath, 'utf8').split('\n')) {
        const match = LOAD_ERROR.exec(line);
        if (match) errors.push({ case: path.basename(match[1]), error: match[2] });
    }
    return errors;
}

function writeJson(filePath: string, data: unknown): void {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 1));
}

function shellSplit(text: string): string[] {
    const words: string[] = [];
    let word = '';
    let quote: "'" | '"' | null = null;
    let started = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (quote === "'") {
            if (char === "'") quote = null;
            else word += char;
            started = true;
        } else if (quote === '"') {
            if (char === '"') quote = null;
            else if (char === '\\' && index + 1 < text.length && ['"', '\\', '$', '`', '\n'].includes(text[index + 1])) word += text[++index];
            else word += char;
            started = true;
        } else if (char === "'" || char === '"') {
            quote = char;
            started = true;
        } else if (char === '\\' && index + 1 < text.length) {
            word += text[++index];
            started = true;
        } else if (/\s/.test(char)) {
            if (started) words.push(word);
            word = '';
            started = false;
        } else {
            word += char;
            started = true;
        }
    }
    if (quote) refuse('--eval-cmd: незакрытая кавычка');
    if (started) words.push(word);
    return words;
}

function evalCommand(evalCmd: string | null, claude: string | null, searchPath: string): string[] {
    if (!evalCmd) {
        if (!claude) refuse('не найден исполняемый claude (ключ --claude)');
        return [claude, 'plugin', 'eval'];
    }
    const words = shellSplit(evalCmd);
    if (words.length === 0) refuse('--eval-cmd пустая');
    const executableName = words[0];
    const found = executableName.includes(path.sep) ? path.resolve(expandHome(executableName)) : which(executableName, searchPath);
    if (!found || !executable(found)) refuse(`--eval-cmd: не найден исполняемый ${executableName}`);
    return [found, ...words.slice(1)];
}

function stopGroup(child: ChildProcess, signal: NodeJS.Signals): void {
    try {
        if (child.pid !== undefined) process.kill(-child.pid, signal);
    } catch {}
}

function runEval(command: string[], launch: string, work: string, env: NodeJS.ProcessEnv, limitMin: number): Promise<EvalProcessResult> {
    return new Promise((resolve, reject) => {
        const stdout = fs.openSync(path.join(launch, 'eval-stdout.txt'), 'w');
        const stderr = fs.openSync(path.join(launch, 'eval-stderr.txt'), 'w');
        let child;
        try {
            child = spawn(command[0], command.slice(1), { stdio: ['ignore', stdout, stderr], cwd: work, env, detached: true });
        } catch (error) {
            fs.closeSync(stdout);
            fs.closeSync(stderr);
            reject(error);
            return;
        }
        let timedOut = false;
        let interrupted: NodeJS.Signals | null = null;
        let exited = false;
        let stopping = false;
        let killTimer: ReturnType<typeof setTimeout> | null = null;
        const stop = () => {
            if (stopping || exited) return;
            stopping = true;
            stopGroup(child, 'SIGTERM');
            killTimer = setTimeout(() => stopGroup(child, 'SIGKILL'), STOP_GRACE_S * 1000);
        };
        const timeout = setTimeout(() => {
            timedOut = true;
            stop();
        }, limitMin * 60 * 1000);
        const handlers = new Map<NodeJS.Signals, () => void>();
        for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
            const handler = () => {
                interrupted = signal;
                stop();
            };
            handlers.set(signal, handler);
            process.on(signal, handler);
        }
        const finish = (code: number | null, signal: NodeJS.Signals | null) => {
            clearTimeout(timeout);
            if (killTimer) clearTimeout(killTimer);
            for (const [name, handler] of handlers) process.off(name, handler);
            fs.closeSync(stdout);
            fs.closeSync(stderr);
            resolve({ code, signal, timedOut, interrupted });
        };
        child.once('error', error => {
            if (!exited) {
                exited = true;
                clearTimeout(timeout);
                if (killTimer) clearTimeout(killTimer);
                for (const [name, handler] of handlers) process.off(name, handler);
                fs.closeSync(stdout);
                fs.closeSync(stderr);
                reject(error);
            }
        });
        child.once('close', (code, signal) => {
            exited = true;
            finish(code, signal);
        });
    });
}

function localIso() {
    const date = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? '+' : '-';
    const absolute = Math.abs(offset);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;
}

function parseArgs(argv: string[]): RunOptions {
    const options: RunOptions = {
        label: null,
        out: null,
        plugin: DEFAULT_PLUGIN,
        evals: DEFAULT_EVALS,
        case: '*',
        tag: [],
        runs: null,
        effort: 'medium',
        concurrency: 4,
        role: null,
        timeoutMin: null,
        claude: null,
        evalCmd: null,
        allowTools: ['Bash'],
        bgWaitMs: '0',
        help: false,
    };
    const names: Partial<Record<string, ScalarOption>> = {
        '--label': 'label', '--out': 'out', '--plugin': 'plugin', '--evals': 'evals', '--case': 'case', '--runs': 'runs',
        '--effort': 'effort', '-j': 'concurrency', '--concurrency': 'concurrency', '--role': 'role', '--timeout-min': 'timeoutMin',
        '--claude': 'claude', '--eval-cmd': 'evalCmd', '--bg-wait-ms': 'bgWaitMs',
    };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '-h' || arg === '--help') {
            options.help = true;
            continue;
        }
        if (arg === '--tag' || arg === '--allow-tools') {
            const key = arg === '--tag' ? 'tag' : 'allowTools';
            const values = [];
            while (index + 1 < argv.length && !argv[index + 1].startsWith('-')) values.push(argv[++index]);
            if (values.length === 0) refuse(`${arg}: нужно значение`);
            options[key] = values;
            continue;
        }
        const equal = arg.indexOf('=');
        const name = equal >= 0 ? arg.slice(0, equal) : arg;
        if (name === '--tag' || name === '--allow-tools') {
            options[name === '--tag' ? 'tag' : 'allowTools'] = [arg.slice(equal + 1)];
            continue;
        }
        const key = names[name];
        if (key) {
            let value;
            if (equal >= 0) value = arg.slice(equal + 1);
            else {
                if (index + 1 >= argv.length) refuse(`${name}: нужно значение`);
                value = argv[++index];
            }
            if (key === 'runs' || key === 'concurrency') options[key] = Number.parseInt(value, 10);
            else if (key === 'timeoutMin') options[key] = Number(value);
            else options[key] = value;
            continue;
        }
        refuse(`неизвестный параметр ${arg}`);
    }
    if (!EFFORTS.includes(options.effort)) refuse(`--effort: нужно ${EFFORTS.join('|')}`);
    return options;
}

export async function main(argv: string[]): Promise<number> {
    const args = parseArgs(argv);
    if (args.help) {
        process.stdout.write('run.mts --label ИМЯ --out КАТАЛОГ [--plugin КАТАЛОГ] [--evals КАТАЛОГ] [--case ШАБЛОН] [--runs N] [--effort УСИЛИЕ]\n');
        return 0;
    }
    if (!args.label || !args.out) refuse('нужны --label и --out');
    const plugin = path.resolve(expandHome(args.plugin));
    const evals = path.resolve(expandHome(args.evals));
    const out = path.resolve(expandHome(args.out));
    const launch = path.join(out, args.label);
    if (inside(out, REPO)) refuse('--out внутри репозитория: результаты и копии плагина сюда не пишутся');
    if (fs.existsSync(launch)) refuse(`${launch} уже есть: выбери другой --label`);
    if (!fs.existsSync(evals) || !fs.statSync(evals).isDirectory()) refuse(`нет каталога кейсов ${evals}`);
    const name = pluginName(plugin);

    const [pathKept, pathDropped] = readablePath(process.env.PATH || '');
    const searchPath = pathKept.join(path.delimiter);
    let claude = args.claude ? path.resolve(expandHome(args.claude)) : which('claude', searchPath);
    const hasClaude = claude !== null && executable(claude);
    if (!hasClaude && !args.evalCmd) refuse('не найден исполняемый claude (ключ --claude)');
    const evalPrefix = evalCommand(args.evalCmd, claude, searchPath);
    const limitMin = args.timeoutMin || launchLimitMin(evals, args.case, args.runs, args.concurrency);

    fs.mkdirSync(launch, { recursive: true });
    const stage = path.join(launch, 'plugin', name);
    stagePlugin(plugin, evals, stage);
    const agentsDir = path.join(stage, 'agents');
    const agentsSha = fs.existsSync(agentsDir) ? Object.fromEntries(treeFiles(agentsDir).map(file => [file, fileSha(path.join(agentsDir, file))])) : {};
    claude = hasClaude ? claude : null;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `role-stand-${args.label}-`));
    try {
        const config = path.join(tmp, 'cfg');
        const work = path.join(tmp, 'work');
        fs.mkdirSync(config);
        fs.mkdirSync(work);
        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SESSION_VARS.has(key)));
        env.PATH = pathKept.join(path.delimiter);
        env.CLAUDE_CONFIG_DIR = config;
        env.DISABLE_AUTOUPDATER = '1';
        env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS = String(args.bgWaitMs);
        if (args.effort !== 'inherit') env.CLAUDE_CODE_EFFORT_LEVEL = args.effort;

        let version = 'не получена: нет claude';
        if (claude) {
            try {
                const result = spawnSync(claude, ['--version'], { env, cwd: work, encoding: 'utf8', timeout: 60000 });
                if (result.error) throw result.error;
                version = result.stdout.trim();
            } catch (error) {
                version = `не получена: ${error instanceof Error ? error.name : String(error)}`;
            }
        }

        const evalDir = path.join(launch, 'eval');
        const command = [...evalPrefix, stage, '--eval-dir', STAGED_EVALS, '--case', args.case, '--scaffold', '--keep-temp', '--no-publish', '--trust-plugin', '--ablation', 'none', '-j', String(args.concurrency), '--output-dir', evalDir];
        if (args.runs) command.push('--runs', String(args.runs));
        if (args.tag.length > 0) command.push('--tag', ...args.tag);
        command.push('--allow-tools', ...args.allowTools);

        const meta = {
            label: args.label,
            started: localIso(),
            plugin_source: plugin,
            evals_source: evals,
            plugin_name: name,
            plugin_sha: treeSha(stage, [STAGED_EVALS]),
            evals_sha: casesSha(path.join(stage, STAGED_EVALS), args.case),
            agents_sha: agentsSha,
            case: args.case,
            tag: args.tag,
            runs: args.runs,
            effort: args.effort,
            concurrency: args.concurrency,
            role: args.role,
            allow_tools: args.allowTools,
            bg_wait_ms: args.bgWaitMs,
            claude,
            claude_version: version,
            eval_cmd: evalPrefix,
            timeout_min: limitMin,
            path_dropped: pathDropped,
            command,
        };
        writeJson(path.join(launch, 'meta.json'), meta);
        process.stdout.write(`запуск ${args.label}: ${plugin}, кейсы ${args.case}, усилие ${args.effort}, claude ${version}, команда оценки ${evalPrefix.join(' ')}, предел ${limitMin} мин\n`);
        if (pathDropped.length > 0) process.stdout.write(`из PATH выброшены нечитаемые каталоги: ${pathDropped.join(', ')}\n`);

        const started = Date.now();
        const result = await runEval(command, launch, work, env, limitMin);
        const signalNumbers: Partial<Record<NodeJS.Signals, number>> = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };
        const returncode = result.code === null ? -(result.signal ? signalNumbers[result.signal] || 0 : 0) : result.code;
        const finished = Object.assign(meta, {
            returncode,
            timed_out: result.timedOut,
            interrupted: result.interrupted,
            seconds: Math.round((Date.now() - started) / 100) / 10,
            finished: localIso(),
            case_load_errors: caseLoadErrors(path.join(launch, 'eval-stderr.txt')),
        });

        const aggregatePath = path.join(evalDir, 'aggregate-result.json');
        let evalSummary: LaunchMetadata['eval'] = null;
        if (fs.existsSync(aggregatePath)) {
            const aggregate: EvalAggregate = JSON.parse(fs.readFileSync(aggregatePath, 'utf8'));
            const kept = copyRaw(aggregate, launch);
            evalSummary = {
                claudeVersion: aggregate.claudeVersion ?? null,
                durationSeconds: aggregate.durationSeconds ?? null,
                partial: aggregate.partial ?? null,
                partialReason: aggregate.partialReason ?? null,
                aggregates: aggregate.aggregates ?? null,
            };
            const metricsArgs = [path.join(HERE, 'metrics.mts'), launch, '--json', path.join(launch, 'metrics.json'), '--md', path.join(launch, 'metrics.md')];
            if (args.role) metricsArgs.push('--role', args.role);
            Object.assign(finished, { kept_temp: kept, eval: evalSummary, metrics_returncode: spawnSync(process.execPath, metricsArgs, { stdio: 'ignore' }).status });
        } else {
            Object.assign(finished, { kept_temp: [], eval: null });
        }
        writeJson(path.join(launch, 'meta.json'), finished);
        process.stdout.write(fs.readFileSync(path.join(launch, 'eval-stdout.txt'), 'utf8'));
        for (const error of finished.case_load_errors) process.stdout.write(`НЕ ЗАГРУЖЕН КЕЙС ${error.case}: ${error.error}\n`);
        const evalVersion = evalSummary?.claudeVersion;
        if (evalVersion && !version.startsWith(String(evalVersion))) {
            process.stdout.write(`ВЕРСИИ РАЗНЫЕ: команда оценки шла на Claude Code ${evalVersion}, а claude для --version — ${version}\n`);
        }
        const cut = result.timedOut ? ' (оборван по --timeout-min)' : result.interrupted ? ` (оборван сигналом ${result.interrupted})` : '';
        process.stdout.write(`код команды оценки: ${returncode}${cut}; ${finished.seconds} с; каталог запуска: ${launch}\n`);
        if (fs.existsSync(path.join(launch, 'metrics.md'))) process.stdout.write(`метрики: ${path.join(launch, 'metrics.md')}\n`);
        if (result.timedOut || result.interrupted || returncode === null || returncode < 0) return EXIT_CUT;
        return returncode;
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

const invoked = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
    try {
        process.exitCode = await main(process.argv.slice(2));
    } catch (error) {
        if (!(error instanceof Refuse)) throw error;
        process.stderr.write(`ОТКАЗ: ${error.message}\n`);
        process.exitCode = EXIT_REFUSED;
    }
}

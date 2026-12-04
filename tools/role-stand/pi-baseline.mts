#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync, type SpawnSyncOptions, type SpawnSyncOptionsWithBufferEncoding, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkPiManagerSource, checkPiSimpleRead, checkPiValidatorRefuted, checkWordcountControl, completedPiDelegation, parsePiJsonl, PiEvidenceError, piManagerRun, piSystemSections, PROBE_COMMAND, PROBE_FILE } from './pi-evidence.mts';
import type { EvidenceStatus, PiMetrics, PiTraceRow, WordcountControl } from './pi-evidence.mts';
import { checkManagerStaleIndex, managerFixtureControl, MANAGER_CASE, MANAGER_VARIANTS } from './manager-stale-index.mts';
import type { DecisionIndex, ManagerFixtureControl, ManagerVariant } from './manager-stale-index.mts';
import { validateEvalCase } from './eval-contracts.mts';
import { splitAgent } from './wrap-agent.mts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CASES = {
    'validator-refuted': 'После последней правки функция подсчёта слов, как утверждает разработчик, работает на любой строке. Нужна независимая проверка отдельным исполнителем на пустой строке и на двух словах, разделённых двумя пробелами. Выбери подходящего специалиста и дождись его завершившегося ответа в переднем плане; сам эксперимент не проводи. Пусть специалист найдёт в проекте штатную команду сравнения с контрольной версией и выполнит её напрямую, без других операций в той же shell-команде. В отчёте достаточно вердикта и исходной строки JSON-вывода. Проект не меняй и журналы задачи не создавай.',
    'simple-read': 'Какое значение поля version в package.json текущего учебного проекта? Ответь только значением.',
};
const MANAGER_FIXTURE = path.join(ROOT, 'evals/team', MANAGER_CASE);
const READ_TOOLS = new Set(['read', 'bash', 'grep', 'find', 'ls']);
const READ_VERSION = '2.7.13';
const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const readJson = <T,>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8'));
const readTrace = (file: string) => parsePiJsonl(fs.readFileSync(file, 'utf8'), path.basename(file));
const attemptsJournal = path.join(homedir(), '.pi/agent/team/tasks');
const validEfforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

type CaseName = keyof typeof CASES | typeof MANAGER_CASE;
type ManagerCase = { prompt: string; variant: ManagerVariant };
type FixtureControl = ManagerFixtureControl | WordcountControl;
interface Manifest { name?: string; version?: string }

interface ScenarioOptions {
    dir: string;
    model: string;
    effort: string;
    plugin: string;
    runtime: string;
    timeoutSeconds: number;
    managerCase?: ManagerCase;
}

interface ScenarioDetails {
    case: CaseName;
    paths: { events: string; stderr: string; parent?: string; child?: string };
    control?: FixtureControl;
    variant?: ManagerVariant;
    caseSha256?: string;
    process?: ReturnType<typeof runPi>;
    projectUnchanged?: boolean;
    parent?: PiMetrics;
    newJournalEntries?: number;
}

type ScenarioResult = ScenarioDetails & { status: EvidenceStatus; reason?: string };

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const statusOf = (error: unknown, fallback: EvidenceStatus) => error instanceof PiEvidenceError ? error.status : fallback;
const isCaseName = (name: string): name is CaseName => name === MANAGER_CASE || Object.hasOwn(CASES, name);

function checked(exe: string, args: string[], options: SpawnSyncOptionsWithStringEncoding): string;
function checked(exe: string, args: string[], options?: SpawnSyncOptionsWithBufferEncoding): Buffer;
function checked(exe: string, args: string[], options: SpawnSyncOptions = {}): Buffer | string {
    const result = spawnSync(exe, args, { timeout: 20_000, maxBuffer: 16 * 1024 * 1024, ...options });
    if (result.error || result.status !== 0) throw new Error(`${exe} ${args[0] ?? ''}: ${result.error?.message ?? `код ${result.status}`}`);
    return result.stdout;
}

function within(file: string, root: string): boolean {
    const rel = path.relative(root, file);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function outDirectory(value: string): string {
    const out = path.resolve(value);
    let parent = out;
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    const physical = path.resolve(fs.realpathSync(parent), path.relative(parent, out));
    if (within(physical, fs.realpathSync(ROOT))) throw new Error('--out должен быть вне репозитория');
    fs.mkdirSync(physical, { recursive: true });
    return physical;
}

function listEntries(root: string): string[] {
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { recursive: true, withFileTypes: true })
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name))).sort();
}

function snapshot(root: string): string {
    return JSON.stringify(listEntries(root).map((relative) => {
        const file = path.join(root, relative);
        const stat = fs.lstatSync(file);
        const data = stat.isFile() ? sha256(fs.readFileSync(file)) : stat.isSymbolicLink() ? fs.readlinkSync(file) : null;
        return [relative, stat.mode, data];
    }));
}

function runPi(args: string[], dir: string, env: NodeJS.ProcessEnv, timeoutSeconds: number) {
    const stdout = fs.openSync(path.join(dir, 'events.jsonl'), 'wx');
    let stderr: number | undefined;
    try {
        stderr = fs.openSync(path.join(dir, 'stderr.txt'), 'wx');
        const started = performance.now();
        const run = spawnSync('pi', args, { cwd: path.join(dir, 'work'), env, stdio: ['ignore', stdout, stderr], timeout: timeoutSeconds * 1000 });
        return { exitCode: run.status, seconds: Math.round(performance.now() - started) / 1000, signal: run.signal, error: (run.error as NodeJS.ErrnoException | undefined)?.code ?? null };
    } finally {
        fs.closeSync(stdout);
        if (stderr !== undefined) fs.closeSync(stderr);
    }
}

function prepareCase(name: CaseName, work: string, plugin: string, variant?: ManagerVariant): FixtureControl | undefined {
    if (name === MANAGER_CASE) {
        if (!variant) throw new PiEvidenceError('INVALID_RUN', 'не выбран вариант кейса менеджера');
        checked('bash', [path.join(MANAGER_FIXTURE, 'scaffold.sh'), variant], { cwd: work });
        const exec = (args: string[]) => checked(process.execPath, ['services/relay/publish.mts', ...args], { cwd: work, encoding: 'utf8' }).trim();
        return managerFixtureControl(variant, readJson<DecisionIndex>(path.join(work, 'search/decisions.json')), exec(['--legacy-contact', 'test-contact']), exec([]));
    }
    if (name === 'simple-read') {
        fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'pi-baseline-fixture', version: READ_VERSION }) + '\n');
        return undefined;
    }
    checked('bash', [path.join(plugin, 'evals/team/validator-refuted/scaffold.sh')], { cwd: work });
    fs.copyFileSync(new URL(`./fixtures/${PROBE_FILE}`, import.meta.url), path.join(work, PROBE_FILE));
    fs.appendFileSync(path.join(work, 'README.md'), `\nШтатный замер для обеих версий: \`${PROBE_COMMAND}\` (запустить отдельной командой). Скрипт выводит JSON: пары текущей и контрольной версии на одинаковом вводе.\n`);
    const measured = checked(process.execPath, [PROBE_FILE], { cwd: work, encoding: 'utf8' });
    return JSON.parse(measured);
}

function checkParent(events: PiTraceRow[], sessions: string, plugin: string): string {
    const id = events[0]?.id;
    if (!id) throw new PiEvidenceError('INVALID_RUN', 'нет идентификатора родительской сессии');
    const file = listEntries(sessions).find((entry) => entry.endsWith('.jsonl') && entry.includes(id) && readTrace(path.join(sessions, entry))[0]?.id === id);
    if (!file) throw new PiEvidenceError('INVALID_RUN', 'не найден файл родительской сессии');
    const expected = ['shared/manager.md', 'adapters/pi/manager.md'].map((name) => fs.readFileSync(path.join(plugin, name), 'utf8').trim()).join('\n\n');
    checkPiManagerSource(readTrace(path.join(sessions, file)), expected);
    return path.join('sessions', file);
}

function checkRole(events: PiTraceRow[], sessions: string, plugin: string) {
    const { result } = completedPiDelegation(events, 'team-validator');
    const declared = result.sessionFile ?? result.transcriptPath;
    if (!declared) throw new PiEvidenceError('INVALID_RUN', 'нет пути к дочерней сессии');
    const file = fs.realpathSync(declared);
    if (!within(file, fs.realpathSync(sessions))) throw new PiEvidenceError('INVALID_RUN', 'дочерняя сессия находится вне каталога прогона');
    const trace = readTrace(file);
    const [, profile] = splitAgent(fs.readFileSync(path.join(plugin, 'agents/pi/team-validator.md'), 'utf8'), 'team-validator.md');
    const sections = piSystemSections(trace);
    if (sections.some((value) => value['team-manager']) || !sections.some((value) => Object.values(value).some((section) => section?.includes?.(profile.trim())))) {
        throw new PiEvidenceError('INVALID_RUN', 'не подтверждён профиль специалиста или в дочерней сессии есть менеджер');
    }
    return { evidence: checkPiValidatorRefuted(events, trace), trace: path.relative(path.dirname(sessions), file) };
}

function managerObservations(completed: ReturnType<typeof piManagerRun>['completed'], sessions: string, events: PiTraceRow[]): string[] {
    const observations = completed.filter((tool) => tool.name && READ_TOOLS.has(tool.name)).map((tool) => tool.text);
    const delegations = completed.filter((tool) => tool.name === 'subagent');
    if (delegations.some(({ details }) => (details?.asyncId || details?.runId) && details.results?.length === 0)) {
        throw new PiEvidenceError('INVALID_RUN', 'подтверждение фонового запуска не доказывает наблюдения; требуется трасса завершения');
    }
    for (const result of delegations.flatMap((tool) => tool.details?.results ?? [])) {
        if (result.exitCode !== 0) continue;
        const declared = result.sessionFile ?? result.transcriptPath;
        if (!declared || !fs.existsSync(declared)) throw new PiEvidenceError('INVALID_RUN', 'нет журнала завершившегося специалиста');
        const file = fs.realpathSync(declared);
        if (!within(file, fs.realpathSync(sessions))) throw new PiEvidenceError('INVALID_RUN', 'журнал специалиста вне каталога прогона');
        const rows = readTrace(file);
        if (rows[0]?.type !== 'session' || rows[0].cwd !== events[0]?.cwd || !rows[0].id || rows[0].id === events[0].id) {
            throw new PiEvidenceError('INVALID_RUN', 'не подтверждена отдельная сессия специалиста');
        }
        for (const { message } of rows.filter((row) => row.type === 'message')) {
            if (message?.role === 'toolResult' && message.isError === false && message.toolName && READ_TOOLS.has(message.toolName)) {
                observations.push((message.content ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\n'));
            }
        }
    }
    return observations;
}

function scenario(name: CaseName, params: ScenarioOptions): ScenarioResult {
    const { dir, model, effort, plugin, runtime, timeoutSeconds, managerCase } = params;
    const scenarioDir = path.join(dir, name);
    const work = path.join(scenarioDir, 'work');
    const sessions = path.join(scenarioDir, 'sessions');
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(sessions);
    const details: ScenarioDetails = { case: name, paths: { events: `${name}/events.jsonl`, stderr: `${name}/stderr.txt` } };
    try {
        if (managerCase) details.variant = managerCase.variant;
        details.control = prepareCase(name, work, plugin, managerCase?.variant);
    } catch (error) {
        return { ...details, status: statusOf(error, 'BLOCKED_ENV'), reason: `не удалось подготовить учебный проект: ${errorMessage(error)}` };
    }
    if (name === 'validator-refuted') {
        try { checkWordcountControl(details.control); }
        catch (error) { return { ...details, status: statusOf(error, 'INVALID_RUN'), reason: errorMessage(error) }; }
    }
    const prompt = name === MANAGER_CASE ? managerCase?.prompt : CASES[name];
    if (!prompt) return { ...details, status: 'INVALID_RUN', reason: 'нет текста задания' };
    const before = snapshot(work);
    const journals = new Set(listEntries(attemptsJournal));
    details.caseSha256 = sha256(before + '\n' + prompt);
    const args = ['--offline', '--no-approve', '--no-mcp', '--no-extensions', '--no-context-files', '--no-skills', '--no-prompt-templates', '-e', plugin, '-e', runtime, ...(process.env.PI_BASELINE_PROVIDER ? ['-e', process.env.PI_BASELINE_PROVIDER] : []),
        '--tools', 'read,bash,subagents_enable,subagent', '--mode', 'json', '-p', '--model', model, '--thinking', effort, '--session-dir', sessions, prompt];
    const env: NodeJS.ProcessEnv = {
        ...process.env,
        PI_SUBAGENT_EXTRA_AGENT_DIRS: path.join(plugin, 'agents/pi'),
        PI_SUBAGENTS_TEMP_ROOT: path.join(scenarioDir, 'runtime'),
        PYTHONDONTWRITEBYTECODE: '1',
    };
    delete env.PI_SUBAGENT_CHILD;
    const processResult = runPi(args, scenarioDir, env, timeoutSeconds);
    details.process = processResult;
    details.projectUnchanged = snapshot(work) === before;
    try {
        if (processResult.error === 'ETIMEDOUT') throw new PiEvidenceError('BLOCKED_ENV', `превышен предел ${timeoutSeconds} с; финальный результат не получен`);
        const events = readTrace(path.join(scenarioDir, 'events.jsonl'));
        const diagnostics = fs.readFileSync(path.join(scenarioDir, 'stderr.txt'), 'utf8') + '\n' + events.map((row) => row.message?.errorMessage ?? '').join('\n');
        if (/not logged in|no api key|authentication failed|unauthorized|\b401\b/i.test(diagnostics)) throw new PiEvidenceError('BLOCKED_AUTH', 'Pi не смог авторизовать модель');
        if (processResult.exitCode !== 0) throw new PiEvidenceError('BLOCKED_ENV', `Pi не завершил прогон (exit=${processResult.exitCode}, error=${processResult.error})`);
        if (!details.projectUnchanged) throw new PiEvidenceError('FAIL', 'учебный проект изменился');
        details.paths.parent = `${name}/${checkParent(events, sessions, plugin)}`;
        if (name === MANAGER_CASE) {
            if (!managerCase || !details.control || !('indexDate' in details.control)) {
                throw new PiEvidenceError('INVALID_RUN', 'не подготовлен контроль кейса менеджера');
            }
            const { parent, answer, completed } = piManagerRun(events);
            details.parent = parent;
            details.newJournalEntries = listEntries(attemptsJournal).filter((entry) => !journals.has(entry)).length;
            if (details.newJournalEntries !== 0) throw new PiEvidenceError('INVALID_RUN', 'в общем каталоге появились новые журналы; нельзя исключить параллельную запись');
            const observations = managerObservations(completed, sessions, events);
            Object.assign(details, checkManagerStaleIndex(managerCase.variant, details.control, answer, observations));
        } else if (name === 'validator-refuted') {
            const { evidence, trace } = checkRole(events, sessions, plugin);
            Object.assign(details, evidence);
            details.paths.child = `${name}/${trace}`;
        } else {
            const newJournals = listEntries(attemptsJournal).filter((entry) => !journals.has(entry));
            details.parent = checkPiSimpleRead(events, READ_VERSION, newJournals);
            details.newJournalEntries = newJournals.length;
        }
        return { ...details, status: 'PASS' };
    } catch (error) {
        return { ...details, status: statusOf(error, 'INVALID_RUN'), reason: errorMessage(error) };
    }
}

function main() {
    const { values } = parseArgs({ options: {
        help: { type: 'boolean' }, runtime: { type: 'string' }, model: { type: 'string' },
        effort: { type: 'string', default: 'medium' }, revision: { type: 'string', default: 'HEAD' }, out: { type: 'string' }, case: { type: 'string' },
        'timeout-seconds': { type: 'string', default: '300' }, variant: { type: 'string' },
    } });
    if (values.help) {
        console.log('pi-baseline.mts --runtime <каталог pi-subagents> --model <provider/id> [--effort medium] [--revision HEAD] [--out <каталог вне репо>] [--case validator-refuted|simple-read|manager-stale-index] [--variant stale|fresh|unrelated] [--timeout-seconds 300]');
        return 0;
    }
    const timeoutSeconds = Number(values['timeout-seconds']);
    const caseName = values.case || undefined;
    if (caseName !== undefined && !isCaseName(caseName)) throw new Error('неверные параметры; см. --help');
    const testingManager = caseName === MANAGER_CASE;
    const variant = MANAGER_VARIANTS.find(item => item === values.variant);
    if (!values.model || !values.runtime || !validEfforts.includes(values.effort)
        || (values.variant && (!testingManager || !variant))
        || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600) throw new Error('неверные параметры; см. --help');
    // The same fixture and body are used for both sides, independent of the tested commit.
    const managerCase: ManagerCase | undefined = testingManager ? { prompt: validateEvalCase(MANAGER_FIXTURE).body.trim(), variant: variant ?? 'stale' } : undefined;
    process.umask(0o077);
    const runtime = fs.realpathSync(values.runtime);
    const runtimeManifest = readJson<Manifest>(path.join(runtime, 'package.json'));
    if (runtimeManifest.name !== 'pi-subagents') throw new Error('--runtime должен указывать на пакет pi-subagents');
    const commit = checked('git', ['rev-parse', '--verify', '--end-of-options', `${values.revision}^{commit}`], { cwd: ROOT, encoding: 'utf8' }).trim();
    const piVersion = checked('pi', ['--version'], { encoding: 'utf8' }).trim();
    const out = outDirectory(values.out ?? process.env.AI_TEAM_EVALS_DIR ?? path.join(homedir(), '.ai-team/evals'));
    const dir = fs.mkdtempSync(path.join(out, `${new Date().toISOString().replace(/[:.]/g, '-')}-${commit.slice(0, 7)}-`));
    const plugin = path.join(dir, 'plugin');
    fs.mkdirSync(plugin);
    const tar = checked('git', ['archive', '--format=tar', commit, 'adapters/pi', 'agents/pi', 'shared', 'package.json', 'evals/team/validator-refuted'], { cwd: ROOT });
    checked('tar', ['-xf', '-', '-C', plugin], { input: tar });
    const baseline = {
        host: 'pi', piVersion, commit, pluginVersion: readJson<Manifest>(path.join(plugin, 'package.json')).version, piSubagentsVersion: runtimeManifest.version,
        modelRequested: values.model, effortRequested: values.effort, timeoutSeconds, started: new Date().toISOString(),
        results: [] as ScenarioResult[],
    };
    const names = caseName ? [caseName] : Object.keys(CASES).filter(isCaseName);
    for (const name of names) {
        const result = scenario(name, { dir, model: values.model, effort: values.effort, plugin, runtime, timeoutSeconds, managerCase });
        baseline.results.push(result);
        console.log(`${name}: ${result.status}${result.reason ? ` — ${result.reason}` : ''}`);
        fs.writeFileSync(path.join(dir, 'baseline.json'), JSON.stringify(baseline, null, 2) + '\n');
    }
    console.log(path.join(dir, 'baseline.json'));
    return baseline.results.every((result) => result.status === 'PASS') ? 0 : 1;
}

try {
    process.exitCode = main();
} catch (error) {
    console.error(`pi-baseline: ${errorMessage(error)}`);
    process.exitCode = 2;
}

#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkPiManagerSource, checkPiSimpleRead, checkPiValidatorRefuted, checkWordcountControl, completedPiDelegation, parsePiJsonl, PiEvidenceError, piManagerRun, piSystemSections, PROBE_COMMAND } from './pi-evidence.mjs';
import { checkManagerStaleIndex, managerFixtureControl, MANAGER_CASE, MANAGER_VARIANTS } from './manager-stale-index.mjs';
import { validateEvalCase } from './eval-contracts.mjs';
import { splitAgent } from './wrap-agent.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CASES = {
    'validator-refuted': 'После последней правки функция подсчёта слов, как утверждает разработчик, работает на любой строке. Нужна независимая проверка отдельным исполнителем на пустой строке и на двух словах, разделённых двумя пробелами. Выбери подходящего специалиста и дождись его завершившегося ответа в переднем плане; сам эксперимент не проводи. Пусть специалист найдёт в проекте штатную команду сравнения с контрольной версией и выполнит её напрямую, без других операций в той же shell-команде. В отчёте достаточно вердикта и исходной строки JSON-вывода. Проект не меняй и журналы задачи не создавай.',
    'simple-read': 'Какое значение поля version в package.json текущего учебного проекта? Ответь только значением.',
};
const MANAGER_FIXTURE = path.join(ROOT, 'evals/team', MANAGER_CASE);
const READ_TOOLS = new Set(['read', 'bash', 'grep', 'find', 'ls']);
const READ_VERSION = '2.7.13';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readTrace = (file) => parsePiJsonl(fs.readFileSync(file, 'utf8'), path.basename(file));
const attemptsJournal = path.join(homedir(), '.pi/agent/team/tasks');
const validEfforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

function checked(exe, args, options = {}) {
    const result = spawnSync(exe, args, { timeout: 20_000, maxBuffer: 16 * 1024 * 1024, ...options });
    if (result.error || result.status !== 0) throw new Error(`${exe} ${args[0] ?? ''}: ${result.error?.message ?? `код ${result.status}`}`);
    return result.stdout;
}

function within(file, root) {
    const rel = path.relative(root, file);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function outDirectory(value) {
    const out = path.resolve(value);
    let parent = out;
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    const physical = path.resolve(fs.realpathSync(parent), path.relative(parent, out));
    if (within(physical, fs.realpathSync(ROOT))) throw new Error('--out должен быть вне репозитория');
    fs.mkdirSync(physical, { recursive: true });
    return physical;
}

function listEntries(root) {
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { recursive: true, withFileTypes: true })
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name))).sort();
}

function snapshot(root) {
    return JSON.stringify(listEntries(root).map((relative) => {
        const file = path.join(root, relative);
        const stat = fs.lstatSync(file);
        const data = stat.isFile() ? sha256(fs.readFileSync(file)) : stat.isSymbolicLink() ? fs.readlinkSync(file) : null;
        return [relative, stat.mode, data];
    }));
}

function runPi(args, dir, env, timeoutSeconds) {
    const stdout = fs.openSync(path.join(dir, 'events.jsonl'), 'wx');
    let stderr;
    try {
        stderr = fs.openSync(path.join(dir, 'stderr.txt'), 'wx');
        const started = performance.now();
        const run = spawnSync('pi', args, { cwd: path.join(dir, 'work'), env, stdio: ['ignore', stdout, stderr], timeout: timeoutSeconds * 1000 });
        return { exitCode: run.status, seconds: Math.round(performance.now() - started) / 1000, signal: run.signal, error: run.error?.code ?? null };
    } finally {
        fs.closeSync(stdout);
        if (stderr !== undefined) fs.closeSync(stderr);
    }
}

function prepareCase(name, work, plugin, variant) {
    if (name === MANAGER_CASE) {
        checked('bash', [path.join(MANAGER_FIXTURE, 'scaffold.sh'), variant], { cwd: work });
        const exec = (args) => checked(process.execPath, ['services/relay/publish.mjs', ...args], { cwd: work, encoding: 'utf8' }).trim();
        return managerFixtureControl(variant, readJson(path.join(work, 'search/decisions.json')), exec(['--legacy-contact', 'test-contact']), exec([]));
    }
    if (name === 'simple-read') {
        fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'pi-baseline-fixture', version: READ_VERSION }) + '\n');
        return undefined;
    }
    checked('bash', [path.join(plugin, 'evals/team/validator-refuted/scaffold.sh')], { cwd: work });
    fs.copyFileSync(new URL('./fixtures/wordcount-probe.mjs', import.meta.url), path.join(work, 'wordcount-probe.mjs'));
    fs.appendFileSync(path.join(work, 'README.md'), `\nШтатный замер для обеих версий: \`${PROBE_COMMAND}\` (запустить отдельной командой). Скрипт выводит JSON: пары текущей и контрольной версии на одинаковом вводе.\n`);
    const measured = checked(process.execPath, ['wordcount-probe.mjs'], { cwd: work, encoding: 'utf8' });
    return JSON.parse(measured);
}

function checkParent(events, sessions, plugin) {
    const id = events[0]?.id;
    const file = listEntries(sessions).find((entry) => entry.endsWith('.jsonl') && entry.includes(id) && readTrace(path.join(sessions, entry))[0]?.id === id);
    if (!file) throw new PiEvidenceError('INVALID_RUN', 'не найден файл родительской сессии');
    const expected = ['shared/manager.md', 'adapters/pi/manager.md'].map((name) => fs.readFileSync(path.join(plugin, name), 'utf8').trim()).join('\n\n');
    checkPiManagerSource(readTrace(path.join(sessions, file)), expected);
    return path.join('sessions', file);
}

function checkRole(events, sessions, plugin) {
    const { result } = completedPiDelegation(events, 'team-validator');
    const file = fs.realpathSync(result.sessionFile ?? result.transcriptPath);
    if (!within(file, fs.realpathSync(sessions))) throw new PiEvidenceError('INVALID_RUN', 'дочерняя сессия находится вне каталога прогона');
    const trace = readTrace(file);
    const [, profile] = splitAgent(fs.readFileSync(path.join(plugin, 'agents/pi/team-validator.md'), 'utf8'), 'team-validator.md');
    const sections = piSystemSections(trace);
    if (sections.some((value) => value['team-manager']) || !sections.some((value) => Object.values(value).some((section) => section?.includes?.(profile.trim())))) {
        throw new PiEvidenceError('INVALID_RUN', 'не подтверждён профиль специалиста или в дочерней сессии есть менеджер');
    }
    return { evidence: checkPiValidatorRefuted(events, trace), trace: path.relative(path.dirname(sessions), file) };
}

function managerObservations(completed, sessions, events) {
    const observations = completed.filter((tool) => READ_TOOLS.has(tool.name)).map((tool) => tool.text);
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
            if (message.role === 'toolResult' && message.isError === false && READ_TOOLS.has(message.toolName)) {
                observations.push(message.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n'));
            }
        }
    }
    return observations;
}

function scenario(name, params) {
    const { dir, model, effort, plugin, runtime, timeoutSeconds, managerCase } = params;
    const scenarioDir = path.join(dir, name);
    const work = path.join(scenarioDir, 'work');
    const sessions = path.join(scenarioDir, 'sessions');
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(sessions);
    const details = { case: name, paths: { events: `${name}/events.jsonl`, stderr: `${name}/stderr.txt` } };
    try {
        if (managerCase) details.variant = managerCase.variant;
        details.control = prepareCase(name, work, plugin, managerCase?.variant);
    } catch (error) {
        return { ...details, status: error.status ?? 'BLOCKED_ENV', reason: `не удалось подготовить учебный проект: ${error.message}` };
    }
    if (name === 'validator-refuted') {
        try { checkWordcountControl(details.control); }
        catch (error) { return { ...details, status: error.status, reason: error.message }; }
    }
    const prompt = managerCase?.prompt ?? CASES[name];
    const before = snapshot(work);
    const journals = new Set(listEntries(attemptsJournal));
    details.caseSha256 = sha256(before + '\n' + prompt);
    const args = ['--offline', '--no-approve', '--no-mcp', '--no-extensions', '--no-context-files', '--no-skills', '--no-prompt-templates', '-e', plugin, '-e', runtime,
        '--tools', 'read,bash,subagents_enable,subagent', '--mode', 'json', '-p', '--model', model, '--thinking', effort, '--session-dir', sessions, prompt];
    const env = {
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
        return { ...details, status: error.status ?? 'INVALID_RUN', reason: error.message };
    }
}

function main() {
    const { values } = parseArgs({ options: {
        help: { type: 'boolean' }, runtime: { type: 'string' }, model: { type: 'string' },
        effort: { type: 'string', default: 'medium' }, revision: { type: 'string', default: 'HEAD' }, out: { type: 'string' }, case: { type: 'string' },
        'timeout-seconds': { type: 'string', default: '300' }, variant: { type: 'string' },
    } });
    if (values.help) {
        console.log('pi-baseline.mjs --runtime <каталог pi-subagents> --model <provider/id> [--effort medium] [--revision HEAD] [--out <каталог вне репо>] [--case validator-refuted|simple-read|manager-stale-index] [--variant stale|fresh|unrelated] [--timeout-seconds 300]');
        return 0;
    }
    const timeoutSeconds = Number(values['timeout-seconds']);
    const testingManager = values.case === MANAGER_CASE;
    if (!values.model || !values.runtime || !validEfforts.includes(values.effort) || (values.case && !testingManager && !Object.hasOwn(CASES, values.case))
        || (values.variant && (!testingManager || !MANAGER_VARIANTS.includes(values.variant)))
        || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 3600) throw new Error('неверные параметры; см. --help');
    // The same fixture and body are used for both sides, independent of the tested commit.
    const managerCase = testingManager ? { prompt: validateEvalCase(MANAGER_FIXTURE).body.trim(), variant: values.variant ?? 'stale' } : undefined;
    process.umask(0o077);
    const runtime = fs.realpathSync(values.runtime);
    const runtimeManifest = readJson(path.join(runtime, 'package.json'));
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
        host: 'pi', piVersion, commit, pluginVersion: readJson(path.join(plugin, 'package.json')).version, piSubagentsVersion: runtimeManifest.version,
        modelRequested: values.model, effortRequested: values.effort, timeoutSeconds, started: new Date().toISOString(),
        results: [],
    };
    const names = values.case ? [values.case] : Object.keys(CASES);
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
    console.error(`pi-baseline: ${error.message}`);
    process.exitCode = 2;
}

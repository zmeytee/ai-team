#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvalAggregate, EvalGrader, EvalRun } from './eval-output.mts';

const TOKEN_KEYS = ['input', 'cache_write', 'cache_read', 'output'] as const;
type Tokens = Record<typeof TOKEN_KEYS[number], number>;
type TokenTotals = Tokens & { total: number };
type Counts = Record<string, number>;
interface TranscriptUsage {
    input_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens?: number;
}
interface ModelUsage {
    inputTokens?: number;
    cacheCreationInputTokens?: number;
    cacheReadInputTokens?: number;
    outputTokens?: number;
}
interface TranscriptRecord {
    type?: string;
    subtype?: string;
    timestamp?: unknown;
    message?: unknown;
    effort?: string;
    parent_tool_use_id?: string;
}
interface TranscriptMessage {
    id?: string;
    model?: string;
    content?: unknown;
    usage?: unknown;
}
interface TranscriptBlock { type?: string; id?: string; name?: string; text?: string }
interface SubagentMeta {
    parentAgentId?: string;
    toolUseId?: string;
    spawnDepth?: number;
    agentType?: string;
}
export interface SubagentLink {
    id: string;
    type?: string;
    meta: SubagentMeta;
    tool_ids: Set<string | undefined>;
    parent?: string | null;
}

type TranscriptScan = ReturnType<typeof scanTranscript>;
type TranscriptSummary = ReturnType<typeof summarize>;
interface Grade {
    passed: boolean;
    scored?: boolean;
    regraded?: boolean;
    was?: boolean;
}
export interface MetricsRow {
    case: string;
    arm: string;
    run: number;
    score?: number | null;
    error?: string | null;
    turns?: number | null;
    eval_seconds?: number | null;
    source?: string;
    graders: Record<string, Grade>;
    judge_saw_report?: boolean | null;
    main?: TranscriptSummary;
    session_seconds?: number | null;
    role?: TranscriptSummary & { agents: number; nested: number; answer_chars: number };
    subagent_types?: (string | undefined)[];
    subagents_unlinked?: number;
    run_tokens?: TokenTotals;
    model_usage_check?: string;
}

// Нормализация внешнего JSON; описываем только поля, которые читает стенд.
function asRecord<T extends object = Record<string, unknown>>(value: unknown): Partial<T> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Partial<T> : {};
}

function parseTs(value: unknown): number | null {
    if (typeof value !== 'string') return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

export function readJsonl(filePath: string): unknown[] {
    const rows: unknown[] = [];
    for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
        try {
            rows.push(JSON.parse(line));
        } catch {}
    }
    return rows;
}

function emptyTokens(): Tokens {
    return { input: 0, cache_write: 0, cache_read: 0, output: 0 };
}

function addTokens(accumulator: Tokens, other: Tokens): Tokens {
    for (const key of TOKEN_KEYS) accumulator[key] += other[key];
    return accumulator;
}

function withTotal(tokens: Tokens): TokenTotals {
    return { ...tokens, total: TOKEN_KEYS.reduce((sum, key) => sum + tokens[key], 0) };
}

export function scanTranscript(filePath: string) {
    const usageById = new Map<string, TranscriptUsage>();
    const textById = new Map<string | undefined, string[]>();
    let lastTextId: string | null | undefined = null;
    const toolIds = new Set<string | undefined>();
    const tools: Counts = {};
    const models: Counts = {};
    const efforts: Counts = {};
    let first = null;
    let last = null;
    for (const value of readJsonl(filePath)) {
        const record = asRecord<TranscriptRecord>(value);
        const timestamp = record.timestamp ? parseTs(record.timestamp) : null;
        if (timestamp !== null) {
            if (first === null || timestamp < first) first = timestamp;
            if (last === null || timestamp > last) last = timestamp;
        }
        if (record.type !== 'assistant') continue;
        const message = asRecord<TranscriptMessage>(record.message);
        const messageId = message.id;
        if (message.model) models[message.model] = (models[message.model] || 0) + 1;
        if (record.effort) efforts[record.effort] = (efforts[record.effort] || 0) + 1;
        if (messageId && !usageById.has(messageId) && message.usage) usageById.set(messageId, asRecord<TranscriptUsage>(message.usage));
        const content: unknown[] = Array.isArray(message.content) ? message.content : [];
        for (const item of content) {
            const block = asRecord<TranscriptBlock>(item);
            if (block.type === 'tool_use' && !toolIds.has(block.id)) {
                toolIds.add(block.id);
                const name = String(block.name);
                tools[name] = (tools[name] || 0) + 1;
            } else if (block.type === 'text' && block.text) {
                const chunks = textById.get(messageId) ?? [];
                chunks.push(block.text);
                textById.set(messageId, chunks);
                lastTextId = messageId;
            }
        }
    }
    const tokens = emptyTokens();
    for (const usage of usageById.values()) {
        tokens.input += usage.input_tokens || 0;
        tokens.cache_write += usage.cache_creation_input_tokens || 0;
        tokens.cache_read += usage.cache_read_input_tokens || 0;
        tokens.output += usage.output_tokens || 0;
    }
    const answer = lastTextId ? (textById.get(lastTextId) || []).join('') : '';
    return {
        requests: usageById.size,
        tokens,
        tool_calls: toolIds.size,
        tools,
        models,
        efforts,
        first,
        last,
        answer_chars: Array.from(answer).length,
        tool_ids: toolIds,
    };
}

function span(first: number | null, last: number | null): number | null {
    return first !== null && last !== null ? Math.round((last - first) / 100) / 10 : null;
}

export function summarize(scans: TranscriptScan[]) {
    const tokens = emptyTokens();
    const tools: Counts = {};
    const models: Counts = {};
    const efforts: Counts = {};
    let first = null;
    let last = null;
    for (const scan of scans) {
        addTokens(tokens, scan.tokens);
        for (const [source, destination] of [[scan.tools, tools], [scan.models, models], [scan.efforts, efforts]]) {
            for (const [key, value] of Object.entries(source)) destination[key] = (destination[key] || 0) + value;
        }
        if (scan.first !== null && (first === null || scan.first < first)) first = scan.first;
        if (scan.last !== null && (last === null || scan.last > last)) last = scan.last;
    }
    return {
        requests: scans.reduce((sum, scan) => sum + scan.requests, 0),
        tokens: withTotal(tokens),
        tool_calls: scans.reduce((sum, scan) => sum + scan.tool_calls, 0),
        tools,
        models,
        efforts,
        seconds: span(first, last),
    };
}

function lastResult(tracePath: string): unknown {
    let result: unknown = null;
    for (const record of readJsonl(tracePath)) {
        if (asRecord(record).type === 'result') result = record;
    }
    return result;
}

export function modelUsageCheck(tracePath: string | null, total: Tokens): string {
    const result = tracePath && fs.existsSync(tracePath) ? lastResult(tracePath) : null;
    const modelUsage = asRecord(asRecord(result).modelUsage);
    if (Object.keys(modelUsage).length === 0) return 'нет данных';
    const reference = emptyTokens();
    for (const value of Object.values(modelUsage)) {
        const usage = asRecord<ModelUsage>(value);
        reference.input += usage.inputTokens || 0;
        reference.cache_write += usage.cacheCreationInputTokens || 0;
        reference.cache_read += usage.cacheReadInputTokens || 0;
        reference.output += usage.outputTokens || 0;
    }
    const differences = TOKEN_KEYS.filter(key => total[key] !== reference[key]).map(key => `${key} ${total[key] - reference[key] >= 0 ? '+' : ''}${total[key] - reference[key]}`);
    return differences.length === 0 ? 'сходится' : `расходится: ${differences.join(', ')}`;
}

type RunSource = [source: 'raw' | 'keep-temp', trace: string, projects: string] | ['нет', null, null];

function runSources(launch: string, caseName: string, arm: string, index: number, run: EvalRun): RunSource {
    const raw = path.join(launch, 'raw', caseName, `${arm}-${index}`);
    if (fs.existsSync(raw) && fs.statSync(raw).isDirectory()) return ['raw', path.join(raw, 'trace.jsonl'), path.join(raw, 'transcripts')];
    const tracePath = run.tracePath || '';
    if (tracePath && fs.existsSync(tracePath)) {
        const root = path.dirname(path.dirname(tracePath));
        return ['keep-temp', tracePath, path.join(root, 'config', 'projects')];
    }
    return ['нет', null, null];
}

function reportRecords(traceLines: string[]): string[] {
    const records = [];
    for (const line of traceLines) {
        let record;
        try {
            record = asRecord(JSON.parse(line));
        } catch {
            continue;
        }
        if (record.type === 'system' && record.subtype === 'task_notification') records.push(line);
        else if (record.type === 'user' && !record.parent_tool_use_id && line.includes('Subagent hand-back')) records.push(line);
    }
    return records;
}

export function judgeWindow(run: { graders?: Pick<EvalGrader, 'judgeVotes' | 'evidence'>[] | null }, traceLines: string[]): boolean | null {
    const evidences = (run.graders || []).flatMap(grader => grader.judgeVotes !== undefined && grader.judgeVotes !== null && grader.evidence ? [grader.evidence] : []);
    const reports = reportRecords(traceLines);
    if (evidences.length === 0 || reports.length === 0) return null;
    for (const evidence of evidences) {
        const seen = new Set(evidence.split('\n'));
        if (!reports.some(line => seen.has(line))) return false;
    }
    return true;
}

function namePattern(pattern: string): RegExp {
    const source = pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${source}$`);
}

function matchFiles(base: string, segments: string[]): string[] {
    if (segments.length === 0) return fs.existsSync(base) ? [base] : [];
    const [head, ...rest] = segments;
    if (!head.includes('*')) return matchFiles(path.join(base, head), rest);
    let names;
    try {
        names = fs.readdirSync(base).sort();
    } catch {
        return [];
    }
    const pattern = namePattern(head);
    return names.filter(name => pattern.test(name)).flatMap(name => matchFiles(path.join(base, name), rest));
}

export function graderFiles(evalsDir: string, caseName: string): Record<string, Record<string, string>> {
    const graders: Record<string, Record<string, string>> = {};
    for (const filePath of matchFiles(path.join(evalsDir, caseName, 'graders'), ['*.md']).sort()) {
        const head = fs.readFileSync(filePath, 'utf8').split('\n---', 1)[0];
        const fields: Record<string, string> = {};
        for (const match of head.matchAll(/^(\w+): '?(.*?)'?$/gm)) fields[match[1]] = match[2];
        if (fields.type === 'regex' && fields.target === 'trace') graders[path.basename(filePath).slice(0, -3)] = fields;
    }
    return graders;
}

export function regrade(row: MetricsRow, evalsDir: string, traceText: string): void {
    for (const [name, fields] of Object.entries(graderFiles(evalsDir, row.case))) {
        const flags = `${(fields.flags || '').includes('i') ? 'i' : ''}${(fields.flags || '').includes('m') ? 'm' : ''}${(fields.flags || '').includes('s') ? 's' : ''}`;
        const found = new RegExp(fields.pattern, flags).test(traceText);
        const passed = fields.match === 'not_contains' ? !found : found;
        const old = row.graders[name]?.passed;
        row.graders[name] = { passed, scored: true, regraded: true, was: old };
    }
}

function linkParents<T extends SubagentLink>(subagents: T[]): [Map<string, T>, number] {
    const byId = new Map(subagents.map(subagent => [subagent.id, subagent]));
    const toolOwner = new Map<string | undefined, string>();
    for (const subagent of subagents) {
        for (const toolId of subagent.tool_ids) toolOwner.set(toolId, subagent.id);
    }
    let unlinked = 0;
    for (const subagent of subagents) {
        const candidate = subagent.meta.parentAgentId || toolOwner.get(subagent.meta.toolUseId);
        subagent.parent = candidate !== undefined && byId.has(candidate) && candidate !== subagent.id ? candidate : null;
        if (subagent.parent === null && (subagent.meta.spawnDepth || 1) > 1) unlinked += 1;
    }
    return [byId, unlinked];
}

export function roleSubtree<T extends SubagentLink>(subagents: T[], role: string | null): [T[], T[], number] {
    const [byId, unlinked] = linkParents(subagents);
    function ancestors(subagent: T): T[] {
        const result: T[] = [];
        const seen = new Set<string>();
        let current = subagent;
        while (current.parent && !seen.has(current.parent)) {
            seen.add(current.parent);
            const parent = byId.get(current.parent);
            if (!parent) break;
            current = parent;
            result.push(current);
        }
        return result;
    }
    const roots = subagents.filter(subagent => (
        (subagent.type === role && !ancestors(subagent).some(parent => parent.type === role))
        || (!role && subagent.parent === null)
    ));
    const rootIds = new Set(roots.map(subagent => subagent.id));
    const tree = subagents.filter(subagent => rootIds.has(subagent.id) || ancestors(subagent).some(parent => rootIds.has(parent.id)));
    return [roots, tree, unlinked];
}

export function collectRun(launch: string, caseName: string, arm: string, index: number, run: EvalRun, role: string | null, regradeEvals: string | null = null): MetricsRow {
    const [source, trace, projects] = runSources(launch, caseName, arm, index, run);
    const row: MetricsRow = {
        case: caseName,
        arm,
        run: index,
        score: run.score ?? null,
        error: run.error ?? null,
        turns: run.turns ?? null,
        eval_seconds: run.durationSeconds ?? null,
        source,
        graders: Object.fromEntries((run.graders || []).map(grader => [grader.name, { passed: Boolean(grader.passed), scored: grader.scored ?? true }])),
    };
    if (source === 'нет') return row;
    const traceText = fs.readFileSync(trace, 'utf8');
    row.judge_saw_report = judgeWindow(run, traceText.split('\n').filter(line => line.trim()));
    if (regradeEvals) regrade(row, regradeEvals, traceText);
    const mains = matchFiles(projects, ['*', '*.jsonl']).sort().map(scanTranscript);
    const subagents: (TranscriptScan & SubagentLink)[] = [];
    for (const filePath of matchFiles(projects, ['*', '*', 'subagents', 'agent-*.jsonl']).sort()) {
        const metaPath = `${filePath.slice(0, -'.jsonl'.length)}.meta.json`;
        const meta = fs.existsSync(metaPath) ? asRecord<SubagentMeta>(JSON.parse(fs.readFileSync(metaPath, 'utf8'))) : {};
        subagents.push({
            ...scanTranscript(filePath),
            id: path.basename(filePath).slice('agent-'.length, -'.jsonl'.length),
            type: meta.agentType,
            meta,
        });
    }
    const [roots, mine, unlinked] = roleSubtree(subagents, role);
    roots.sort((left, right) => Number(left.last !== null) - Number(right.last !== null) || (left.last || 0) - (right.last || 0));
    row.main = summarize(mains);
    row.session_seconds = row.main.seconds;
    row.role = { ...summarize(mine), agents: mine.length, nested: mine.length - roots.length,
        answer_chars: roots.at(-1)?.answer_chars ?? 0 };
    row.subagent_types = subagents.map(subagent => subagent.type);
    row.subagents_unlinked = unlinked;
    const everything = summarize([...mains, ...subagents]);
    row.run_tokens = everything.tokens;
    row.model_usage_check = modelUsageCheck(trace, everything.tokens);
    return row;
}

export function collect(launch: string, role: string | null = null, regradeEvals: string | null = null): MetricsRow[] {
    const aggregate: EvalAggregate = JSON.parse(fs.readFileSync(path.join(launch, 'eval/aggregate-result.json'), 'utf8'));
    const rows: MetricsRow[] = [];
    for (const caseResult of aggregate.cases || []) {
        for (const [arm, runs] of Object.entries(caseResult.arms || {})) {
            runs.forEach((run, index) => rows.push(collectRun(launch, caseResult.name, arm, index + 1, run, role, regradeEvals)));
        }
    }
    return rows;
}

function fmtK(number: number | null | undefined): string {
    if (number === null || number === undefined) return '—';
    return number >= 1000 ? `${(number / 1000).toFixed(1)}k` : String(number);
}

function pyStr(value: unknown): string {
    return value === null || value === undefined ? 'None' : String(value);
}

export function markdown(rows: MetricsRow[], title: string): string {
    const out = [
        `## ${title}`,
        '',
        '| кейс | прогон | оценка | грейдеры | судья видел отчёт | eval, с | сессия, с | роль, с | агенты роли | вход | запись кэша | чтение кэша | выход | всего | вызовы | ответ, знаков | токены прогона | сверка |',
        '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ];
    for (const row of rows) {
        const grades = Object.entries(row.graders).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value.passed ? 'P' : 'F'}${value.regraded && value.was !== value.passed ? '*' : ''}`).join(' ');
        const window = row.judge_saw_report === true ? 'да' : row.judge_saw_report === false ? 'НЕТ' : '—';
        let cells;
        if (row.role) {
            const tokens = row.role.tokens;
            const agents = row.role.nested ? `${row.role.agents - row.role.nested}+${row.role.nested}` : String(row.role.agents);
            const check = `${row.model_usage_check}` + (row.subagents_unlinked ? `; без родителя: ${row.subagents_unlinked}` : '');
            cells = [pyStr(row.session_seconds), pyStr(row.role.seconds), agents, fmtK(tokens.input), fmtK(tokens.cache_write), fmtK(tokens.cache_read), fmtK(tokens.output), fmtK(tokens.total), String(row.role.tool_calls), String(row.role.answer_chars), fmtK(row.run_tokens?.total), check];
        } else {
            cells = [...Array(11).fill('—'), 'нет транскриптов'];
        }
        const error = row.error ? ` ошибка: ${row.error}` : '';
        out.push(`| ${row.case} | ${row.arm}-${row.run} | ${pyStr(row.score)} | ${grades}${error} | ${window} | ${pyStr(row.eval_seconds)} | ${cells.join(' | ')} |`);
    }
    return `${out.join('\n')}\n`;
}

type PathOption = 'role' | 'jsonOut' | 'mdOut' | 'regradeEvals';

function parseArgs(argv: string[]) {
    const options: Record<PathOption | 'launch', string | null> & { help: boolean } = {
        launch: null, role: null, jsonOut: null, mdOut: null, regradeEvals: null, help: false,
    };
    const names: Partial<Record<string, PathOption>> = { '--role': 'role', '--json': 'jsonOut', '--md': 'mdOut', '--regrade-evals': 'regradeEvals' };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        const equals = arg.indexOf('=');
        const key = names[arg] ?? (arg.startsWith('--') && equals >= 0 ? names[arg.slice(0, equals)] : undefined);
        if (arg === '-h' || arg === '--help') options.help = true;
        else if (key) {
            if (equals < 0 && index + 1 >= argv.length) throw new Error(`${arg}: нужно значение`);
            options[key] = equals < 0 ? argv[++index] : arg.slice(equals + 1);
        } else if (arg.startsWith('-')) throw new Error(`неизвестный параметр ${arg}`);
        else if (options.launch) throw new Error('лишний позиционный аргумент');
        else options.launch = arg;
    }
    return options;
}

export function main(argv: string[]): number {
    const args = parseArgs(argv);
    if (args.help) {
        process.stdout.write('metrics.mts <каталог запуска> [--role ТИП] [--json ФАЙЛ] [--md ФАЙЛ] [--regrade-evals КАТАЛОГ_КЕЙСОВ]\n');
        return 0;
    }
    if (!args.launch) throw new Error('нужен каталог запуска');
    const rows = collect(args.launch, args.role, args.regradeEvals);
    const text = markdown(rows, `Прогоны: ${path.basename(path.resolve(args.launch))}`);
    if (args.jsonOut) fs.writeFileSync(args.jsonOut, JSON.stringify(rows, null, 1));
    if (args.mdOut) fs.writeFileSync(args.mdOut, text);
    process.stdout.write(text);
    return 0;
}

const invoked = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) process.exitCode = main(process.argv.slice(2));

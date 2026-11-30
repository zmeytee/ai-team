#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOKEN_KEYS = ['input', 'cache_write', 'cache_read', 'output'];

function asRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function parseTs(value) {
    if (typeof value !== 'string') return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

export function readJsonl(filePath) {
    const rows = [];
    for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
        try {
            rows.push(JSON.parse(line));
        } catch {}
    }
    return rows;
}

function emptyTokens() {
    return Object.fromEntries(TOKEN_KEYS.map(key => [key, 0]));
}

function addTokens(accumulator, other) {
    for (const key of TOKEN_KEYS) accumulator[key] += other[key];
    return accumulator;
}

function withTotal(tokens) {
    return { ...tokens, total: TOKEN_KEYS.reduce((sum, key) => sum + tokens[key], 0) };
}

export function scanTranscript(filePath) {
    const usageById = new Map();
    const textById = new Map();
    let lastTextId = null;
    const toolIds = new Set();
    const tools = {};
    const models = {};
    const efforts = {};
    let first = null;
    let last = null;
    for (const value of readJsonl(filePath)) {
        const record = asRecord(value);
        const timestamp = record.timestamp ? parseTs(record.timestamp) : null;
        if (timestamp !== null) {
            if (first === null || timestamp < first) first = timestamp;
            if (last === null || timestamp > last) last = timestamp;
        }
        if (record.type !== 'assistant') continue;
        const message = asRecord(record.message);
        const messageId = message.id;
        if (message.model) models[message.model] = (models[message.model] || 0) + 1;
        if (record.effort) efforts[record.effort] = (efforts[record.effort] || 0) + 1;
        if (messageId && !usageById.has(messageId) && message.usage) usageById.set(messageId, asRecord(message.usage));
        const content = Array.isArray(message.content) ? message.content : [];
        for (const item of content) {
            const block = asRecord(item);
            if (block.type === 'tool_use' && !toolIds.has(block.id)) {
                toolIds.add(block.id);
                tools[block.name] = (tools[block.name] || 0) + 1;
            } else if (block.type === 'text' && block.text) {
                if (!textById.has(messageId)) textById.set(messageId, []);
                textById.get(messageId).push(block.text);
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

function span(first, last) {
    return first !== null && last !== null ? Math.round((last - first) / 100) / 10 : null;
}

export function summarize(scans) {
    const tokens = emptyTokens();
    const tools = {};
    const models = {};
    const efforts = {};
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

function lastResult(tracePath) {
    let result = null;
    for (const record of readJsonl(tracePath)) {
        if (asRecord(record).type === 'result') result = record;
    }
    return result;
}

export function modelUsageCheck(tracePath, total) {
    const result = tracePath && fs.existsSync(tracePath) ? lastResult(tracePath) : null;
    const modelUsage = asRecord(asRecord(result).modelUsage);
    if (Object.keys(modelUsage).length === 0) return 'нет данных';
    const reference = emptyTokens();
    for (const value of Object.values(modelUsage)) {
        const usage = asRecord(value);
        reference.input += usage.inputTokens || 0;
        reference.cache_write += usage.cacheCreationInputTokens || 0;
        reference.cache_read += usage.cacheReadInputTokens || 0;
        reference.output += usage.outputTokens || 0;
    }
    const differences = TOKEN_KEYS.filter(key => total[key] !== reference[key]).map(key => `${key} ${total[key] - reference[key] >= 0 ? '+' : ''}${total[key] - reference[key]}`);
    return differences.length === 0 ? 'сходится' : `расходится: ${differences.join(', ')}`;
}

function runSources(launch, caseName, arm, index, run) {
    const raw = path.join(launch, 'raw', caseName, `${arm}-${index}`);
    if (fs.existsSync(raw) && fs.statSync(raw).isDirectory()) return ['raw', path.join(raw, 'trace.jsonl'), path.join(raw, 'transcripts')];
    const tracePath = run.tracePath || '';
    if (tracePath && fs.existsSync(tracePath)) {
        const root = path.dirname(path.dirname(tracePath));
        return ['keep-temp', tracePath, path.join(root, 'config', 'projects')];
    }
    return ['нет', null, null];
}

function reportRecords(traceLines) {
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

export function judgeWindow(run, traceLines) {
    const evidences = (run.graders || []).filter(grader => grader.judgeVotes !== undefined && grader.judgeVotes !== null && grader.evidence).map(grader => grader.evidence);
    const reports = reportRecords(traceLines);
    if (evidences.length === 0 || reports.length === 0) return null;
    for (const evidence of evidences) {
        const seen = new Set(evidence.split('\n'));
        if (!reports.some(line => seen.has(line))) return false;
    }
    return true;
}

function namePattern(pattern) {
    const source = pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${source}$`);
}

function matchFiles(base, segments) {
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

export function graderFiles(evalsDir, caseName) {
    const graders = {};
    for (const filePath of matchFiles(path.join(evalsDir, caseName, 'graders'), ['*.md']).sort()) {
        const head = fs.readFileSync(filePath, 'utf8').split('\n---', 1)[0];
        const fields = {};
        for (const match of head.matchAll(/^(\w+): '?(.*?)'?$/gm)) fields[match[1]] = match[2];
        if (fields.type === 'regex' && fields.target === 'trace') graders[path.basename(filePath).slice(0, -3)] = fields;
    }
    return graders;
}

export function regrade(row, evalsDir, traceText) {
    for (const [name, fields] of Object.entries(graderFiles(evalsDir, row.case))) {
        const flags = `${(fields.flags || '').includes('i') ? 'i' : ''}${(fields.flags || '').includes('m') ? 'm' : ''}${(fields.flags || '').includes('s') ? 's' : ''}`;
        const found = new RegExp(fields.pattern, flags).test(traceText);
        const passed = fields.match === 'not_contains' ? !found : found;
        const old = row.graders[name]?.passed;
        row.graders[name] = { passed, scored: true, regraded: true, was: old };
    }
}

function linkParents(subagents) {
    const byId = new Map(subagents.map(subagent => [subagent.id, subagent]));
    const toolOwner = new Map();
    for (const subagent of subagents) {
        for (const toolId of subagent.tool_ids) toolOwner.set(toolId, subagent.id);
    }
    let unlinked = 0;
    for (const subagent of subagents) {
        const candidate = subagent.meta.parentAgentId || toolOwner.get(subagent.meta.toolUseId);
        subagent.parent = byId.has(candidate) && candidate !== subagent.id ? candidate : null;
        if (subagent.parent === null && (subagent.meta.spawnDepth || 1) > 1) unlinked += 1;
    }
    return [byId, unlinked];
}

export function roleSubtree(subagents, role) {
    const [byId, unlinked] = linkParents(subagents);
    function ancestors(subagent) {
        const result = [];
        const seen = new Set();
        let current = subagent;
        while (current.parent && !seen.has(current.parent)) {
            seen.add(current.parent);
            current = byId.get(current.parent);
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

export function collectRun(launch, caseName, arm, index, run, role, regradeEvals = null) {
    const [source, trace, projects] = runSources(launch, caseName, arm, index, run);
    const row = {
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
    const subagents = [];
    for (const filePath of matchFiles(projects, ['*', '*', 'subagents', 'agent-*.jsonl']).sort()) {
        const metaPath = `${filePath.slice(0, -'.jsonl'.length)}.meta.json`;
        const meta = fs.existsSync(metaPath) ? asRecord(JSON.parse(fs.readFileSync(metaPath, 'utf8'))) : {};
        const scan = scanTranscript(filePath);
        scan.id = path.basename(filePath).slice('agent-'.length, -'.jsonl'.length);
        scan.type = meta.agentType;
        scan.meta = meta;
        subagents.push(scan);
    }
    const [roots, mine, unlinked] = roleSubtree(subagents, role);
    roots.sort((left, right) => Number(left.last !== null) - Number(right.last !== null) || (left.last || 0) - (right.last || 0));
    row.main = summarize(mains);
    row.session_seconds = row.main.seconds;
    row.role = summarize(mine);
    row.role.agents = mine.length;
    row.role.nested = mine.length - roots.length;
    row.role.answer_chars = roots.length > 0 ? roots.at(-1).answer_chars : 0;
    row.subagent_types = subagents.map(subagent => subagent.type);
    row.subagents_unlinked = unlinked;
    const everything = summarize([...mains, ...subagents]);
    row.run_tokens = everything.tokens;
    row.model_usage_check = modelUsageCheck(trace, everything.tokens);
    return row;
}

export function collect(launch, role = null, regradeEvals = null) {
    const aggregate = JSON.parse(fs.readFileSync(path.join(launch, 'eval/aggregate-result.json'), 'utf8'));
    const rows = [];
    for (const caseResult of aggregate.cases || []) {
        for (const [arm, runs] of Object.entries(caseResult.arms || {})) {
            runs.forEach((run, index) => rows.push(collectRun(launch, caseResult.name, arm, index + 1, run, role, regradeEvals)));
        }
    }
    return rows;
}

function fmtK(number) {
    if (number === null || number === undefined) return '—';
    return number >= 1000 ? `${(number / 1000).toFixed(1)}k` : String(number);
}

function pyStr(value) {
    return value === null || value === undefined ? 'None' : String(value);
}

export function markdown(rows, title) {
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
            const check = row.model_usage_check + (row.subagents_unlinked ? `; без родителя: ${row.subagents_unlinked}` : '');
            cells = [pyStr(row.session_seconds), pyStr(row.role.seconds), agents, fmtK(tokens.input), fmtK(tokens.cache_write), fmtK(tokens.cache_read), fmtK(tokens.output), fmtK(tokens.total), String(row.role.tool_calls), String(row.role.answer_chars), fmtK(row.run_tokens.total), check];
        } else {
            cells = [...Array(11).fill('—'), 'нет транскриптов'];
        }
        const error = row.error ? ` ошибка: ${row.error}` : '';
        out.push(`| ${row.case} | ${row.arm}-${row.run} | ${pyStr(row.score)} | ${grades}${error} | ${window} | ${pyStr(row.eval_seconds)} | ${cells.join(' | ')} |`);
    }
    return `${out.join('\n')}\n`;
}

function parseArgs(argv) {
    const options = { launch: null, role: null, jsonOut: null, mdOut: null, regradeEvals: null, help: false };
    const names = { '--role': 'role', '--json': 'jsonOut', '--md': 'mdOut', '--regrade-evals': 'regradeEvals' };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '-h' || arg === '--help') options.help = true;
        else if (names[arg]) {
            if (index + 1 >= argv.length) throw new Error(`${arg}: нужно значение`);
            options[names[arg]] = argv[++index];
        } else if (arg.startsWith('--') && arg.includes('=') && names[arg.slice(0, arg.indexOf('='))]) {
            options[names[arg.slice(0, arg.indexOf('='))]] = arg.slice(arg.indexOf('=') + 1);
        } else if (arg.startsWith('-')) throw new Error(`неизвестный параметр ${arg}`);
        else if (options.launch) throw new Error('лишний позиционный аргумент');
        else options.launch = arg;
    }
    return options;
}

export function main(argv) {
    const args = parseArgs(argv);
    if (args.help) {
        process.stdout.write('metrics.mjs <каталог запуска> [--role ТИП] [--json ФАЙЛ] [--md ФАЙЛ] [--regrade-evals КАТАЛОГ_КЕЙСОВ]\n');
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

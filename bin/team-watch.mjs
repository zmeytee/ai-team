import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const PROG = 'team-watch';
const FINISH_GRACE = 90;
const WAKE_GRACE = 180;
const FIND_WAIT = 60;
const AGENT_ID = /^a[0-9a-f]{8,}$/;
const WORKFLOW_ID = /^wf_[A-Za-z0-9_-]+$/;

class Bad extends Error {}

function emit(text) {
    process.stdout.write(`${text}\n`);
}

function expandHome(value) {
    if (value === '~') return os.homedir();
    if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
    return value;
}

function realpath(value) {
    try {
        return fs.realpathSync(value);
    } catch {
        return path.resolve(value);
    }
}

function configDir() {
    return realpath(expandHome(process.env.CLAUDE_CONFIG_DIR || '~/.claude'));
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
        names = fs.readdirSync(base);
    } catch {
        return [];
    }
    const pattern = namePattern(head);
    return names.filter(name => pattern.test(name)).flatMap(name => matchFiles(path.join(base, name), rest));
}

function find(tail) {
    return matchFiles(path.join(configDir(), 'projects'), ['*', '*', ...tail.split('/')]);
}

function short(value, limit = 70) {
    let text = String(value).replace(/\s+/g, ' ').trim();
    text = text.replace(/\d{6,}/g, match => '#'.repeat(match.length));
    const chars = Array.from(text);
    return chars.length <= limit ? text : `${chars.slice(0, limit - 1).join('')}…`;
}

function minutes(seconds) {
    return seconds < 60 ? '<1 мин' : `${Math.floor(seconds / 60)} мин`;
}

function asRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function toolDesc(name, input) {
    const inp = asRecord(input);
    if (name === 'Bash') {
        const extra = [];
        if (inp.timeout) {
            const timeout = Number(inp.timeout);
            if (Number.isFinite(timeout)) extra.push(`таймаут ${Math.floor(Math.trunc(timeout) / 1000)} с`);
        }
        if (inp.run_in_background) extra.push('в фоне');
        const tail = extra.length > 0 ? ` (${extra.join(', ')})` : '';
        return `Bash «${short(inp.command ?? '')}»${tail}`;
    }
    for (const key of ['file_path', 'path', 'pattern', 'url', 'description', 'query', 'name', 'to']) {
        if (inp[key]) {
            let value = String(inp[key]);
            if (key === 'file_path' || key === 'path') {
                value = path.basename(value.replace(/\/+$/g, '')) || value;
            }
            return `${name} «${short(value, 50)}»`;
        }
    }
    return name;
}

function tailRecords(filePath) {
    try {
        const size = fs.statSync(filePath).size;
        let chunk = 262144;
        while (true) {
            const fd = fs.openSync(filePath, 'r');
            let data;
            try {
                data = Buffer.alloc(Math.min(chunk, size));
                const bytes = fs.readSync(fd, data, 0, data.length, Math.max(0, size - chunk));
                data = data.subarray(0, bytes);
            } finally {
                fs.closeSync(fd);
            }
            let lines = data.toString('utf8').split('\n');
            if (size > chunk) lines = lines.slice(1);
            const records = [];
            for (const line of lines) {
                if (!line.trim()) continue;
                try {
                    records.push(JSON.parse(line));
                } catch {}
            }
            if (records.length >= 3 || chunk >= size || chunk >= 8 * 1048576) return records.slice(-30);
            chunk *= 4;
        }
    } catch {
        return [];
    }
}

function blocksOf(record) {
    const content = asRecord(asRecord(record).message).content;
    if (typeof content === 'string') return [{ type: 'text', text: content }];
    return Array.isArray(content) ? content.filter(block => block !== null && typeof block === 'object' && !Array.isArray(block)) : [];
}

function interrupted(blocks) {
    return blocks.some(block => block.type === 'text' && String(block.text ?? '').startsWith('[Request interrupted'));
}

function mtime(filePath) {
    return fs.statSync(filePath).mtimeMs / 1000;
}

function agentState(filePath, now) {
    let silent;
    try {
        silent = now - mtime(filePath);
    } catch {
        return { finished: false, silent: 0, doing: 'транскрипта ещё нет', path: filePath };
    }
    const records = tailRecords(filePath);
    const toolBefore = new Map();
    let lastTool = null;
    records.forEach((record, index) => {
        toolBefore.set(index, lastTool);
        for (const block of blocksOf(record)) {
            if (block.type === 'tool_use') lastTool = block.name || '?';
        }
    });
    let doing = 'нет записей';
    let finished = false;
    let stopped = false;
    for (let index = records.length - 1; index >= 0; index -= 1) {
        const record = asRecord(records[index]);
        const kind = record.type;
        const blocks = blocksOf(record);
        if (kind === 'assistant') {
            const uses = blocks.filter(block => block.type === 'tool_use');
            if (uses.length > 0) {
                const use = uses.at(-1);
                doing = `ждёт ${toolDesc(use.name || '?', use.input)}`;
            } else if (asRecord(record.message).stop_reason === 'end_turn') {
                doing = 'закончил';
                finished = true;
            } else {
                doing = 'пишет ответ';
            }
            break;
        }
        if (kind === 'user') {
            if (record.toolEndsTurn) {
                doing = 'закончил';
                finished = true;
            } else if (interrupted(blocks)) {
                doing = 'прерван';
                finished = true;
                stopped = true;
            } else if (blocks.some(block => block.type === 'tool_result')) {
                const previous = toolBefore.get(index);
                doing = `думает над результатом${previous ? ` ${previous}` : ''}`;
            } else {
                doing = 'получил сообщение';
            }
            break;
        }
        if (kind === 'system') {
            doing = `служебная запись: ${short(record.subtype || record.content || '', 50)}`;
            break;
        }
    }
    return { finished, stopped, silent, doing, path: filePath };
}

function agentLabel(filePath) {
    const meta = `${filePath.slice(0, -'.jsonl'.length)}.meta.json`;
    try {
        const description = asRecord(JSON.parse(fs.readFileSync(meta, 'utf8'))).description;
        if (description) return short(description, 40);
    } catch {}
    return path.basename(filePath).slice('agent-'.length, -'.jsonl'.length);
}

class Workflow {
    constructor(runDir) {
        this.dir = runDir;
        this.name = path.basename(runDir.replace(/\/+$/g, ''));
        this.idleSince = null;
    }

    poll(now) {
        const labels = new Map();
        const latest = new Map();
        const done = new Set();
        try {
            const lines = fs.readFileSync(path.join(this.dir, 'journal.jsonl'), 'utf8').split('\n');
            for (const line of lines) {
                let record;
                try {
                    record = asRecord(JSON.parse(line));
                } catch {
                    continue;
                }
                const aid = record.agentId;
                if (!aid) continue;
                const key = record.key || aid;
                if (record.type === 'started') {
                    labels.set(aid, short(record.label || record.phase || aid, 40));
                    latest.set(key, aid);
                } else if (record.type === 'result') {
                    done.add(key);
                }
            }
        } catch (error) {
            throw new Bad(`${this.name}: журнал не читается (${error.code || error.message})`);
        }
        const running = [];
        let stopped = 0;
        for (const [key, aid] of latest) {
            if (done.has(key)) continue;
            const state = agentState(path.join(this.dir, `agent-${aid}.jsonl`), now);
            if (state.stopped) {
                stopped += 1;
            } else if (!state.finished) {
                running.push([aid, labels.get(aid), state]);
            }
        }
        if (running.length > 0) {
            this.idleSince = null;
        } else if (this.idleSince === null) {
            this.idleSince = now;
        }
        const finished = running.length === 0 && now - this.idleSince >= FINISH_GRACE;
        const ready = [...latest.keys()].filter(key => done.has(key)).length;
        let head = `пульс ${this.name}: готово ${ready} из ${latest.size}`;
        if (stopped) head += `, прервано ${stopped}`;
        let status;
        if (running.length > 0) {
            const parts = running.map(([, label, state]) => `${label} — ${minutes(state.silent)} тишины, ${state.doing}`);
            status = `${head}; идут: ${parts.join('; ')}`;
        } else {
            status = `${head}, сейчас никто не идёт`;
        }
        return [finished, status, running.map(([aid, label, state]) => [`${this.name} · ${label} (${aid})`, state]), []];
    }
}

function subagentsDir(filePath) {
    let dir = path.dirname(filePath);
    while (path.basename(dir) !== 'subagents' && path.dirname(dir) !== dir) dir = path.dirname(dir);
    return path.basename(dir) === 'subagents' ? dir : path.dirname(filePath);
}

class Tree {
    constructor(filePath) {
        this.sub = subagentsDir(filePath);
        this.calls = new Map();
        this.metas = new Map();
    }

    callIds(filePath) {
        if (!this.calls.has(filePath)) this.calls.set(filePath, { off: 0, ids: new Set() });
        const state = this.calls.get(filePath);
        try {
            const size = fs.statSync(filePath).size;
            if (size < state.off) {
                state.off = 0;
                state.ids = new Set();
            }
            if (size > state.off) {
                const fd = fs.openSync(filePath, 'r');
                let data;
                try {
                    data = Buffer.alloc(size - state.off);
                    const bytes = fs.readSync(fd, data, 0, data.length, state.off);
                    data = data.subarray(0, bytes);
                } finally {
                    fs.closeSync(fd);
                }
                const end = data.lastIndexOf(10) + 1;
                for (const line of data.subarray(0, end).toString('utf8').split('\n')) {
                    if (!line.includes('"tool_use"') || (!line.includes('"Agent"') && !line.includes('"Task"'))) continue;
                    let record;
                    try {
                        record = JSON.parse(line);
                    } catch {
                        continue;
                    }
                    for (const block of blocksOf(record)) {
                        if (block.type === 'tool_use' && (block.name === 'Agent' || block.name === 'Task') && block.id) {
                            state.ids.add(block.id);
                        }
                    }
                }
                state.off += end;
            }
        } catch {}
        return state.ids;
    }

    descendants(root) {
        const metaPaths = [
            ...matchFiles(this.sub, ['agent-*.meta.json']),
            ...matchFiles(this.sub, ['workflows', '*', 'agent-*.meta.json']),
        ];
        for (const metaPath of metaPaths) {
            if (this.metas.has(metaPath)) continue;
            try {
                const data = asRecord(JSON.parse(fs.readFileSync(metaPath, 'utf8')));
                this.metas.set(metaPath, data.toolUseId);
            } catch {}
        }
        const byCall = new Map();
        for (const [metaPath, toolUseId] of this.metas) {
            if (toolUseId) byCall.set(toolUseId, `${metaPath.slice(0, -'.meta.json'.length)}.jsonl`);
        }
        const found = [];
        let queue = [root];
        const seen = new Set([root]);
        while (queue.length > 0 && found.length < 200) {
            const next = [];
            for (const parent of queue) {
                for (const toolUseId of this.callIds(parent)) {
                    const child = byCall.get(toolUseId);
                    if (child && !seen.has(child) && fs.existsSync(child)) {
                        seen.add(child);
                        found.push(child);
                        next.push(child);
                    }
                }
            }
            queue = next;
        }
        return found;
    }
}

class Agent {
    static grace = WAKE_GRACE;

    constructor(filePath) {
        this.path = filePath;
        this.name = `агент ${agentLabel(filePath)}`;
        this.tree = new Tree(filePath);
        this.last = null;
        this.gone = false;
    }

    poll(now) {
        if (this.gone) return [true, `пульс ${this.name}: пропал`, [], []];
        try {
            this.last = mtime(this.path);
        } catch {
            this.gone = true;
            const ago = this.last ? minutes(now - this.last) : 'неизвестно сколько';
            return [true, `пульс ${this.name}: пропал`, [], [
                `пропал ${this.name}: транскрипт исчез, последняя запись ${ago} назад. Был: ${this.path}`,
            ]];
        }
        const own = agentState(this.path, now);
        const kids = this.tree.descendants(this.path).map(kid => [kid, agentState(kid, now)]);
        const alive = kids.filter(([, state]) => !state.finished);
        const kidsLast = Math.max(0, ...kids.map(([, state]) => now - state.silent));
        let doing;
        let where;
        if (own.finished && alive.length === 0) {
            if (this.last >= kidsLast || now - kidsLast >= Agent.grace) {
                return [true, `пульс ${this.name}: закончил${kids.length > 0 ? ` (сабагентов: ${kids.length})` : ''}`, [], []];
            }
            doing = 'сабагенты закончили, родителя ещё не разбудили';
            where = this.path;
        } else if (alive.length > 0) {
            const [kid, state] = alive.reduce((left, right) => right[1].silent < left[1].silent ? right : left);
            const base = own.finished ? 'закончил ход' : own.doing;
            doing = `${base}; сабагентов идёт ${alive.length}, у ${agentLabel(kid)} последнее — ${state.doing}`;
            where = kid;
        } else {
            doing = own.doing;
            where = this.path;
        }
        const silent = now - Math.max(this.last, ...kids.map(([, state]) => now - state.silent));
        const status = `пульс ${this.name}: ${minutes(silent)} тишины, ${doing}`;
        return [false, status, [[this.name, { silent, doing, path: where }]], []];
    }
}

function latestByMtime(paths) {
    return paths.reduce((best, candidate) => best === null || mtime(candidate) > mtime(best) ? candidate : best, null);
}

function resolveTarget(arg) {
    const expanded = expandHome(arg);
    if (fs.existsSync(expanded)) {
        const resolved = fs.realpathSync(expanded);
        if (fs.statSync(resolved).isDirectory() && fs.existsSync(path.join(resolved, 'journal.jsonl'))) {
            return new Workflow(resolved);
        }
        if (path.basename(resolved) === 'journal.jsonl') return new Workflow(path.dirname(resolved));
        if (resolved.endsWith('.jsonl')) return new Agent(resolved);
        throw new Bad(`${arg}: это не транскрипт агента и не журнал воркфлоу`);
    }
    if (WORKFLOW_ID.test(arg)) {
        const hits = find(path.join('subagents', 'workflows', arg, 'journal.jsonl'));
        return hits.length > 0 ? new Workflow(path.dirname(latestByMtime(hits))) : null;
    }
    if (AGENT_ID.test(arg)) {
        const hits = [
            ...find(path.join('subagents', `agent-${arg}.jsonl`)),
            ...find(path.join('subagents', 'workflows', '*', `agent-${arg}.jsonl`)),
        ];
        return hits.length > 0 ? new Agent(latestByMtime(hits)) : null;
    }
    throw new Bad(`${arg}: не похоже ни на wf_…, ни на id агента, ни на путь к файлу`);
}

function parse(argv) {
    const options = { untilStall: false, once: false, stall: 15, beat: 0, poll: 30, grace: WAKE_GRACE };
    const numbers = {
        '--stall': ['stall', 'положительное число минут'],
        '--beat': ['beat', 'неотрицательное число минут (0 — без пульса)'],
        '--poll': ['poll', 'положительное число секунд'],
        '--grace': ['grace', 'неотрицательное число секунд'],
    };
    const targets = [];
    let index = 0;
    while (index < argv.length) {
        const arg = argv[index];
        index += 1;
        if (arg.startsWith('-') && arg !== '-') {
            const eq = arg.indexOf('=');
            const name = eq >= 0 ? arg.slice(0, eq) : arg;
            let value = eq >= 0 ? arg.slice(eq + 1) : '';
            if (name === '--until-stall' || name === '--once') {
                if (eq >= 0) throw new Bad(`${name}: значение не нужно`);
                options[name === '--until-stall' ? 'untilStall' : 'once'] = true;
            } else if (numbers[name]) {
                if (eq < 0) {
                    if (index >= argv.length) throw new Bad(`${name}: нужно значение`);
                    value = argv[index];
                    index += 1;
                }
                const [key, need] = numbers[name];
                const number = value.trim() ? Number(value) : NaN;
                if (!Number.isFinite(number) || number < 0 || (number === 0 && (key === 'stall' || key === 'poll'))) {
                    throw new Bad(`${name}: нужно ${need}, получено «${value}»`);
                }
                options[key] = number;
            } else {
                throw new Bad(`неизвестный параметр «${arg}». Справка: ${PROG} --help`);
            }
        } else {
            targets.push(arg);
        }
    }
    if (targets.length === 0) throw new Bad(`нужна цель: id агента, wf_… или путь. Справка: ${PROG} --help`);
    if (options.once && options.untilStall) throw new Bad('--once показывает состояние, --until-stall сторожит; нужен один из них');
    return [targets, options];
}

function nowSeconds() {
    return Date.now() / 1000;
}

async function main(argv) {
    let args;
    let options;
    try {
        [args, options] = parse(argv);
    } catch (error) {
        if (!(error instanceof Bad)) throw error;
        emit(`ошибка: ${error.message}`);
        return 2;
    }
    Agent.grace = options.grace;

    const targets = [];
    let pending = [...args];
    const deadline = nowSeconds() + (options.once ? 0 : FIND_WAIT);
    while (pending.length > 0) {
        const still = [];
        for (const arg of pending) {
            let target;
            try {
                target = resolveTarget(arg);
            } catch (error) {
                if (!(error instanceof Bad)) throw error;
                emit(`ошибка: ${error.message}`);
                return 2;
            }
            if (target) targets.push(target);
            else still.push(arg);
        }
        pending = still;
        if (pending.length > 0) {
            if (nowSeconds() >= deadline) {
                emit(`ошибка: не нашёл ${pending.join(', ')} среди транскриптов в ${path.join(configDir(), 'projects')}`
                    + ' (каталог настроек — CLAUDE_CONFIG_DIR, по умолчанию ~/.claude): проверь id или передай путь к файлу');
                return 2;
            }
            await delay(5000);
        }
    }

    const stall = options.stall * 60;
    const nextAlarm = new Map();
    let lastBeat = nowSeconds();
    while (true) {
        const now = nowSeconds();
        const statuses = [];
        const alarms = [];
        let done = true;
        for (const target of targets) {
            let polled;
            try {
                polled = target.poll(now);
            } catch (error) {
                if (!(error instanceof Bad)) throw error;
                emit(`ошибка: ${error.message}`);
                return 2;
            }
            const [finished, status, watched, lost] = polled;
            statuses.push(status);
            done = done && finished;
            alarms.push(...lost);
            for (const [key, state] of watched) {
                const due = nextAlarm.get(key) ?? stall;
                if (state.silent < stall) {
                    nextAlarm.set(key, stall);
                } else if (options.once || state.silent >= due) {
                    alarms.push(`тишина ${key}: ${minutes(state.silent)} без записей, последнее — ${state.doing}. `
                        + `Транскрипт: ${state.path}`);
                    nextAlarm.set(key, due + stall);
                }
            }
        }
        if (options.once) {
            emit([...statuses, ...alarms].join('\n'));
            return 0;
        }
        if (options.untilStall) {
            if (alarms.length > 0) {
                emit(alarms[0] + (alarms.length > 1 ? ` (и ещё сигналов: ${alarms.length - 1})` : ''));
                return 1;
            }
        } else {
            if (alarms.length > 0) emit(alarms.join('\n'));
            if (options.beat > 0 && now - lastBeat >= options.beat * 60) {
                emit(statuses.join('\n'));
                lastBeat = now;
            }
        }
        if (done) return 0;
        await delay(options.poll * 1000);
    }
}

process.stdout.on('error', error => {
    if (error.code === 'EPIPE') process.exit(0);
});

try {
    process.exitCode = await main(process.argv.slice(2));
} catch (error) {
    console.error(error);
    process.exitCode = 1;
}

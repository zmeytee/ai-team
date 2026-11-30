#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const DROPPED_KEYS = {
    model: 'модель на стенде не задаётся',
    hooks: 'агенты плагина не поддерживают hooks',
    mcpServers: 'агенты плагина не поддерживают mcpServers',
    permissionMode: 'агенты плагина не поддерживают permissionMode',
};
const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/;

class Refuse extends Error {}

function refuse(message) {
    throw new Refuse(message);
}

function realpath(value) {
    try {
        return fs.realpathSync(value);
    } catch {
        return path.resolve(value);
    }
}

function inside(value, root) {
    const itemPath = realpath(value);
    const rootPath = realpath(root);
    return itemPath === rootPath || itemPath.startsWith(`${rootPath}${path.sep}`);
}

function expandHome(value) {
    if (value === '~') return os.homedir();
    if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
    return value;
}

function stripQuotes(value) {
    return value.replace(/^["']+|["']+$/g, '');
}

export function splitAgent(text, filePath) {
    const lines = text.split('\n');
    if (lines.length === 0 || lines[0].trim() !== '---') refuse(`${filePath}: нет frontmatter`);
    for (let index = 1; index < lines.length; index += 1) {
        if (lines[index].trim() === '---') return [lines.slice(1, index), lines.slice(index + 1).join('\n')];
    }
    refuse(`${filePath}: frontmatter не закрыт`);
}

export function parseFrontmatter(lines, filePath) {
    const entries = [];
    for (const line of lines) {
        const match = KEY_LINE.exec(line);
        if (match) {
            entries.push([match[1], match[2], []]);
        } else if (entries.length > 0 && (line.startsWith(' ') || line.startsWith('\t') || !line.trim())) {
            entries.at(-1)[2].push(line);
        } else {
            refuse(`${filePath}: строка frontmatter не разобрана: ${JSON.stringify(line)}`);
        }
    }
    return entries;
}

export function listValue(value, extra) {
    let text = value.trim();
    if (text.startsWith('[')) {
        return [text.replace(/^\[+|\]+$/g, '').split(',').filter(item => item.trim()).map(item => stripQuotes(item.trim())), 'flow'];
    }
    if (!text && extra.length > 0) {
        return [extra.filter(item => item.trim().startsWith('-')).map(item => stripQuotes(item.trim().slice(1).trim())), 'flow'];
    }
    if (text.length > 1 && text[0] === text.at(-1) && (text[0] === '"' || text[0] === "'")) text = text.slice(1, -1);
    return [text.split(',').filter(item => item.trim()).map(item => item.trim()), 'comma'];
}

function renderList(key, items, style) {
    return style === 'comma' ? [`${key}: ${items.join(', ')}`] : [`${key}: [${items.join(', ')}]`];
}

function skillDir(partsFrom, entry) {
    const name = entry.startsWith('team:') ? entry.split(':', 2)[1] : entry;
    if (partsFrom && fs.existsSync(path.join(partsFrom, 'skills', name, 'SKILL.md'))) return name;
    return null;
}

function homeRefPattern() {
    const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const home = os.homedir().replace(/\/+$/g, '');
    return new RegExp(`(?:~|\\$HOME|\\$\\{HOME\\}|/(?:Users|home)/[^/\\s\`'\"]+|/root|${escape(home)})/\\.claude/`, 'g');
}

export function wrapOne(filePath, partsFrom, agentsDir, pluginDir) {
    const text = fs.readFileSync(filePath, 'utf8');
    const [frontmatter, body] = splitAgent(text, filePath);
    const outLines = [];
    const record = {
        source: path.resolve(filePath),
        source_sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
        dropped_keys: {},
        dropped_tools: [],
        kept_skills: [],
        dropped_skills: [],
        kept_keys: [],
    };
    let role = null;
    for (const [key, value, extra] of parseFrontmatter(frontmatter, filePath)) {
        if (key === 'name') {
            const name = stripQuotes(value.trim());
            role = name.startsWith('team-') ? name.slice('team-'.length) : name;
            if (!/^[a-z0-9][a-z0-9-]*$/.test(role)) refuse(`${filePath}: имя роли ${JSON.stringify(role)} не годится для плагина`);
            outLines.push(`name: ${role}`);
        } else if (DROPPED_KEYS[key]) {
            record.dropped_keys[key] = DROPPED_KEYS[key];
        } else if (key === 'tools') {
            const [items, style] = listValue(value, extra);
            record.dropped_tools = items.filter(item => item.startsWith('mcp__'));
            const kept = items.filter(item => !item.startsWith('mcp__'));
            if (items.length > 0 && kept.length === 0) {
                refuse(`${filePath}: в tools только инструменты MCP — без них список пуст, а пустой tools не равен прежнему набору; оберни агента вручную`);
            }
            outLines.push(...renderList('tools', kept, style));
        } else if (key === 'skills') {
            const [items, style] = listValue(value, extra);
            for (const skill of items) {
                const found = skillDir(partsFrom, skill);
                if (found) {
                    record.kept_skills.push(skill);
                    const destination = path.join(pluginDir, 'skills', found);
                    if (!fs.existsSync(destination)) {
                        fs.cpSync(path.join(partsFrom, 'skills', found), destination, { recursive: true, verbatimSymlinks: true });
                    }
                } else {
                    record.dropped_skills.push(skill);
                }
            }
            if (record.kept_skills.length > 0) outLines.push(...renderList('skills', record.kept_skills, style));
        } else {
            record.kept_keys.push(key);
            outLines.push(`${key}:${value}`, ...extra);
        }
    }
    if (!role) refuse(`${filePath}: во frontmatter нет name`);
    const target = path.join(agentsDir, `${role}.md`);
    if (fs.existsSync(target)) refuse(`две роли с именем ${role}`);
    fs.writeFileSync(target, `---\n${outLines.join('\n')}\n---\n${body}`);
    record.role = role;
    record.agent = `team:${role}`;
    record.home_refs = (body.match(homeRefPattern()) || []).length;
    return record;
}

function writeJson(filePath, value) {
    fs.writeFileSync(filePath, JSON.stringify(value, null, 1));
}

function parseArgs(argv) {
    const options = { out: null, partsFrom: null, agents: [], help: false };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '-h' || arg === '--help') {
            options.help = true;
        } else if (arg === '--out' || arg === '--parts-from') {
            if (index + 1 >= argv.length) refuse(`${arg}: нужно значение`);
            options[arg === '--out' ? 'out' : 'partsFrom'] = argv[++index];
        } else if (arg.startsWith('--out=')) {
            options.out = arg.slice('--out='.length);
        } else if (arg.startsWith('--parts-from=')) {
            options.partsFrom = arg.slice('--parts-from='.length);
        } else if (arg.startsWith('-')) {
            refuse(`неизвестный параметр ${arg}`);
        } else {
            options.agents.push(arg);
        }
    }
    return options;
}

export function main(argv) {
    const args = parseArgs(argv);
    if (args.help) {
        process.stdout.write('wrap-agent.mjs --out КАТАЛОГ [--parts-from КАТАЛОГ_ПЛАГИНА] АГЕНТ.md [АГЕНТ.md …]\n');
        return 0;
    }
    if (!args.out || args.agents.length === 0) refuse('нужны --out и хотя бы один АГЕНТ.md');
    const out = path.resolve(expandHome(args.out));
    if (inside(out, REPO)) refuse('--out внутри репозитория');
    const pluginDir = path.join(out, 'team');
    if (fs.existsSync(pluginDir)) refuse(`${pluginDir} уже есть`);
    const partsFrom = args.partsFrom ? path.resolve(expandHome(args.partsFrom)) : null;
    const agentsDir = path.join(pluginDir, 'agents');
    fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(agentsDir, { recursive: true });
    writeJson(path.join(pluginDir, '.claude-plugin/plugin.json'), {
        name: 'team',
        version: '0.0.0-wrapped',
        description: 'Временный плагин стенда ролей: агенты обвязки, обёрнутые wrap-agent.mjs',
    });
    if (partsFrom && fs.existsSync(path.join(partsFrom, 'bin'))) {
        fs.cpSync(path.join(partsFrom, 'bin'), path.join(pluginDir, 'bin'), { recursive: true, verbatimSymlinks: true });
    }
    const records = args.agents.map(agent => wrapOne(agent, partsFrom, agentsDir, pluginDir));
    writeJson(path.join(out, 'wrap.json'), { plugin: pluginDir, parts_from: partsFrom, agents: records });
    for (const record of records) {
        process.stdout.write(`${record.agent} ← ${path.basename(record.source)}: выброшено инструментов MCP ${record.dropped_tools.length}, навыков ${record.dropped_skills.length}, полей ${Object.keys(record.dropped_keys).join(', ') || 'нет'}; ссылок тела на каталог настроек (~/.claude/ и абсолютных) — ${record.home_refs} (в песочнице не читаются)\n`);
    }
    process.stdout.write(`плагин: ${pluginDir}; для стенда: run.mjs --plugin ${pluginDir}\n`);
    return 0;
}

const invoked = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (error) {
        if (!(error instanceof Refuse)) throw error;
        process.stderr.write(`ОТКАЗ: ${error.message}\n`);
        process.exitCode = 3;
    }
}

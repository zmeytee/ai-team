#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { casesSha } from './run.mts';
import type { LaunchMetadata } from './eval-output.mts';
import type { MetricsRow } from './metrics.mts';

const SIDES = ['A', 'B'] as const;
type Side = typeof SIDES[number];
type Spread = [median: number, min: number, max: number, count: number];
type Direction = 'few' | 'down' | 'up' | 'same' | null;
type ValidityRow = Pick<MetricsRow, 'graders' | 'error' | 'judge_saw_report'> & { role?: { agents: number } | null };

const COST: [title: string, get: (row: MetricsRow) => number | null | undefined][] = [
    ['время сессии, с', row => row.session_seconds],
    ['время роли, с', row => row.role?.seconds],
    ['токены роли: вход', row => row.role?.tokens.input],
    ['токены роли: запись кэша', row => row.role?.tokens.cache_write],
    ['токены роли: чтение кэша', row => row.role?.tokens.cache_read],
    ['токены роли: выход', row => row.role?.tokens.output],
    ['токены роли: всего', row => row.role?.tokens.total],
    ['вызовы инструментов роли', row => row.role?.tool_calls],
    ['ответ роли, знаков', row => row.role?.answer_chars],
    ['токены прогона: всего', row => row.run_tokens?.total],
    ['прогон в eval с оценкой, с', row => row.eval_seconds],
];
const DECISIVE = ['время роли, с', 'токены роли: всего', 'ответ роли, знаков'];
const API_ERROR_MARKS = ['api error', 'rate limit', 'usage limit', 'overloaded', 'http '];
const MIN_RUNS = 2;
const COMPARABLE: [keyof LaunchMetadata, string][] = [['claude_version', 'версия Claude Code'], ['concurrency', '-j'], ['allow_tools', 'гранты'], ['runs', 'прогонов на кейс (--runs)'], ['bg_wait_ms', 'предел фонового ожидания']];

class Refuse extends Error {}

function pyStr(value: unknown): string {
    return value === null || value === undefined ? 'None' : String(value);
}

function loadLaunch(launchPath: string) {
    let meta: LaunchMetadata;
    let rows: MetricsRow[];
    try {
        meta = JSON.parse(fs.readFileSync(path.join(launchPath, 'meta.json'), 'utf8'));
        rows = JSON.parse(fs.readFileSync(path.join(launchPath, 'metrics.json'), 'utf8'));
    } catch (error) {
        throw new Refuse(`${launchPath} — нет meta.json или metrics.json (${error instanceof Error ? error.message : String(error)})`);
    }
    const staged = path.join(launchPath, 'plugin', meta.plugin_name || '', 'evals');
    if (fs.existsSync(staged) && fs.statSync(staged).isDirectory()) meta.evals_sha = casesSha(staged, meta.case || '*');
    return { path: launchPath, meta, rows };
}

export function invalidReason(row: ValidityRow): string | null {
    const dispatch = row.graders.dispatch;
    if (dispatch !== null && dispatch !== undefined && !dispatch.passed) return 'роль не вызвана поручением кейса';
    const error = (row.error || '').toLowerCase();
    if (error && API_ERROR_MARKS.some(mark => error.includes(mark))) return 'ошибка API';
    if (row.judge_saw_report === false) return 'судья не видел отчёт роли (выпал из окна следа)';
    if (!row.role) return 'нет транскриптов';
    if (!row.role.agents) return 'нет транскрипта роли';
    return null;
}

function stable(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        return Object.fromEntries(Object.keys(record).sort().map(key => [key, stable(record[key])]));
    }
    return value;
}

function comparableValue(meta: LaunchMetadata, key: keyof LaunchMetadata): string {
    const value = key === 'claude_version' ? meta.eval?.claudeVersion || meta.claude_version : meta[key];
    return JSON.stringify(stable(value ?? null));
}

function modelsOf(rows: MetricsRow[]): string[] {
    const models = new Set<string>();
    for (const row of rows) {
        for (const model of Object.keys(row.role?.models || {})) models.add(model);
    }
    return [...models].sort();
}

export function spread(values: (number | null | undefined)[]): Spread | null {
    const valid = values.filter(value => value !== null && value !== undefined).sort((left, right) => left - right);
    if (valid.length === 0) return null;
    const middle = Math.floor(valid.length / 2);
    const median = valid.length % 2 ? valid[middle] : (valid[middle - 1] + valid[middle]) / 2;
    return [median, valid[0], valid[valid.length - 1], valid.length];
}

function roundHalfEven(value: number): number {
    const floor = Math.floor(value);
    const difference = value - floor;
    if (difference > 0.5) return floor + 1;
    if (difference < 0.5) return floor;
    return floor % 2 === 0 ? floor : floor + 1;
}

function fmtNum(value: number | null | undefined): string {
    if (value === null || value === undefined) return '—';
    if (!Number.isInteger(value) && Math.abs(value) < 1000) return value.toFixed(1);
    return String(roundHalfEven(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

export function roleFileSha(meta: LaunchMetadata): string | null {
    if (!meta.role) return null;
    const file = `${meta.role.split(':').at(-1)}.md`;
    return meta.agents_sha?.[file] || meta.agents_sha?.[`claude/${file}`] || null;
}

function fmtSpread(value: Spread | null): string {
    return value === null ? '—' : `${fmtNum(value[0])} (${fmtNum(value[1])}–${fmtNum(value[2])})`;
}

export function compareCost(left: Spread | null, right: Spread | null): [string, Direction] {
    if (left === null || right === null) return ['—', null];
    const delta = left[0] ? `${roundHalfEven((right[0] - left[0]) * 100 / left[0]) >= 0 ? '+' : ''}${roundHalfEven((right[0] - left[0]) * 100 / left[0])}%` : right[0] === left[0] ? '0%' : 'н/д';
    if (Math.min(left[3], right[3]) < MIN_RUNS) return [`${delta} (мало прогонов)`, 'few'];
    if (right[2] < left[1]) return [`${delta} ↓`, 'down'];
    if (right[1] > left[2]) return [`${delta} ↑`, 'up'];
    return [`${delta} ≈`, 'same'];
}

type SingleOption = 'nameA' | 'nameB' | 'md';

function parseArgs(argv: string[]) {
    const options = { a: [] as string[], b: [] as string[], nameA: 'A', nameB: 'B', md: null as string | null, force: false, help: false };
    const single: Partial<Record<string, SingleOption>> = { '--name-a': 'nameA', '--name-b': 'nameB', '--md': 'md' };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        const key = single[arg];
        const eq = arg.indexOf('=');
        const inlineKey = arg.startsWith('--') && eq >= 0 ? single[arg.slice(0, eq)] : undefined;
        if (arg === '-h' || arg === '--help') options.help = true;
        else if (arg === '--force') options.force = true;
        else if (arg === '--a' || arg === '--b') {
            const values = [];
            while (index + 1 < argv.length && !argv[index + 1].startsWith('-')) values.push(argv[++index]);
            options[arg === '--a' ? 'a' : 'b'].push(...values);
        } else if (key) {
            if (index + 1 >= argv.length) throw new Refuse(`${arg}: нужно значение`);
            options[key] = argv[++index];
        } else if (arg.startsWith('--a=')) options.a.push(arg.slice(4));
        else if (arg.startsWith('--b=')) options.b.push(arg.slice(4));
        else if (inlineKey) {
            options[inlineKey] = arg.slice(eq + 1);
        } else throw new Refuse(`неизвестный параметр ${arg}`);
    }
    return options;
}

export function main(argv: string[]): number {
    const args = parseArgs(argv);
    if (args.help) {
        process.stdout.write('ab.mts --a ЗАПУСК… --b ЗАПУСК… [--name-a ИМЯ] [--name-b ИМЯ] [--md ФАЙЛ] [--force]\n');
        return 0;
    }
    if (args.a.length === 0 || args.b.length === 0) throw new Refuse('нужны --a и --b с хотя бы одним запуском');
    const sides = { A: args.a.map(loadLaunch), B: args.b.map(loadLaunch) };
    const names = { A: args.nameA, B: args.nameB };
    const launches = [...sides.A, ...sides.B];
    const lines = [`# A/B: ${names.A} против ${names.B}`, ''];
    for (const side of SIDES) {
        for (const launch of sides[side]) {
            const meta = launch.meta;
            lines.push(`- ${names[side]}: \`${path.basename(path.resolve(launch.path))}\` — плагин \`${meta.plugin_source}\` (дерево ${(meta.plugin_sha || '').slice(0, 12)}, файл роли ${(roleFileSha(meta) || 'н/д').slice(0, 12)}, кейсы ${(meta.evals_sha || '').slice(0, 12)}, усилие ${meta.effort}, ${meta.claude_version})`);
        }
    }

    const warnings = [];
    for (const side of SIDES) {
        if (new Set(sides[side].map(launch => roleFileSha(launch.meta))).size > 1) warnings.push(`у стороны ${names[side]} текст роли различается между запусками`);
    }
    if (new Set(launches.map(launch => launch.meta.evals_sha)).size > 1) {
        const message = 'кейсы различаются (evals_sha): сравнивать нельзя';
        if (!args.force) {
            process.stderr.write(`ОТКАЗ: ${message}; --force — сравнить всё равно\n`);
            return 2;
        }
        warnings.push(`${message} — сравнено по --force`);
    }
    const allEfforts = [...new Set(launches.map(launch => pyStr(launch.meta.effort)))].sort();
    if (allEfforts.length > 1) {
        const message = `усилие различается: ${allEfforts.join(', ')} — решение по такой сводке не принимается`;
        if (!args.force) {
            process.stderr.write(`ОТКАЗ: ${message}; --force — сравнить всё равно\n`);
            return 2;
        }
        warnings.push(`${message} — сравнено по --force`);
    }
    for (const [key, title] of COMPARABLE) {
        const values = [...new Set(launches.map(launch => comparableValue(launch.meta, key)))].sort();
        if (values.length > 1) warnings.push(`${title} различается: ${values.join(', ')}`);
    }
    const rows = { A: sides.A.flatMap(launch => launch.rows), B: sides.B.flatMap(launch => launch.rows) };
    const modelsA = modelsOf(rows.A);
    const modelsB = modelsOf(rows.B);
    if (JSON.stringify(modelsA) !== JSON.stringify(modelsB)) warnings.push(`модель роли различается: ${names.A} — ${JSON.stringify(modelsA)}, ${names.B} — ${JSON.stringify(modelsB)}`);
    if (rows.A.length === 0 || rows.B.length === 0) {
        process.stderr.write('ОТКАЗ: у одной из сторон нет прогонов\n');
        return 2;
    }

    const valid: Record<Side, MetricsRow[]> = { A: [], B: [] };
    lines.push('', '## Годность прогонов', '');
    for (const side of SIDES) {
        const bad = rows[side].map(row => [row, invalidReason(row)] as const).filter(([, reason]) => reason);
        valid[side] = rows[side].filter(row => !invalidReason(row));
        const details = bad.map(([row, reason]) => `; негоден ${row.case} ${row.arm}-${row.run} — ${reason}`).join('');
        lines.push(`- ${names[side]}: прогонов ${rows[side].length}, годных ${valid[side].length}${details}`);
    }

    const cases: string[] = [];
    for (const side of SIDES) {
        for (const row of rows[side]) if (!cases.includes(row.case)) cases.push(row.case);
    }
    const losses: string[] = [];
    const gains: string[] = [];
    const doubtful: string[] = [];
    const missing: string[] = [];
    lines.push('', '## Качество: доля прошедших прогонов по грейдерам', '', `| кейс | грейдер | ${names.A} | ${names.B} | итог |`, '|---|---|---|---|---|');
    for (const caseName of cases) {
        if (!SIDES.some(side => valid[side].some(row => row.case === caseName))) {
            missing.push(caseName);
            lines.push(`| ${caseName} | все | 0 годных | 0 годных | нет данных |`);
            continue;
        }
        const graders: string[] = [];
        for (const side of SIDES) {
            for (const row of valid[side]) {
                if (row.case !== caseName) continue;
                for (const grader of Object.keys(row.graders)) if (grader !== 'dispatch' && !graders.includes(grader)) graders.push(grader);
            }
        }
        for (const grader of graders.sort()) {
            const counts: Record<Side, [number, number]> = { A: [0, 0], B: [0, 0] };
            for (const side of SIDES) {
                const runs = valid[side].filter(row => row.case === caseName);
                counts[side] = [runs.filter(row => row.graders[grader]?.passed).length, runs.length];
            }
            const ratioA = counts.A[1] ? counts.A[0] / counts.A[1] : null;
            const ratioB = counts.B[1] ? counts.B[0] / counts.B[1] : null;
            const item = `${caseName}/${grader} ${counts.A[0]}/${counts.A[1]} → ${counts.B[0]}/${counts.B[1]}`;
            let verdict;
            if (ratioA === null || ratioB === null) {
                verdict = 'нет годных прогонов';
                losses.push(`${caseName}/${grader}: нет годных прогонов у одной из сторон`);
            } else if (ratioB < ratioA) {
                const oneRun = ratioA * counts.B[1] - counts.B[0] <= 1 + 1e-9;
                verdict = oneRun ? 'ПОТЕРЯ? — прочитать отчёты' : 'ПОТЕРЯ';
                (oneRun ? doubtful : losses).push(item);
            } else if (ratioB > ratioA) {
                const oneRun = counts.B[0] - ratioA * counts.B[1] <= 1 + 1e-9;
                verdict = oneRun ? 'лучше? — прочитать отчёты' : 'лучше';
                (oneRun ? doubtful : gains).push(item);
            } else verdict = 'то же';
            lines.push(`| ${caseName} | ${grader} | ${counts.A[0]}/${counts.A[1]} | ${counts.B[0]}/${counts.B[1]} | ${verdict} |`);
        }
    }

    lines.push('', `## Цена: медиана по годным прогонам (мин–макс), Δ — ${names.B} против ${names.A}`, '');
    const decisive: Record<string, Direction[]> = Object.fromEntries(DECISIVE.map(key => [key, []]));
    for (const caseName of [...cases, 'все кейсы']) {
        lines.push(`### ${caseName}`, '', `| метрика | ${names.A} | ${names.B} | Δ |`, '|---|---|---|---|');
        for (const [title, get] of COST) {
            const spreads: Record<Side, Spread | null> = { A: null, B: null };
            for (const side of SIDES) {
                if (caseName === 'все кейсы') {
                    const perCase = cases.map(name => spread(valid[side].filter(row => row.case === name).map(get))).filter(item => item !== null);
                    spreads[side] = perCase.length > 0 && perCase.length === cases.length ? [
                        perCase.reduce((sum, item) => sum + item[0], 0),
                        perCase.reduce((sum, item) => sum + item[1], 0),
                        perCase.reduce((sum, item) => sum + item[2], 0),
                        Math.min(...perCase.map(item => item[3])),
                    ] : null;
                } else spreads[side] = spread(valid[side].filter(row => row.case === caseName).map(get));
            }
            const [delta, direction] = compareCost(spreads.A, spreads.B);
            if (caseName === 'все кейсы' && title in decisive) decisive[title].push(direction);
            lines.push(`| ${title} | ${fmtSpread(spreads.A)} | ${fmtSpread(spreads.B)} | ${delta} |`);
        }
        lines.push('');
    }

    lines.push('## Итог', '');
    if (warnings.length > 0) lines.push(`- Предупреждения: ${warnings.join('; ')}`);
    if (losses.length > 0) lines.push(`- Качество: ПОТЕРЯ — ${losses.join('; ')}`);
    if (gains.length > 0) lines.push(`- Качество: лучше — ${gains.join('; ')}`);
    if (doubtful.length > 0) lines.push(`- Качество под вопросом, разница в один прогон — прочитать отчёты: ${doubtful.join('; ')}`);
    if (missing.length > 0) lines.push(`- Качество: нет данных — ни одного годного прогона ни у одной стороны: ${missing.join(', ')}`);
    if (losses.length === 0 && gains.length === 0 && doubtful.length === 0 && missing.length === 0) lines.push('- Качество: различий нет (все грейдеры всех кейсов — та же доля прошедших прогонов)');
    const cheaper = DECISIVE.filter(title => decisive[title].length > 0 && decisive[title][0] === 'down');
    const dearer = DECISIVE.filter(title => decisive[title].length > 0 && decisive[title][0] === 'up');
    const few = DECISIVE.filter(title => decisive[title].length > 0 && decisive[title][0] === 'few');
    lines.push(`- Цена (все кейсы, сумма медиан): меньше вне разброса — ${cheaper.join(', ') || 'нет'}; больше вне разброса — ${dearer.join(', ') || 'нет'}${few.length > 0 ? `; не сравнивается, меньше ${MIN_RUNS} годных прогонов кейса у стороны — ${few.join(', ')}` : ''}`);
    let rule;
    if (missing.length > 0) rule = `решения нет: по кейсам ${missing.join(', ')} нет годных прогонов — сравнение неполное`;
    else if (losses.length > 0) rule = 'отбросить: потеря качества';
    else if (cheaper.length > 0 || gains.length > 0) rule = `принять: качество не хуже, ${[...(gains.length > 0 ? ['качество выше'] : []), ...(cheaper.length > 0 ? [`меньше: ${cheaper.join(', ')}`] : [])].join(', ')}`;
    else if (few.length > 0) rule = `решения нет: мало годных прогонов для сравнения цены (меньше ${MIN_RUNS} на кейс у стороны)`;
    else rule = 'выигрыша нет: качество то же, цена в пределах разброса';
    if (doubtful.length > 0 && losses.length === 0 && missing.length === 0) rule = `под вопросом: разница в один прогон — прочитать отчёты; если отчёты полны — ${rule}`;
    if (allEfforts.length > 1) rule = `УСИЛИЕ РАЗНОЕ (${allEfforts.join(', ')}), сравнено по --force — для решения сводка не годится; по цифрам: ${rule}`;
    const efforts = SIDES.map(side => `${names[side]} — ${[...new Set(sides[side].map(launch => pyStr(launch.meta.effort)))].sort().join('/')}`).join(', ');
    lines.push(`- По правилу метода (усилие: ${efforts}): ${rule}. Решение — за сессией роли и владельцем, на усилии, на котором роль работает в жизни; малая выборка — повод добавить прогоны.`);

    const text = `${lines.join('\n')}\n`;
    if (args.md) fs.writeFileSync(args.md, text);
    process.stdout.write(text);
    return 0;
}

const invoked = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (error) {
        if (!(error instanceof Refuse)) throw error;
        process.stderr.write(`ОТКАЗ: ${error.message}\n`);
        process.exitCode = 2;
    }
}

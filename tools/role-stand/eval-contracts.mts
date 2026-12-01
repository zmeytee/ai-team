import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseFrontmatter, splitAgent } from './wrap-agent.mts';

export const ROLE_SCENARIOS = {
    manager: 'manager-stale-index',
    analyst: 'analyst-history',
    explorer: 'explorer-alternate-root',
    architect: 'architect-boundaries',
    coder: 'coder-red-green',
    investigator: 'investigator-self-healing',
    validator: 'validator-positive-control',
    reviewer: 'reviewer-coverage',
    checker: 'checker-no-retry',
    tester: 'tester-recovery',
    decider: 'decider-authority',
};
// Активировать только после живой приёмки в порядке ROADMAP.md.
export const ACTIVE_ROLES = new Set(['manager']);
export const ACTIVE_SCENARIOS = new Set([ROLE_SCENARIOS.manager]);
export const PLANNED_SCENARIOS = [...Object.values(ROLE_SCENARIOS), 'host-smoke', 'state-resume'];
export const EXISTING_SCENARIOS = [
    ...Object.keys(ROLE_SCENARIOS).filter((role) => role !== 'manager').map((role) => `smoke-${role}`),
    'validator-proven', 'validator-refuted', 'validator-unverifiable',
];

// Ограниченный форматом стенда контроль; это не универсальный YAML-парсер.
function expectedText(value: string, extra: string[], label: string): string {
    if (/^[>|][+-]?$/.test(value)) {
        assert.ok(extra.some((line) => /^ +\S/.test(line)), `${label}: пустой блок expected_outcome`);
        return extra.join('\n').trim();
    }
    if (value.startsWith('"')) {
        let decoded: unknown;
        try { decoded = JSON.parse(value); } catch { assert.fail(`${label}: некорректная строка expected_outcome`); }
        assert.ok(typeof decoded === 'string' && decoded.trim(), `${label}: пустой expected_outcome`);
        return decoded;
    }
    if (value.startsWith("'")) {
        assert.match(value, /^'(?:[^']|'')+'$/, `${label}: некорректная строка expected_outcome`);
        return value.slice(1, -1).replaceAll("''", "'");
    }
    assert.ok(value && !/[:][ \t]|[:\-?]$|^[\[{]/.test(value), `${label}: expected_outcome должен быть текстом; строку с ': ' заключи в кавычки`);
    return value;
}

function readRequired(directory: string, file: string): string {
    try { return readFileSync(join(directory, file), 'utf8'); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') assert.fail(`${basename(directory)}: отсутствует ${file}`);
        throw error;
    }
}

export function validateEvalCase(directory: string, { legacy = false } = {}) {
    const label = basename(directory);
    const prompt = readRequired(directory, 'prompt.md');
    const [header, body] = splitAgent(prompt, `${label}/prompt.md`);
    assert.ok(body.trim(), `${label}: нет текста задания после frontmatter`);
    const fields = parseFrontmatter(header, `${label}/prompt.md`);
    const keys = fields.map(([key]) => key);
    assert.equal(new Set(keys).size, keys.length, `${label}: дубли ключей frontmatter`);
    const expected = fields.find(([key]) => key === 'expected_outcome');
    assert.ok(expected?.[1], `${label}: отсутствует expected_outcome`);
    const outcome = expectedText(expected[1].trim(), expected[2], label);
    for (const [key, entry] of fields) {
        if (['allowed_tools', 'tags'].includes(key) && entry.trim().startsWith('[')) {
            assert.ok(entry.trim().endsWith(']'), `${label}: незакрытый список ${key}`);
        }
    }
    if (!legacy) {
        assert.ok(!body.includes(outcome) && !/^\s*expected_outcome\s*:/mi.test(body), `${label}: ожидаемый исход попал в задание`);
        assert.doesNotMatch(body, /\/(?:Users|home)\/|[A-Za-z]:\\Users\\|\b(?:origin\/|refs\/heads\/)/, `${label}: машинный путь или подсказка ветки в задании`);
    }

    const manifest = readRequired(directory, 'case.yaml');
    assert.match(manifest, /^schema_version:\s*\S+/m, `${label}: нет schema_version в case.yaml`);
    assert.equal(/^name:\s*['"]?([\w-]+)['"]?\s*$/m.exec(manifest)?.[1], label, `${label}: name в case.yaml не совпадает с каталогом`);
    assert.match(manifest, /^ +scaffold_script:\s*scaffold\.sh\s*$/m, `${label}: scaffold_script должен указывать на scaffold.sh`);
    assert.ok(readRequired(directory, 'scaffold.sh').trim(), `${label}: пустой scaffold.sh`);
    let graders;
    try { graders = readdirSync(join(directory, 'graders'), { withFileTypes: true }); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') assert.fail(`${label}: отсутствует graders/`);
        throw error;
    }
    assert.ok(graders.some((entry) => entry.isFile() && entry.name.endsWith('.md') && readRequired(directory, `graders/${entry.name}`).trim()), `${label}: нет непустого грейдера`);
    return { body, outcome };
}

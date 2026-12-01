import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareCost, invalidReason, spread } from '../../tools/role-stand/ab.mts';
import type { LaunchMetadata } from '../../tools/role-stand/eval-output.mts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(repo, 'tools/role-stand/ab.mts');

function write(file: string, value: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
}

function row(caseName: string, passed: boolean, cost: number) {
    return {
        case: caseName,
        arm: 'team',
        run: 1,
        graders: { quality: { passed }, dispatch: { passed: true } },
        judge_saw_report: true,
        session_seconds: cost,
        eval_seconds: cost + 10,
        role: {
            agents: 1,
            seconds: cost,
            tool_calls: 2,
            answer_chars: cost,
            tokens: { input: cost, cache_write: 0, cache_read: 0, output: cost, total: cost * 2 },
            models: { 'test-model': 1 },
        },
        run_tokens: { total: cost * 3 },
    };
}

function launch(root: string, name: string, rows: ReturnType<typeof row>[], extra: LaunchMetadata = {}): string {
    const dir = path.join(root, name);
    write(path.join(dir, 'meta.json'), {
        plugin_source: name,
        plugin_sha: '0123456789abcdef',
        agents_sha: { 'claude/reviewer.md': 'abcdef0123456789' },
        evals_sha: 'same-cases',
        role: 'team:reviewer',
        effort: 'max',
        claude_version: 'test',
        concurrency: 1,
        allow_tools: ['Bash'],
        runs: 1,
        bg_wait_ms: '0',
        ...extra,
    });
    write(path.join(dir, 'metrics.json'), rows);
    return dir;
}

test('годность, медиана и сравнение разбросов сохраняют правила', () => {
    assert.equal(invalidReason(row('case', true, 10)), null);
    const noRole = row('case', true, 10);
    noRole.role.agents = 0;
    assert.equal(invalidReason(noRole), 'нет транскрипта роли');
    const api = { ...row('case', true, 10), error: 'API Error 529' };
    assert.equal(invalidReason(api), 'ошибка API');
    const dispatch = row('case', true, 10);
    dispatch.graders.dispatch.passed = false;
    assert.equal(invalidReason(dispatch), 'роль не вызвана поручением кейса');
    assert.deepEqual(spread([1, 2, 3, null]), [2, 1, 3, 3]);
    assert.deepEqual(compareCost([10, 12, 14, 2], [9, 7, 11, 2]), ['-10% ↓', 'down']);
    assert.deepEqual(compareCost([10, 12, 14, 1], [9, 7, 11, 2]), ['-10% (мало прогонов)', 'few']);
});

test('ab строит совместимую Markdown-сводку и находит роль в agents/<host>', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-ab-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const a1 = launch(root, 'a1', [row('case-a', true, 12), row('case-a', true, 10)]);
    const a2 = launch(root, 'a2', []);
    const b1 = launch(root, 'b1', [row('case-a', true, 9), row('case-a', true, 8)]);
    const md = path.join(root, 'report.md');
    const result = spawnSync(process.execPath, [script, '--a', a1, a2, '--b', b1, '--md', md], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /# A\/B: A против B/);
    assert.match(result.stdout, /файл роли abcdef012345/);
    assert.match(result.stdout, /Качество: различий нет/);
    assert.match(result.stdout, /меньше: время роли, с, токены роли: всего, ответ роли, знаков/);
    assert.equal(fs.readFileSync(md, 'utf8'), result.stdout);
});

test('ab отклоняет разные кейсы и усилие без --force', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-ab-refuse-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const a = launch(root, 'a', [row('case-a', true, 10)]);
    const differentCases = launch(root, 'b', [row('case-a', true, 9)], { evals_sha: 'other' });
    let result = spawnSync(process.execPath, [script, '--a', a, '--b', differentCases], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /кейсы различаются/);
    const differentEffort = launch(root, 'c', [row('case-a', true, 9)], { effort: 'low' });
    result = spawnSync(process.execPath, [script, '--a', a, '--b', differentEffort], { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /усилие различается/);
    result = spawnSync(process.execPath, [script, '--a', a, '--b', differentEffort, '--force'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /УСИЛИЕ РАЗНОЕ/);
});

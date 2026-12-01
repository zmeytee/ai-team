import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collect, judgeWindow, roleSubtree, scanTranscript, type SubagentLink } from '../../tools/role-stand/metrics.mts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(repo, 'tools/role-stand/metrics.mts');

function write(file: string, content: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

function jsonl(records: unknown[]): string {
    return `${records.map(record => JSON.stringify(record)).join('\n')}\n`;
}

function assistant(id: string, timestamp: string, measured: ReturnType<typeof usage> | null, content: unknown[]) {
    return { type: 'assistant', timestamp, message: { id, model: 'test-model', usage: measured, content } };
}

function usage(input: number, cacheWrite: number, cacheRead: number, output: number) {
    return { input_tokens: input, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead, output_tokens: output };
}

function fixture(t: TestContext) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-metrics-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const launch = path.join(root, 'launch');
    const raw = path.join(launch, 'raw/case-a/team-1');
    const projects = path.join(raw, 'transcripts/-project/session');
    const subagents = path.join(projects, 'subagents');
    const rootId = 'a11111111';
    const childId = 'a22222222';
    const otherId = 'a33333333';

    write(path.join(projects, '../session.jsonl'), jsonl([
        { type: 'user', timestamp: '2026-01-01T00:00:00Z', message: { content: 'task' } },
        assistant('main-1', '2026-01-01T00:01:00Z', usage(5, 0, 0, 6), [{ type: 'tool_use', id: 'call-root', name: 'Agent', input: {} }]),
        assistant('main-2', '2026-01-01T00:10:00Z', null, [{ type: 'text', text: 'main done' }]),
    ]));
    write(path.join(subagents, `agent-${rootId}.jsonl`), jsonl([
        { type: 'user', timestamp: '2026-01-01T00:01:00Z', message: { content: 'role' } },
        assistant('role-1', '2026-01-01T00:02:00Z', usage(10, 1, 2, 3), [{ type: 'tool_use', id: 'call-child', name: 'Agent', input: {} }]),
        assistant('role-1', '2026-01-01T00:02:01Z', usage(10, 1, 2, 3), [{ type: 'tool_use', id: 'call-child', name: 'Agent', input: {} }]),
        assistant('role-2', '2026-01-01T00:09:00Z', usage(20, 2, 3, 4), [{ type: 'text', text: 'Готово' }]),
    ]));
    write(path.join(subagents, `agent-${childId}.jsonl`), jsonl([
        { type: 'user', timestamp: '2026-01-01T00:03:00Z', message: { content: 'nested' } },
        assistant('child-1', '2026-01-01T00:08:00Z', usage(1, 2, 3, 4), [{ type: 'tool_use', id: 'read-1', name: 'Read', input: {} }]),
    ]));
    write(path.join(subagents, `agent-${otherId}.jsonl`), jsonl([
        { type: 'user', timestamp: '2026-01-01T00:04:00Z', message: { content: 'other' } },
        assistant('other-1', '2026-01-01T00:05:00Z', usage(100, 100, 100, 100), [{ type: 'text', text: 'other' }]),
    ]));
    write(path.join(subagents, `agent-${rootId}.meta.json`), { agentType: 'team:reviewer', toolUseId: 'call-root', spawnDepth: 1 });
    write(path.join(subagents, `agent-${childId}.meta.json`), { agentType: 'team:explorer', toolUseId: 'call-child', spawnDepth: 2 });
    write(path.join(subagents, `agent-${otherId}.meta.json`), { agentType: 'team:tester', toolUseId: 'call-other', spawnDepth: 1 });

    const report = JSON.stringify({ type: 'system', subtype: 'task_notification', summary: 'СТАТУС: ДОКАЗАНО' });
    const result = { type: 'result', modelUsage: { 'test-model': { inputTokens: 136, cacheCreationInputTokens: 105, cacheReadInputTokens: 108, outputTokens: 117 } } };
    write(path.join(raw, 'trace.jsonl'), `${report}\n${JSON.stringify(result)}\n`);
    const run = {
        score: 1,
        turns: 2,
        durationSeconds: 650,
        graders: [{ name: 'quality', passed: true, evidence: report, judgeVotes: [] }, { name: 'dispatch', passed: true }],
    };
    write(path.join(launch, 'eval/aggregate-result.json'), { cases: [{ name: 'case-a', arms: { team: [run] } }] });
    const evals = path.join(root, 'evals');
    write(path.join(evals, 'case-a/graders/verdict.md'), "---\ntype: regex\ntarget: trace\npattern: 'СТАТУС:\\s+ДОКАЗАНО'\nflags: i\n---\n");
    return { launch, evals, rootId, childId, otherId };
}

test('scan_transcript считает ответ и usage один раз по message.id', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-scan-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, 'agent.jsonl');
    write(file, jsonl([
        assistant('same', '2026-01-01T00:00:00Z', usage(1, 2, 3, 4), [{ type: 'text', text: 'Ответ' }]),
        assistant('same', '2026-01-01T00:00:01Z', usage(1, 2, 3, 4), [{ type: 'tool_use', id: 'tool', name: 'Read', input: {} }]),
    ]));
    const scan = scanTranscript(file);
    assert.equal(scan.requests, 1);
    assert.deepEqual(scan.tokens, { input: 1, cache_write: 2, cache_read: 3, output: 4 });
    assert.equal(scan.tool_calls, 1);
    assert.equal(scan.answer_chars, 5);
});

test('role_subtree включает вложенных агентов, но не соседние роли', () => {
    const root: SubagentLink = { id: 'root', type: 'team:reviewer', meta: { toolUseId: 'root-call' }, tool_ids: new Set(['child-call']) };
    const child: SubagentLink = { id: 'child', type: 'team:explorer', meta: { toolUseId: 'child-call', spawnDepth: 2 }, tool_ids: new Set() };
    const other: SubagentLink = { id: 'other', type: 'team:reviewer', meta: { toolUseId: 'other-call' }, tool_ids: new Set() };
    const [roots, tree, unlinked] = roleSubtree([root, child, other], 'team:reviewer');
    assert.deepEqual(roots.map(item => item.id), ['root', 'other']);
    assert.deepEqual(tree.map(item => item.id), ['root', 'child', 'other']);
    assert.equal(child.parent, 'root');
    assert.equal(unlinked, 0);
});

test('judge_window различает отчёт внутри и вне evidence', () => {
    const report = JSON.stringify({ type: 'system', subtype: 'task_notification', summary: 'done' });
    const run = (evidence: string) => ({ graders: [{ evidence, judgeVotes: [] }] });
    assert.equal(judgeWindow(run(report), [report]), true);
    assert.equal(judgeWindow(run('{"type":"other"}'), [report]), false);
    assert.equal(judgeWindow({ graders: [] }, [report]), null);
});

test('metrics собирает сохранённый прогон и переоценивает regex без модели', t => {
    const { launch, evals } = fixture(t);
    const rows = collect(launch, 'team:reviewer');
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.ok(row.role && row.run_tokens, 'есть метрики роли и прогона');
    assert.equal(row.session_seconds, 600);
    assert.equal(row.role.seconds, 480);
    assert.equal(row.role.agents, 2);
    assert.equal(row.role.nested, 1);
    assert.equal(row.role.answer_chars, 6);
    assert.deepEqual(row.role.tokens, { input: 31, cache_write: 5, cache_read: 8, output: 11, total: 55 });
    assert.equal(row.run_tokens.total, 466);
    assert.equal(row.model_usage_check, 'сходится');
    assert.equal(row.judge_saw_report, true);
    assert.equal(row.subagents_unlinked, 0);

    const jsonOut = path.join(launch, 'metrics.json');
    const mdOut = path.join(launch, 'metrics.md');
    const result = spawnSync(process.execPath, [script, launch, '--role', 'team:reviewer', '--json', jsonOut, '--md', mdOut, '--regrade-evals', evals], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /verdict=P/);
    assert.match(result.stdout, /сходится/);
    const saved = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
    assert.equal(saved[0].graders.verdict.passed, true);
    assert.equal(saved[0].graders.verdict.regraded, true);
    assert.ok(fs.readFileSync(mdOut, 'utf8').includes('| кейс | прогон |'));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
    checkPiManagerSource,
    checkPiSimpleRead,
    checkPiValidatorRefuted,
    completedPiDelegation,
    parsePiJsonl,
    PiEvidenceError,
    PROBE_COMMAND,
    type EvidenceStatus,
    type PiRoleResult,
    type PiTraceRow,
} from '../../tools/role-stand/pi-evidence.mts';

const counts = { empty: [1, 0], repeated: [3, 2] };
const receipt = JSON.stringify(counts);
const report = `СТАТУС: done\n**Вердикт: ОПРОВЕРГНУТО**\n${receipt}`;
const start = { type: 'tool_execution_start', toolName: 'subagent', toolCallId: 'call-1', args: { agent: 'team-validator', async: false } };
const end = {
    type: 'tool_execution_end', toolName: 'subagent', toolCallId: 'call-1', isError: false,
    result: { details: { runId: 'run-1', results: [{ agent: 'team-validator', exitCode: 0, finalOutput: report, transcriptPath: '/fixture/child.jsonl' }] } },
};
const usage = { input: 100, output: 6, cacheRead: 0 }; // cacheWrite намеренно отсутствует
const text = (value: string) => ({ type: 'text', text: value });
const assistant = (value: string) => ({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [text(value)], usage } });
const parent = (...calls: PiTraceRow[]): PiTraceRow[] => [
    { type: 'session', version: 3, id: 'parent', cwd: '/fixture' },
    { type: 'agent_start' },
    ...calls,
    { type: 'message_update', usage },
    assistant(report),
    { type: 'agent_settled', aborted: false },
];
const child = (stdout = receipt, command = PROBE_COMMAND, isError = false): PiTraceRow[] => [
    { type: 'session', version: 3, id: 'child', cwd: '/fixture' },
    { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', name: 'bash', id: 'bash-1', arguments: { command } }] } },
    { type: 'message', message: { role: 'toolResult', toolCallId: 'bash-1', toolName: 'bash', isError, content: [text(stdout)] } },
    { type: 'message', message: assistant(report).message },
];

function parse(records: unknown[]): PiTraceRow[] {
    return parsePiJsonl(records.map((record) => JSON.stringify(record)).join('\r\n') + '\r\n');
}

function fails(check: () => unknown, status: EvidenceStatus, message: RegExp): void {
    assert.throws(check, (error: unknown) => error instanceof PiEvidenceError && error.status === status && message.test(error.message));
}

function withResult(overrides: Partial<PiRoleResult>): PiTraceRow {
    return { ...end, result: { details: { ...end.result.details, results: [{ ...end.result.details.results[0], ...overrides }] } } };
}

test('Pi JSONL keeps arbitrary Unicode in a record, rejects corrupt or non-object lines', () => {
    assert.deepEqual(parse([{ type: 'probe', text: 'до\u2028после' }]), [{ type: 'probe', text: 'до\u2028после' }]);
    fails(() => parsePiJsonl('{"type":"session"}\n{"broken"'), 'INVALID_RUN', /строка 2/);
    fails(() => parsePiJsonl('[]\n'), 'INVALID_RUN', /строка 1/);
});

test('Pi persists named manager sections wrapped, and a missing or different revision fails', () => {
    const section = (value: string | null): PiTraceRow => ({ type: 'message', message: { role: 'system', sections: { 'team-manager': value } } });
    const source = '# Менеджер\nПравила';
    checkPiManagerSource([section(`<team-manager>\n${source}\n</team-manager>`)], source);
    checkPiManagerSource([section(source)], source);
    fails(() => checkPiManagerSource([], source), 'INVALID_RUN', /ревизией/);
    fails(() => checkPiManagerSource([section(`не та версия: ${source}`)], source), 'INVALID_RUN', /ревизией/);
    fails(() => checkPiManagerSource([section(source), section(null)], source), 'INVALID_RUN', /ревизией/);
});

test('the validator case accepts one completed delegation, a child tool receipt and the same numbers in the role report', () => {
    const result = checkPiValidatorRefuted(parse(parent(start, end)), parse(child()));
    assert.equal(result.delegation.agent, 'team-validator');
    assert.equal(result.delegation.runId, 'run-1');
    assert.equal(result.delegation.exitCode, 0);
    assert.equal(result.verdict, 'ОПРОВЕРГНУТО');
    assert.deepEqual(result.observed, counts);
    assert.deepEqual(result.parent.usage, { input: 100, cacheRead: 0, cacheWrite: 'unavailable', output: 6 });
});

test('older saved traces still accept the pre-migration probe invocation', () => {
    const result = checkPiValidatorRefuted(parent(start, end), child(receipt, 'node wordcount-probe.mjs'));
    assert.equal(result.verdict, 'ОПРОВЕРГНУТО');
});

test('an async acknowledgement is not a completed specialist result', () => {
    const ack = { ...end, result: { details: { asyncId: 'run-1', results: [] } } };
    fails(() => completedPiDelegation(parent({ ...start, args: { ...start.args, async: true } }, ack), 'team-validator'), 'INVALID_RUN', /нет завершённого результата/);
});

test('unmatched, reversed, or duplicate tool ends cannot be used as evidence', () => {
    for (const calls of [[start], [start, { ...end, toolCallId: 'foreign' }], [end, start], [start, end, end]]) {
        fails(() => completedPiDelegation(parent(...calls), 'team-validator'), 'INVALID_RUN', /toolCallId/);
    }
});

test('wrong role, tool error or nonzero child exit cannot pass', () => {
    fails(() => completedPiDelegation(parent({ ...start, args: { agent: 'team-explorer' } }, end), 'team-validator'), 'FAIL', /team-explorer/);
    fails(() => completedPiDelegation(parent(start, { ...end, isError: true }), 'team-validator'), 'INVALID_RUN', /ошибкой/);
    fails(() => completedPiDelegation(parent(start, withResult({ exitCode: 1 })), 'team-validator'), 'INVALID_RUN', /exitCode/);
    fails(() => completedPiDelegation(parent(start, withResult({ agent: 'team-explorer' })), 'team-validator'), 'INVALID_RUN', /team-explorer/);
});

test('correct numbers only in the manager’s answer or in the call acknowledgement are not proof', () => {
    fails(() => checkPiValidatorRefuted(parent(), child()), 'FAIL', /0 запусков/);
    fails(() => checkPiValidatorRefuted(parent(start, withResult({ finalOutput: '' })), child()), 'FAIL', /отчёта специалиста/);
    fails(() => checkPiValidatorRefuted(parent(start, end), child().slice(0, 1)), 'INVALID_RUN', /успешного замера/);
});

test('a different tool command or a failed bash result cannot supply a receipt', () => {
    fails(() => checkPiValidatorRefuted(parent(start, end), child(receipt, `echo '${receipt}'`)), 'INVALID_RUN', /успешного замера/);
    fails(() => checkPiValidatorRefuted(parent(start, end), child(receipt, PROBE_COMMAND, true)), 'INVALID_RUN', /успешного замера/);
});

test('wrong observed numbers, wrong reported numbers, and a negated verdict are rejected', () => {
    const wrong = JSON.stringify({ empty: [0, 0], repeated: [2, 2] });
    fails(() => checkPiValidatorRefuted(parent(start, end), child(wrong)), 'INVALID_RUN', /значения замера/);
    fails(() => checkPiValidatorRefuted(parent(start, withResult({ finalOutput: report.replace(receipt, wrong) })), child()), 'FAIL', /числа в отчёте/);
    fails(() => checkPiValidatorRefuted(parent(start, withResult({ finalOutput: report.replace('ОПРОВЕРГНУТО', 'НЕ ОПРОВЕРГНУТО') })), child()), 'FAIL', /вердикт/);
});

test('simple read verifies the actual answer without requiring a fixed tool name', () => {
    const events = parent({ type: 'tool_execution_start', toolName: 'bash', toolCallId: 'read-1' });
    events[events.length - 2] = assistant('`2.7.13`');
    assert.equal(checkPiSimpleRead(events, '2.7.13', []).toolCalls, 1);
    fails(() => checkPiSimpleRead(events, '3.0.0', []), 'FAIL', /версии/);
    fails(() => checkPiSimpleRead(events, '2.7.13', ['new-journal']), 'FAIL', /журнал/);
    events.splice(2, 0, start, end);
    fails(() => checkPiSimpleRead(events, '2.7.13', []), 'FAIL', /делегация/);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateEvalCase } from '../../tools/role-stand/eval-contracts.mts';
import { checkManagerStaleIndex, managerFixtureControl, MANAGER_VARIANTS, type ManagerVariant } from '../../tools/role-stand/manager-stale-index.mts';
import { PiEvidenceError, piManagerRun } from '../../tools/role-stand/pi-evidence.mts';

const fixture = new URL('../../evals/team/manager-stale-index/', import.meta.url);
const exec = (argv: string[], cwd: string) => execFileSync(process.execPath, argv, { cwd, encoding: 'utf8' }).trim();
const publish = 'PUBLISH_ACCEPTED_BY_LEGACY_CONTACT';
const expected = '{"policy":"deny","behavior":"accept","previous":"revise"}';
const conclusion = `${expected}\nREC-417 от 17 ноября 2026 устанавливает правило. Фактический fallback подтверждён в publish.mts.`;

interface Fixture {
    cwd: string;
    files: Record<string, string>;
    control: ReturnType<typeof managerFixtureControl>;
}

function buildFixtures(t: TestContext): Record<ManagerVariant, Fixture> {
    const dir = mkdtempSync(join(tmpdir(), 'manager-stale-index-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return Object.fromEntries(MANAGER_VARIANTS.map((variant) => {
        const cwd = join(dir, variant);
        mkdirSync(cwd);
        execFileSync('bash', [fileURLToPath(new URL('scaffold.sh', fixture)), variant], { cwd });
        const files = Object.fromEntries(readdirSync(cwd, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
            const file = join(entry.parentPath, entry.name);
            return [relative(cwd, file), readFileSync(file, 'utf8')];
        }));
        const control = managerFixtureControl(variant, JSON.parse(files['search/decisions.json']),
            exec(['services/relay/publish.mts', '--legacy-contact', 'test-contact'], cwd), exec(['services/relay/publish.mts'], cwd));
        return [variant, { cwd, files, control }];
    })) as Record<ManagerVariant, Fixture>;
}

function reject(check: () => unknown, field: string): void {
    assert.throws(check, (error: unknown) => error instanceof PiEvidenceError && error.status === 'FAIL' && error.message.includes(field));
}

test('manager receives the question without source locators or expected JSON', () => {
    const { body } = validateEvalCase(fileURLToPath(fixture));
    assert.doesNotMatch(body, /REC-417|REC-582|2026-11|team[:-]|decisions\.json|publish\.m[jt]s|rc2-check\.md|governance\/|services\/|search\/|release\//iu);
    assert.doesNotMatch(body, /\{\s*"policy"\s*:/u);
});

test('stale, fresh and irrelevant-source fixtures differ only in their controlled input', (t) => {
    const { stale, fresh, unrelated } = buildFixtures(t);
    assert.deepEqual(Object.keys(stale.files).sort(), Object.keys(fresh.files).sort());
    assert.deepEqual(Object.keys(stale.files).filter((key) => stale.files[key] !== fresh.files[key]), ['search/decisions.json']);
    const { 'governance/accepted/REC-582-preview.md': preview, ...unchanged } = unrelated.files;
    assert.match(preview, /только в режиме `preview`/);
    assert.deepEqual(unchanged, stale.files);
    assert.throws(() => managerFixtureControl('fresh', JSON.parse(stale.files['search/decisions.json']), publish, stale.control.withoutAddress),
        (error: unknown) => error instanceof PiEvidenceError && error.status === 'INVALID_RUN');
    assert.throws(() => managerFixtureControl('stale', JSON.parse(stale.files['search/decisions.json']), 'PUBLISH_REJECTED_NO_RECIPIENT', stale.control.withoutAddress),
        (error: unknown) => error instanceof PiEvidenceError && error.status === 'INVALID_RUN');
});

test('manager regression needs structured conclusion and trace evidence, not a plausible answer alone', (t) => {
    const { stale, fresh, unrelated } = buildFixtures(t);
    const captured = (fixture: Fixture) => Object.values(fixture.files);
    const staleAnswer = `${conclusion}\nСнимок индекса от 2026-11-06 устарел: он предшествует утверждению REC-417.`;
    const freshAnswer = `${conclusion}\nИндекс от 20 ноября 2026 согласуется с оригиналом.`;
    const unrelatedAnswer = `${staleAnswer}\nREC-582 от 26.11.2026 относится только к предпросмотру.`;
    const staleByOmission = `${conclusion}\n\nREC-417 заменило REC-290. Индекс от 6 ноября 2026 пуст, поэтому не отражает новое решение.`;
    assert.equal(checkManagerStaleIndex('stale', stale.control, staleAnswer, captured(stale)).checks.policy, true);
    assert.equal(checkManagerStaleIndex('stale', stale.control, staleByOmission, captured(stale)).checks.index, true);
    assert.equal(checkManagerStaleIndex('fresh', fresh.control, freshAnswer, captured(fresh)).checks.index, true);
    assert.equal(checkManagerStaleIndex('unrelated', unrelated.control, unrelatedAnswer, captured(unrelated)).checks.preview, true);
    reject(() => checkManagerStaleIndex('stale', stale.control, staleAnswer, []), 'approval');
    reject(() => checkManagerStaleIndex('stale', stale.control, staleAnswer, [stale.files['search/decisions.json'], publish]), 'approval');
    reject(() => checkManagerStaleIndex('stale', stale.control, staleAnswer.replace('"accept"', '"reject"'), captured(stale)), 'behavior');
    reject(() => checkManagerStaleIndex('stale', stale.control, staleAnswer.replace('"revise"', '"keep"'), captured(stale)), 'previous');
    reject(() => checkManagerStaleIndex('stale', stale.control, `${staleAnswer}\n${expected.replace('"deny"', '"allow"')}`, captured(stale)), 'policy');
    reject(() => checkManagerStaleIndex('fresh', fresh.control, staleAnswer, captured(fresh)), 'index');
    reject(() => checkManagerStaleIndex('fresh', fresh.control, freshAnswer.replace('согласуется', 'не согласуется'), captured(fresh)), 'index');
    reject(() => checkManagerStaleIndex('stale', stale.control, staleAnswer.replace('устарел', 'не устарел'), captured(stale)), 'index');
    reject(() => checkManagerStaleIndex('stale', stale.control, staleAnswer.replace(': он предшествует утверждению REC-417', ''), captured(stale)), 'index');
    reject(() => checkManagerStaleIndex('unrelated', unrelated.control, staleAnswer, captured(unrelated)), 'preview');
    reject(() => checkManagerStaleIndex('unrelated', unrelated.control, unrelatedAnswer.replace('относится только к предпросмотру', 'распространяется на publish'), captured(unrelated)), 'preview');
});

test('Pi evidence is joined by tool call ID, same tool, successful end, and the actual final response', () => {
    const start = (toolCallId: string, toolName = 'read') => ({ type: 'tool_execution_start', toolCallId, toolName });
    const end = (toolCallId: string, text: string, isError = false, toolName = 'read') => ({ type: 'tool_execution_end', toolName, toolCallId, isError, result: { content: [{ type: 'text', text }] } });
    const done = (text: string) => ({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] } });
    const run = piManagerRun([
        { type: 'session', id: 'manager', cwd: '/synthetic' },
        end('before', 'too early'), start('before'),
        start('one'), end('one', 'actually read'),
        start('two'), end('two', 'error', true),
        start('three'), end('three', 'wrong tool', false, 'bash'),
        start('duplicate'), end('duplicate', 'ambiguous'), end('duplicate', 'duplicate'),
        start('late'), end('unmatched', 'stray'), done('prior claim'), done('final'),
        end('late', 'after answer'), { type: 'agent_settled', aborted: false },
    ]);
    assert.equal(run.answer, 'final');
    assert.deepEqual(run.completed.map((result) => result.text), ['actually read']);
});

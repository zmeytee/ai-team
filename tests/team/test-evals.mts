import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ACTIVE_SCENARIOS, EXISTING_SCENARIOS, PLANNED_SCENARIOS, validateEvalCase } from '../../tools/role-stand/eval-contracts.mts';

const { values: { scenario } } = parseArgs({ options: { scenario: { type: 'string' } } });
if (scenario !== undefined) assert.ok([...EXISTING_SCENARIOS, ...PLANNED_SCENARIOS].includes(scenario), `неизвестный сценарий: ${scenario}`);
const root = fileURLToPath(new URL('../../evals/team', import.meta.url));

if (scenario === undefined) {
    test('формат всех 13 существующих кейсов', () => {
        for (const name of EXISTING_SCENARIOS) validateEvalCase(join(root, name), { legacy: true });
        for (const name of ACTIVE_SCENARIOS) assert.ok(PLANNED_SCENARIOS.includes(name), `не объявлен сценарий ${name}`);
    });

    test('контроль: неподготовленный кейс, битый frontmatter и утечка ожидаемого ответа отклоняются', (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'team-case-control-'));
        t.after(() => rmSync(dir, { force: true, recursive: true }));
        const fixture = join(dir, 'synthetic');
        mkdirSync(join(fixture, 'graders'), { recursive: true });
        writeFileSync(join(fixture, 'case.yaml'), 'schema_version: "1.1"\nname: synthetic\ncontext:\n  scaffold_script: scaffold.sh\n');
        writeFileSync(join(fixture, 'scaffold.sh'), '#!/bin/sh\n');
        writeFileSync(join(fixture, 'graders/evidence.md'), 'Грейдер');
        const prompt = join(fixture, 'prompt.md');
        assert.throws(() => validateEvalCase(fixture), /отсутствует prompt\.md/);
        writeFileSync(prompt, '---\nexpected_outcome: ожидание: ответ\n---\nЗадание\n');
        assert.throws(() => validateEvalCase(fixture), /кавычки/);
        writeFileSync(prompt, '---\nexpected_outcome: "ожидание\n---\nЗадание\n');
        assert.throws(() => validateEvalCase(fixture), /некорректная строка/);
        writeFileSync(prompt, '---\nexpected_outcome: "ожидание: ответ"\n---\nЗадание с подсказкой: ожидание: ответ\n');
        assert.throws(() => validateEvalCase(fixture), /попал в задание/);
        writeFileSync(prompt, '---\nexpected_outcome: "ожидание: ответ"\n---\nЗадание\n');
        assert.equal(validateEvalCase(fixture).outcome, 'ожидание: ответ');
        assert.ok(validateEvalCase(join(root, 'validator-refuted'), { legacy: true }).body.includes('team:validator'));
    });
}

for (const name of scenario === undefined ? PLANNED_SCENARIOS : [scenario]) {
    const legacy = EXISTING_SCENARIOS.includes(name);
    const title = `контракт сценария ${name}`;
    if (scenario === undefined && !ACTIVE_SCENARIOS.has(name)) test.todo(title);
    else test(title, () => { validateEvalCase(join(root, name), { legacy }); });
}

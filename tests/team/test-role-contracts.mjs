import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ACTIVE_ROLES, ACTIVE_SCENARIOS, ROLE_SCENARIOS, validateEvalCase } from '../../tools/role-stand/eval-contracts.mjs';

const { values: { role } } = parseArgs({ options: { role: { type: 'string' } } });
if (role !== undefined) assert.ok(Object.hasOwn(ROLE_SCENARIOS, role), `неизвестная роль: ${role}`);
const core = new URL('../../shared/', import.meta.url);
const profileNames = Object.keys(ROLE_SCENARIOS).filter((name) => name !== 'manager');

test('нейтральное ядро: менеджер, отчёт и десять специалистов', () => {
    const files = readdirSync(new URL('roles/', core)).filter((name) => name.endsWith('.md')).sort();
    assert.deepEqual(files, profileNames.map((name) => `${name}.md`).sort());
    for (const name of ['manager.md', 'report.md', ...files.map((name) => `roles/${name}`)]) {
        const file = fileURLToPath(new URL(name, core));
        const text = readFileSync(file, 'utf8');
        assert.ok(text.trim(), `${name}: пустой файл`);
        assert.doesNotMatch(text, /\/(?:Users|home)\/|[A-Za-z]:\\Users\\|\b(?:CLAUDE_\w+|KIMI_CODE_\w+|PI_SUBAGENT_\w+|SendMessage|subagents_enable|pi-subagents)\b/, `${name}: машинный путь или механика конкретного хоста`);
    }
    for (const name of ACTIVE_ROLES) assert.ok(Object.hasOwn(ROLE_SCENARIOS, name), `нет контракта роли: ${name}`);
});

for (const [name, scenario] of Object.entries(ROLE_SCENARIOS)) {
    if (role !== undefined && role !== name) continue;
    const title = `контракт роли ${name}: ${scenario}`;
    if (role === undefined && !ACTIVE_ROLES.has(name)) {
        test.todo(title);
        continue;
    }
    test(title, () => {
        assert.ok(ACTIVE_ROLES.has(name) && ACTIVE_SCENARIOS.has(scenario), `${name}: ещё нет принятого поведенческого контракта ${scenario}`);
        validateEvalCase(fileURLToPath(new URL(`../../evals/team/${scenario}`, import.meta.url)));
    });
}

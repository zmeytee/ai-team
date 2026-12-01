import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(repo, 'tools/role-stand/wrap-agent.mts');

function fixture(t: TestContext): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'team-wrap-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function write(file: string, text: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
}

function run(args: string[]) {
    return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('wrap-agent создаёт plugin team, очищает frontmatter и сохраняет тело', t => {
    const root = fixture(t);
    const parts = path.join(root, 'parts');
    write(path.join(parts, 'skills/role-common/SKILL.md'), 'common\n');
    write(path.join(parts, 'skills/on/SKILL.md'), 'on\n');
    write(path.join(parts, 'bin/team-wait'), '#!/bin/sh\n');
    const agent = path.join(root, 'team-reviewer.md');
    const body = '# Роль\nПроверить ~/.claude/projects и /Users/test/.claude/projects.\n';
    write(agent, `---\nname: team-reviewer\ndescription: "Проверяет"\ntools: Read, mcp__private__read, Bash, Write\nskills: [role-common, team:on, missing]\nmodel: inherit\nhooks: {}\ncolor: blue\n---\n${body}`);
    const out = path.join(root, 'out');
    const result = run(['--out', out, '--parts-from', parts, agent]);
    assert.equal(result.status, 0, result.stderr);
    const wrapped = fs.readFileSync(path.join(out, 'team/agents/reviewer.md'), 'utf8');
    assert.ok(wrapped.includes('name: reviewer\n'));
    assert.ok(wrapped.includes('tools: Read, Bash, Write\n'));
    assert.ok(wrapped.includes('skills: [role-common, team:on]\n'));
    assert.ok(wrapped.includes('color: blue\n'));
    assert.ok(!wrapped.includes('mcp__'));
    assert.ok(!wrapped.includes('model:'));
    assert.ok(!wrapped.includes('hooks:'));
    assert.ok(wrapped.endsWith(body));
    assert.equal(fs.readFileSync(path.join(out, 'team/skills/role-common/SKILL.md'), 'utf8'), 'common\n');
    assert.equal(fs.readFileSync(path.join(out, 'team/skills/on/SKILL.md'), 'utf8'), 'on\n');
    assert.ok(fs.existsSync(path.join(out, 'team/bin/team-wait')));
    const report = JSON.parse(fs.readFileSync(path.join(out, 'wrap.json'), 'utf8'));
    assert.deepEqual(report.agents[0].dropped_tools, ['mcp__private__read']);
    assert.deepEqual(report.agents[0].dropped_skills, ['missing']);
    assert.deepEqual(report.agents[0].kept_skills, ['role-common', 'team:on']);
    assert.equal(report.agents[0].home_refs, 2);
    assert.equal(report.agents[0].agent, 'team:reviewer');
});

test('wrap-agent отклоняет список только из MCP и дубликаты ролей', t => {
    const root = fixture(t);
    const onlyMcp = path.join(root, 'only.md');
    write(onlyMcp, '---\nname: team-only\ntools: [mcp__one, mcp__two]\n---\nbody\n');
    let result = run(['--out', path.join(root, 'mcp'), onlyMcp]);
    assert.equal(result.status, 3);
    assert.match(result.stderr, /только инструменты MCP/);

    const one = path.join(root, 'one.md');
    const two = path.join(root, 'two.md');
    write(one, '---\nname: team-same\n---\none\n');
    write(two, '---\nname: same\n---\ntwo\n');
    result = run(['--out', path.join(root, 'duplicate'), one, two]);
    assert.equal(result.status, 3);
    assert.match(result.stderr, /две роли с именем same/);
});

test('wrap-agent не пишет внутрь репозитория', t => {
    const root = fixture(t);
    const agent = path.join(root, 'agent.md');
    const out = path.join(repo, '.role-wrap-must-not-exist');
    write(agent, '---\nname: team-test\n---\nbody\n');
    const result = run(['--out', out, agent]);
    assert.equal(result.status, 3);
    assert.match(result.stderr, /внутри репозитория/);
    assert.ok(!fs.existsSync(out));
});

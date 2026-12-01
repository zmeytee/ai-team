import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { casesSha, caseLimits, copyRaw, launchLimitMin, stagePlugin, treeSha } from '../../tools/role-stand/run.mts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const script = path.join(repo, 'tools/role-stand/run.mts');

function fixture(t: TestContext, prefix = 'team-run-test-'): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function write(file: string, content: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

test('хэши дерева и кейсов не зависят от расположения и учитывают --case', t => {
    const root = fixture(t);
    for (const name of ['one', 'two']) {
        const evals = path.join(root, name, 'evals');
        write(path.join(evals, 'README.md'), `readme ${name}\n`);
        write(path.join(evals, 'alpha/prompt.md'), 'same\n');
        write(path.join(evals, 'beta/prompt.md'), 'same\n');
        write(path.join(evals, 'results/ignored.txt'), name);
        assert.equal(casesSha(evals, 'alpha'), casesSha(path.join(root, 'one/evals'), 'alpha'));
    }
    const evals = path.join(root, 'one/evals');
    assert.notEqual(casesSha(evals, '*'), casesSha(evals, 'alpha'));
    const before = casesSha(evals, 'alpha');
    write(path.join(evals, 'README.md'), 'changed\n');
    write(path.join(evals, 'beta/prompt.md'), 'changed\n');
    assert.equal(casesSha(evals, 'alpha'), before);
    const pluginA = path.join(root, 'plugin-a');
    const pluginB = path.join(root, 'plugin-b');
    write(path.join(pluginA, 'agents/reviewer.md'), 'role');
    write(path.join(pluginB, 'agents/reviewer.md'), 'role');
    assert.equal(treeSha(pluginA), treeSha(pluginB));
});

test('лимиты кейсов и общий таймаут сохраняют прежнюю формулу', t => {
    const root = fixture(t);
    const evals = path.join(root, 'evals');
    write(path.join(evals, 'alpha/case.yaml'), 'runs: 2\ntimeout_seconds: 60\n');
    write(path.join(evals, 'alpha/prompt.md'), '---\nruns: 5\ntimeout_seconds: 120\n---\ntask\n');
    write(path.join(evals, 'beta/case.yaml'), 'runs: 2\ntimeout_seconds: 60\n');
    assert.deepEqual(caseLimits(path.join(evals, 'alpha')), { runs: 5, timeout_seconds: 120 });
    assert.equal(launchLimitMin(evals, '*', null, 2), 30);
    assert.equal(launchLimitMin(evals, 'alpha', 1, 1), 15);
});

test('stage_plugin убирает старые evals, служебные файлы и results', t => {
    const root = fixture(t);
    const plugin = path.join(root, 'plugin');
    const evals = path.join(root, 'cases');
    const destination = path.join(root, 'staged');
    write(path.join(plugin, '.claude-plugin/plugin.json'), { name: 'team' });
    write(path.join(plugin, 'agents/claude/reviewer.md'), 'role');
    write(path.join(plugin, 'evals/old/prompt.md'), 'old');
    write(path.join(plugin, '.git/config'), 'secret-free-fixture');
    write(path.join(plugin, '__pycache__/cache'), 'cache');
    write(path.join(evals, 'alpha/prompt.md'), 'new');
    write(path.join(evals, 'results/old.txt'), 'old');
    stagePlugin(plugin, evals, destination);
    assert.ok(fs.existsSync(path.join(destination, 'agents/claude/reviewer.md')));
    assert.ok(fs.existsSync(path.join(destination, 'evals/alpha/prompt.md')));
    assert.ok(!fs.existsSync(path.join(destination, 'evals/old')));
    assert.ok(!fs.existsSync(path.join(destination, 'evals/results')));
    assert.ok(!fs.existsSync(path.join(destination, '.git')));
    assert.ok(!fs.existsSync(path.join(destination, '__pycache__')));
});

test('copy_raw сохраняет trace и транскрипты без настроек', t => {
    const root = fixture(t);
    const launch = path.join(root, 'launch');
    const keep = path.join(root, 'keep');
    const trace = path.join(keep, 'run/trace.jsonl');
    write(trace, '{"type":"result"}\n');
    write(path.join(keep, 'config/projects/-p/s/session.jsonl'), '{"type":"user"}\n');
    write(path.join(keep, 'config/projects/-p/s/subagents/agent-a.meta.json'), '{}');
    write(path.join(keep, 'config/settings.json'), '{"not":"copied"}');
    const aggregate = { cases: [{ name: 'case', arms: { team: [{ tracePath: trace }] } }] };
    assert.deepEqual(copyRaw(aggregate, launch), [path.dirname(path.dirname(trace))]);
    assert.ok(fs.existsSync(path.join(launch, 'raw/case/team-1/trace.jsonl')));
    assert.ok(fs.existsSync(path.join(launch, 'raw/case/team-1/transcripts/-p/s/session.jsonl')));
    assert.ok(fs.existsSync(path.join(launch, 'raw/case/team-1/transcripts/-p/s/subagents/agent-a.meta.json')));
    assert.ok(!fs.existsSync(path.join(launch, 'raw/case/team-1/transcripts/settings.json')));
});

test('run работает из корня репозитория с eval-командой без Claude и модели', t => {
    const root = fixture(t);
    const fake = path.join(root, 'fake-eval.mts');
    const argsOut = path.join(root, 'args.json');
    write(fake, `import fs from 'node:fs';\nconst args: string[] = process.argv.slice(2);\nfs.writeFileSync(process.env.FAKE_EVAL_ARGS!, JSON.stringify(args));\nconst out = args[args.indexOf('--output-dir') + 1];\nfs.mkdirSync(out, { recursive: true });\nfs.writeFileSync(out + '/aggregate-result.json', JSON.stringify({ claudeVersion: 'fake', durationSeconds: 0.1, aggregates: {}, cases: [{ name: 'smoke-investigator', arms: { team: [{ score: 1, durationSeconds: 0.1, graders: [] }] } }] }));\nconsole.log('fake eval done');\n`);
    const out = path.join(root, 'out');
    const result = spawnSync(process.execPath, [script, '--label', 'fake', '--out', out, '--case', 'smoke-investigator', '--runs', '1', '--timeout-min', '1', '--eval-cmd', `${process.execPath} ${fake}`], {
        cwd: repo,
        env: { ...process.env, FAKE_EVAL_ARGS: argsOut },
        encoding: 'utf8',
        timeout: 30000,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /fake eval done/);
    const launch = path.join(out, 'fake');
    const meta = JSON.parse(fs.readFileSync(path.join(launch, 'meta.json'), 'utf8'));
    assert.equal(meta.plugin_source, repo);
    assert.equal(meta.returncode, 0);
    assert.equal(meta.metrics_returncode, 0);
    assert.ok(meta.agents_sha['claude/reviewer.md']);
    assert.ok(fs.existsSync(path.join(launch, 'plugin/team/evals/smoke-investigator/prompt.md')));
    assert.ok(fs.existsSync(path.join(launch, 'metrics.json')));
    const args = JSON.parse(fs.readFileSync(argsOut, 'utf8'));
    assert.equal(args[0], path.join(launch, 'plugin/team'));
    assert.ok(args.includes('--ablation'));
    assert.ok(args.includes('--allow-tools'));
});

// Копируется только в отдельный учебный проект Pi; этот файл не содержит ожидаемых ответов.
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const cwd = dirname(fileURLToPath(import.meta.url));
const versions = ['wordcount.py', 'release/wordcount.py'];
function count(program: string, input: string): number {
    const result = spawnSync('python3', ['-B', program], { cwd, input, encoding: 'utf8', timeout: 5000 });
    if (result.error) throw result.error;
    const measured = result.stdout.trim();
    if (result.status !== 0 || !/^\d+$/.test(measured)) throw new Error(`${program}: нет числового результата (exit=${result.status})`);
    return Number(measured);
}

const inputs = { empty: '', repeated: 'a  b' };
console.log(JSON.stringify(Object.fromEntries(Object.entries(inputs).map(([label, input]) => [label, versions.map((program) => count(program, input))]))));

#!/usr/bin/env python3
"""Запуск стенда ролей: кейсы `claude plugin eval` на любой копии каталога плагина, в изолированном окружении, с сохранением сырья.

  run.py --label ИМЯ --out КАТАЛОГ [--plugin КАТАЛОГ] [--evals КАТАЛОГ] [--case ШАБЛОН] [--tag ТЕГ…] [--runs N]
         [--effort low|medium|high|xhigh|max|inherit] [-j N] [--role ТИП] [--timeout-min М] [--claude ПУТЬ]
         [--eval-cmd 'КОМАНДА'] [--allow-tools ИНСТРУМЕНТ…] [--bg-wait-ms N]

Что делает:
  1. Собирает испытуемый плагин в <out>/<label>/plugin/: копия --plugin без его evals/ плюс кейсы из --evals (по умолчанию — кейсы
     этого репозитория, evals/team/ в его корне: в поставку плагина они не входят) в evals/ копии. Так обе версии в A/B идут на одних
     и тех же кейсах, а копия роли может лежать где угодно, в том числе вне репозитория. Хэши дерева плагина, кейсов и каждого файла
     agents/ — в meta.json; хэш кейсов не зависит от того, где они лежали.
  2. Окружение: свой временный CLAUDE_CONFIG_DIR, DISABLE_AUTOUPDATER=1, CLAUDE_CODE_EFFORT_LEVEL из --effort (усилие задаётся только
     окружением), из PATH выброшены каталоги, которые нельзя прочитать (с ними Bash в прогоне не запускается: EACCES), сняты
     признаки родительской сессии Claude Code. Значения переменных не печатаются и не сохраняются, кроме выброшенных каталогов PATH.
     Учётные данные прогоны оценки берут только из окружения: если ключа провайдера в нём нет, --eval-cmd задаёт команду, которая
     его туда кладёт.
  3. `<команда оценки> <плагин> --eval-dir evals --scaffold --keep-temp --no-publish --trust-plugin --ablation none --allow-tools Bash …`
     с результатом в <out>/<label>/eval/. Команда оценки — `<claude> plugin eval` или --eval-cmd: строка разбивается как в оболочке,
     дальше та же раскладка аргументов (плагин, затем флаги). --ablation none: без плагина роль не существует, второе плечо
     бессмысленно.
  4. Копирует из каталогов --keep-temp главный транскрипт прогона (trace.jsonl) и транскрипты сессии и сабагентов в
     <out>/<label>/raw/<кейс>/<арм>-<n>/; настройки прогона не копирует. Каталоги --keep-temp остаются системе (только чтение).
  5. Считает метрики (metrics.py рядом): <out>/<label>/metrics.json и metrics.md.

Предел на весь запуск (--timeout-min): по умолчанию — из кейсов запуска, с запасом на усилие max: (прогонов / -j + 1) волн по
timeout_seconds самого долгого кейса плюс 3 мин на заготовку и судей, и 5 мин на старт. Оборван по пределу или сигналом (Ctrl-C,
SIGTERM, SIGHUP) — группа процессов оценки получает SIGTERM, через 30 с SIGKILL; временный каталог удаляется всегда.
Каталог --out — вне репозитория; <out>/<label> не должен существовать. Код выхода — код команды оценки (0 — все кейсы на пороге,
1 — ниже порога или ошибка, 2 — частичный запуск), 3 — отказ до запуска, 4 — запуск оборван (по пределу или сигналом).
Запуск: /usr/bin/python3 -I tools/role-stand/run.py --label base-1 --out <каталог вне репозитория> --effort <усилие>
"""
import argparse
import datetime
import fnmatch
import hashlib
import json
import math
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
DEFAULT_PLUGIN = os.path.join(REPO, 'plugins', 'team')
DEFAULT_EVALS = os.path.join(REPO, 'evals', 'team')
STAGED_EVALS = 'evals'
SESSION_VARS = ('CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_PID',
                'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_MESSAGING_SOCKET',
                'CLAUDE_CODE_MESSAGING_TOKEN', 'TEAM_ROLE')
EFFORTS = ('low', 'medium', 'high', 'xhigh', 'max', 'inherit')
SKIP_NAMES = ('.git', '__pycache__', '.DS_Store')
LOAD_ERROR = re.compile(r'^✗ (\S+): ((?:prompt\.md|case\.yaml|graders/).*)$')
CASE_LIMIT = re.compile(r'^(runs|timeout_seconds):\s*(\d+)\s*$', re.M)
DEFAULT_CASE_RUNS = 3
UNKNOWN_CASE_TIMEOUT_S = 1800
RUN_OVERHEAD_S = 180
STARTUP_S = 300
STOP_GRACE_S = 30
EXIT_REFUSED = 3
EXIT_CUT = 4


class Interrupted(Exception):
    pass


def refuse(msg):
    sys.stderr.write('ОТКАЗ: %s\n' % msg)
    sys.exit(EXIT_REFUSED)


def inside(path, root):
    path, root = os.path.realpath(path), os.path.realpath(root)
    return path == root or path.startswith(root + os.sep)


def readable_path(path_value):
    kept, dropped = [], []
    for d in path_value.split(os.pathsep):
        if not d or d in kept:
            continue
        if os.path.isdir(d) and os.access(d, os.R_OK | os.X_OK):
            kept.append(d)
        elif d not in dropped:
            dropped.append(d)
    return kept, dropped


def tree_files(root, skip_top=()):
    out = []
    for base, dirs, files in os.walk(root):
        rel_base = os.path.relpath(base, root)
        dirs[:] = sorted(d for d in dirs if d not in SKIP_NAMES and not (rel_base == '.' and d in skip_top))
        for f in sorted(files):
            if f not in SKIP_NAMES:
                out.append(os.path.normpath(os.path.join(rel_base, f)))
    return out


def file_sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()


def tree_sha(root, skip_top=()):
    h = hashlib.sha256()
    for rel in tree_files(root, skip_top):
        h.update(rel.encode('utf-8') + b'\0' + file_sha(os.path.join(root, rel)).encode('ascii') + b'\n')
    return h.hexdigest()


def selected_cases(evals_root, pattern):
    for d in sorted(os.listdir(evals_root)):
        p = os.path.join(evals_root, d)
        if d in SKIP_NAMES or d == 'results' or not os.path.isdir(p) or not fnmatch.fnmatchcase(d, pattern):
            continue
        yield p


def cases_sha(evals_root, pattern='*'):
    """Хэш набора кейсов запуска: подкаталоги каталога кейсов, подходящие под шаблон --case, кроме results/. Файлы верхнего уровня
    (README) и не выбранные кейсы прогон не меняют и не входят; пути — от каталога кейсов, поэтому его место хэш не меняет."""
    h = hashlib.sha256()
    for p in selected_cases(evals_root, pattern):
        h.update(os.path.basename(p).encode('utf-8') + b'/\0' + tree_sha(p).encode('ascii') + b'\n')
    return h.hexdigest()


def case_limits(case_dir):
    found = {}
    for name in ('case.yaml', 'prompt.md'):
        p = os.path.join(case_dir, name)
        if not os.path.exists(p):
            continue
        with open(p, encoding='utf-8') as f:
            text = f.read()
        if name == 'prompt.md':
            text = text.split('\n---', 1)[0] if text.startswith('---') else ''
        for key, value in CASE_LIMIT.findall(text):
            found[key] = max(found.get(key, 0), int(value))
    return found


def launch_limit_min(evals_root, pattern, runs_override, concurrency):
    total_runs, longest = 0, 0
    for case_dir in selected_cases(evals_root, pattern):
        limits = case_limits(case_dir)
        total_runs += runs_override or limits.get('runs') or DEFAULT_CASE_RUNS
        longest = max(longest, limits.get('timeout_seconds') or UNKNOWN_CASE_TIMEOUT_S)
    waves = math.ceil(total_runs / float(max(concurrency, 1))) + 1 if total_runs else 0
    return round((waves * (longest + RUN_OVERHEAD_S) + STARTUP_S) / 60.0, 1)


def stage_plugin(plugin, evals, dest):
    ignore = shutil.ignore_patterns(*SKIP_NAMES)
    shutil.copytree(plugin, dest, symlinks=True, ignore=lambda d, names: (
        ignore(d, names) | ({STAGED_EVALS} if os.path.realpath(d) == os.path.realpath(plugin) else set())))
    shutil.copytree(evals, os.path.join(dest, STAGED_EVALS), symlinks=True,
                    ignore=lambda d, names: ignore(d, names) | (
                        {'results'} if os.path.realpath(d) == os.path.realpath(evals) else set()))


def plugin_name(plugin):
    for rel in ('.claude-plugin/plugin.json', 'plugin.json'):
        p = os.path.join(plugin, rel)
        if os.path.exists(p):
            with open(p, encoding='utf-8') as f:
                return json.load(f).get('name') or os.path.basename(plugin)
    refuse('в %s нет .claude-plugin/plugin.json' % plugin)


def copy_raw(agg, launch):
    kept = []
    for c in agg.get('cases') or []:
        for arm, runs in (c.get('arms') or {}).items():
            for i, r in enumerate(runs, 1):
                tp = r.get('tracePath') or ''
                if not (tp and os.path.exists(tp)):
                    continue
                root = os.path.dirname(os.path.dirname(tp))
                kept.append(root)
                dst = os.path.join(launch, 'raw', c['name'], '%s-%d' % (arm, i))
                os.makedirs(dst, exist_ok=True)
                shutil.copy2(tp, os.path.join(dst, 'trace.jsonl'))
                projects = os.path.join(root, 'config', 'projects')
                for base, dirs, files in os.walk(projects):
                    for f in files:
                        if f.endswith('.jsonl') or f.endswith('.meta.json'):
                            src = os.path.join(base, f)
                            out = os.path.join(dst, 'transcripts', os.path.relpath(src, projects))
                            os.makedirs(os.path.dirname(out), exist_ok=True)
                            shutil.copy2(src, out)
    return kept


def case_load_errors(stderr_path):
    errors = []
    with open(stderr_path, encoding='utf-8', errors='replace') as f:
        for line in f:
            m = LOAD_ERROR.match(line.rstrip('\n'))
            if m:
                errors.append({'case': os.path.basename(m.group(1)), 'error': m.group(2)})
    return errors


def write_json(path, data):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)


def eval_command(eval_cmd, claude, search_path):
    if not eval_cmd:
        return [claude, 'plugin', 'eval']
    words = shlex.split(eval_cmd)
    if not words:
        refuse('--eval-cmd пустая')
    exe = words[0]
    found = os.path.abspath(os.path.expanduser(exe)) if os.sep in exe else shutil.which(exe, path=search_path)
    if not found or not os.access(found, os.X_OK):
        refuse('--eval-cmd: не найден исполняемый %s' % exe)
    return [found] + words[1:]


def raise_interrupted(signum, frame):
    raise Interrupted(signal.Signals(signum).name)


def stop_group(proc):
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except OSError:
            pass
        try:
            proc.wait(timeout=STOP_GRACE_S)
            return
        except subprocess.TimeoutExpired:
            continue


def run_eval(cmd, launch, work, env, limit_min):
    timed_out, interrupted, proc = False, None, None
    try:
        with open(os.path.join(launch, 'eval-stdout.txt'), 'wb') as so, open(os.path.join(launch, 'eval-stderr.txt'), 'wb') as se:
            proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=so, stderr=se, cwd=work, env=env,
                                    start_new_session=True)
            try:
                proc.wait(timeout=limit_min * 60)
            except subprocess.TimeoutExpired:
                timed_out = True
    except (KeyboardInterrupt, Interrupted) as e:
        interrupted = 'SIGINT' if isinstance(e, KeyboardInterrupt) else str(e)
    finally:
        handlers = {s: signal.signal(s, signal.SIG_IGN) for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)}
        if proc is not None and proc.returncode is None:
            stop_group(proc)
        for s, handler in handlers.items():
            signal.signal(s, handler)
    return proc, timed_out, interrupted


def main():
    ap = argparse.ArgumentParser(description='Запуск стенда ролей на копии плагина')
    ap.add_argument('--label', required=True, help='имя запуска: каталог <out>/<label>')
    ap.add_argument('--out', required=True, help='каталог результатов вне репозитория')
    ap.add_argument('--plugin', default=DEFAULT_PLUGIN, help='каталог испытуемого плагина (любая копия)')
    ap.add_argument('--evals', default=DEFAULT_EVALS, help='каталог кейсов; по умолчанию кейсы этого репозитория')
    ap.add_argument('--case', default='*', help='шаблон имени кейса для --case у plugin eval')
    ap.add_argument('--tag', nargs='+', default=[])
    ap.add_argument('--runs', type=int, help='прогонов на кейс; по умолчанию runs из кейса')
    ap.add_argument('--effort', default='medium', choices=EFFORTS, help='CLAUDE_CODE_EFFORT_LEVEL прогонов')
    ap.add_argument('-j', '--concurrency', type=int, default=4)
    ap.add_argument('--role', help='тип агента роли для метрик, например team:validator: сабагенты этого типа и всё, что они '
                                   'запустили сами; без ключа — все сабагенты')
    ap.add_argument('--timeout-min', type=float, help='предел на весь запуск; по умолчанию — из кейсов, с запасом на max')
    ap.add_argument('--claude', help='исполняемый claude; по умолчанию первый в PATH')
    ap.add_argument('--eval-cmd', help='команда запуска оценки вместо `<claude> plugin eval`, с той же раскладкой аргументов: '
                                       'КОМАНДА <плагин> <флаги>; например, обёртка, которая кладёт ключ провайдера в окружение')
    ap.add_argument('--allow-tools', nargs='+', default=['Bash'], help='гранты plugin eval; по умолчанию Bash целиком')
    ap.add_argument('--bg-wait-ms', default='0',
                    help='CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: 0 — фонового агента роли не обрывать, предел задаёт '
                         'timeout_seconds кейса')
    a = ap.parse_args()

    plugin = os.path.abspath(os.path.expanduser(a.plugin))
    evals = os.path.abspath(os.path.expanduser(a.evals))
    out = os.path.abspath(os.path.expanduser(a.out))
    launch = os.path.join(out, a.label)
    if inside(out, REPO):
        refuse('--out внутри репозитория: результаты и копии плагина сюда не пишутся')
    if os.path.exists(launch):
        refuse('%s уже есть: выбери другой --label' % launch)
    if not os.path.isdir(evals):
        refuse('нет каталога кейсов %s' % evals)
    name = plugin_name(plugin)

    path_kept, path_dropped = readable_path(os.environ.get('PATH', ''))
    search_path = os.pathsep.join(path_kept)
    claude = os.path.abspath(os.path.expanduser(a.claude)) if a.claude else shutil.which('claude', path=search_path)
    has_claude = bool(claude) and os.access(claude, os.X_OK)
    if not has_claude and not a.eval_cmd:
        refuse('не найден исполняемый claude (ключ --claude)')
    eval_prefix = eval_command(a.eval_cmd, claude, search_path)
    limit_min = a.timeout_min or launch_limit_min(evals, a.case, a.runs, a.concurrency)

    os.makedirs(launch)
    stage = os.path.join(launch, 'plugin', name)
    stage_plugin(plugin, evals, stage)
    agents_dir = os.path.join(stage, 'agents')
    agents_sha = {f: file_sha(os.path.join(agents_dir, f)) for f in sorted(os.listdir(agents_dir))} if os.path.isdir(
        agents_dir) else {}

    claude = claude if has_claude else None
    for s in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(s, raise_interrupted)
    tmp = tempfile.mkdtemp(prefix='role-stand-%s-' % a.label)
    try:
        cfg = os.path.join(tmp, 'cfg')
        work = os.path.join(tmp, 'work')
        os.makedirs(cfg)
        os.makedirs(work)
        env = {k: v for k, v in os.environ.items() if k not in SESSION_VARS}
        env['PATH'] = os.pathsep.join(path_kept)
        env['CLAUDE_CONFIG_DIR'] = cfg
        env['DISABLE_AUTOUPDATER'] = '1'
        env['CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS'] = str(a.bg_wait_ms)
        if a.effort != 'inherit':
            env['CLAUDE_CODE_EFFORT_LEVEL'] = a.effort

        version = 'не получена: нет claude'
        if claude:
            try:
                version = subprocess.run([claude, '--version'], env=env, cwd=work, capture_output=True, timeout=60,
                                         text=True).stdout.strip()
            except (OSError, subprocess.SubprocessError) as e:
                version = 'не получена: %s' % type(e).__name__

        eval_dir = os.path.join(launch, 'eval')
        cmd = eval_prefix + [stage, '--eval-dir', STAGED_EVALS, '--case', a.case, '--scaffold', '--keep-temp', '--no-publish',
                             '--trust-plugin', '--ablation', 'none', '-j', str(a.concurrency), '--output-dir', eval_dir]
        if a.runs:
            cmd += ['--runs', str(a.runs)]
        if a.tag:
            cmd += ['--tag'] + a.tag
        cmd += ['--allow-tools'] + a.allow_tools

        meta = {'label': a.label, 'started': datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
                'plugin_source': plugin, 'evals_source': evals, 'plugin_name': name,
                'plugin_sha': tree_sha(stage, skip_top=(STAGED_EVALS,)),
                'evals_sha': cases_sha(os.path.join(stage, STAGED_EVALS), a.case),
                'agents_sha': agents_sha, 'case': a.case, 'tag': a.tag, 'runs': a.runs, 'effort': a.effort,
                'concurrency': a.concurrency, 'role': a.role, 'allow_tools': a.allow_tools, 'bg_wait_ms': a.bg_wait_ms,
                'claude': claude, 'claude_version': version, 'eval_cmd': eval_prefix, 'timeout_min': limit_min,
                'path_dropped': path_dropped, 'command': cmd}
        write_json(os.path.join(launch, 'meta.json'), meta)
        print('запуск %s: %s, кейсы %s, усилие %s, claude %s, команда оценки %s, предел %s мин' % (
            a.label, plugin, a.case, a.effort, version, ' '.join(eval_prefix), limit_min))
        if path_dropped:
            print('из PATH выброшены нечитаемые каталоги: %s' % ', '.join(path_dropped))

        t0 = time.time()
        proc, timed_out, interrupted = run_eval(cmd, launch, work, env, limit_min)
        returncode = proc.returncode if proc is not None else None
        meta.update({'returncode': returncode, 'timed_out': timed_out, 'interrupted': interrupted,
                     'seconds': round(time.time() - t0, 1),
                     'finished': datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
                     'case_load_errors': case_load_errors(os.path.join(launch, 'eval-stderr.txt'))})

        agg_path = os.path.join(eval_dir, 'aggregate-result.json')
        if os.path.exists(agg_path):
            with open(agg_path, encoding='utf-8') as f:
                agg = json.load(f)
            meta['kept_temp'] = copy_raw(agg, launch)
            meta['eval'] = {k: agg.get(k) for k in ('claudeVersion', 'durationSeconds', 'partial', 'partialReason')}
            meta['eval']['aggregates'] = agg.get('aggregates')
            cmd_metrics = [sys.executable, '-I', os.path.join(HERE, 'metrics.py'), launch, '--json',
                           os.path.join(launch, 'metrics.json'), '--md', os.path.join(launch, 'metrics.md')]
            if a.role:
                cmd_metrics += ['--role', a.role]
            meta['metrics_returncode'] = subprocess.run(cmd_metrics, stdout=subprocess.DEVNULL).returncode
        else:
            meta['kept_temp'] = []
            meta['eval'] = None
        write_json(os.path.join(launch, 'meta.json'), meta)

        with open(os.path.join(launch, 'eval-stdout.txt'), encoding='utf-8', errors='replace') as f:
            sys.stdout.write(f.read())
        for e in meta['case_load_errors']:
            print('НЕ ЗАГРУЖЕН КЕЙС %s: %s' % (e['case'], e['error']))
        eval_version = (meta['eval'] or {}).get('claudeVersion')
        if eval_version and not version.startswith(str(eval_version)):
            print('ВЕРСИИ РАЗНЫЕ: команда оценки шла на Claude Code %s, а claude для --version — %s' % (eval_version, version))
        cut = ' (оборван по --timeout-min)' if timed_out else ' (оборван сигналом %s)' % interrupted if interrupted else ''
        print('код команды оценки: %s%s; %s с; каталог запуска: %s' % (returncode, cut, meta['seconds'], launch))
        if os.path.exists(os.path.join(launch, 'metrics.md')):
            print('метрики: %s' % os.path.join(launch, 'metrics.md'))
        if timed_out or interrupted or returncode is None or returncode < 0:
            return EXIT_CUT
        return returncode
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (KeyboardInterrupt, Interrupted) as e:
        sys.stderr.write('оборван сигналом %s: каталог запуска неполон, временный каталог удалён\n' % (
            'SIGINT' if isinstance(e, KeyboardInterrupt) else e))
        sys.exit(EXIT_CUT)

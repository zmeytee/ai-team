#!/usr/bin/env python3
"""Сборщик метрик стенда ролей: оценки, время, токены, вызовы инструментов и размер ответа роли по прогонам `claude plugin eval`.

`plugin eval` даёт стоимость и время только по набору и по прогону, токенов в его результате нет. Здесь они считаются по транскриптам
сохранённых прогонов (`--keep-temp`): каждое сообщение модели — один раз, по `message.id` (Claude Code пишет блоки одного ответа
отдельными записями с одинаковым usage). `totalTokens` в результате инструмента Agent и `total_tokens` в уведомлении о задаче — только
последний запрос агента, для подсчёта не годятся. `duration_ms` в итоге сессии при фоновом агенте — только последний ход. Поэтому время
сессии и время роли — от первой до последней записи их транскриптов; `durationSeconds` прогона из результата eval шире: в нём запуск
сессии и голоса судей.

  metrics.py <каталог запуска> [--role ТИП] [--json ФАЙЛ] [--md ФАЙЛ] [--regrade-evals КАТАЛОГ_КЕЙСОВ]

Окно судьи: судья (llm, focus: trace) видит первые и последние 12 записей следа. Если ни одна запись отчёта роли (уведомление о задаче,
результат Agent с «Subagent hand-back») в его evidence не попала, поле judge_saw_report = false — ab.py считает такой прогон негодным.
--regrade-evals заново оценивает регулярки по следу из указанных кейсов на сохранённых следах (Python re; на сохранённых прогонах
стенда совпал с оценкой eval в 174 из 174), чтобы проверить новую регулярку без новых прогонов.

Каталог запуска — то, что пишет run.py: eval/aggregate-result.json и raw/<кейс>/<арм>-<n>/{trace.jsonl, transcripts/…}.
Без raw/ транскрипты берутся по tracePath из результата (каталоги --keep-temp, пока система их не убрала).
Роль — поддерево: сабагенты с типом --role (например team:validator), у которых выше нет агента того же типа, и все сабагенты, которых
они запустили сами, на любой глубине — их расход и есть расход роли. Без ключа — все сабагенты прогона: в кейсах стенда главная сессия
зовёт только роль. Родитель сабагента — parentAgentId из его .meta.json, иначе транскрипт, где лежит вызов с его toolUseId; не найден —
сабагент считается запущенным главной сессией, их число — в subagents_unlinked и в колонке «сверка». Время роли — от первой до
последней записи поддерева, ответ роли — итоговый текст последнего завершившегося корня поддерева.
Сверка: сумма токенов по транскриптам против modelUsage последнего итога сессии.
Значения переменных окружения не читает; из сообщений берёт только числа, имена инструментов и длину итогового ответа.
"""
import argparse
import glob
import json
import os
import re
import sys
from datetime import datetime

TOKEN_KEYS = ('input', 'cache_write', 'cache_read', 'output')


def parse_ts(value):
    try:
        return datetime.fromisoformat(value.replace('Z', '+00:00'))
    except (AttributeError, ValueError):
        return None


def read_jsonl(path):
    rows = []
    with open(path, encoding='utf-8') as f:
        for line in f:
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue
    return rows


def empty_tokens():
    return dict.fromkeys(TOKEN_KEYS, 0)


def add_tokens(acc, other):
    for k in TOKEN_KEYS:
        acc[k] += other[k]
    return acc


def with_total(tokens):
    out = dict(tokens)
    out['total'] = sum(tokens[k] for k in TOKEN_KEYS)
    return out


def scan_transcript(path):
    usage_by_id = {}
    text_by_id = {}
    last_text_id = None
    tool_ids = set()
    tools = {}
    models = {}
    efforts = {}
    first = last = None
    for d in read_jsonl(path):
        t = parse_ts(d.get('timestamp')) if d.get('timestamp') else None
        if t:
            first = t if first is None or t < first else first
            last = t if last is None or t > last else last
        if d.get('type') != 'assistant':
            continue
        m = d.get('message') or {}
        mid = m.get('id')
        if m.get('model'):
            models[m['model']] = models.get(m['model'], 0) + 1
        if d.get('effort'):
            efforts[d['effort']] = efforts.get(d['effort'], 0) + 1
        if mid and mid not in usage_by_id and m.get('usage'):
            usage_by_id[mid] = m['usage']
        for c in m.get('content') or []:
            if c.get('type') == 'tool_use' and c.get('id') not in tool_ids:
                tool_ids.add(c.get('id'))
                tools[c.get('name')] = tools.get(c.get('name'), 0) + 1
            elif c.get('type') == 'text' and c.get('text'):
                text_by_id.setdefault(mid, []).append(c['text'])
                last_text_id = mid
    tokens = empty_tokens()
    for u in usage_by_id.values():
        tokens['input'] += u.get('input_tokens') or 0
        tokens['cache_write'] += u.get('cache_creation_input_tokens') or 0
        tokens['cache_read'] += u.get('cache_read_input_tokens') or 0
        tokens['output'] += u.get('output_tokens') or 0
    answer = ''.join(text_by_id.get(last_text_id, [])) if last_text_id else ''
    return {'requests': len(usage_by_id), 'tokens': tokens, 'tool_calls': len(tool_ids), 'tools': tools,
            'models': models, 'efforts': efforts, 'first': first, 'last': last, 'answer_chars': len(answer),
            'tool_ids': tool_ids}


def span(first, last):
    return round((last - first).total_seconds(), 1) if first and last else None


def summarize(scans):
    tokens = empty_tokens()
    tools = {}
    models = {}
    efforts = {}
    first = last = None
    for s in scans:
        add_tokens(tokens, s['tokens'])
        for src, dst in ((s['tools'], tools), (s['models'], models), (s['efforts'], efforts)):
            for k, v in src.items():
                dst[k] = dst.get(k, 0) + v
        if s['first']:
            first = s['first'] if first is None or s['first'] < first else first
        if s['last']:
            last = s['last'] if last is None or s['last'] > last else last
    return {'requests': sum(s['requests'] for s in scans), 'tokens': with_total(tokens),
            'tool_calls': sum(s['tool_calls'] for s in scans), 'tools': tools, 'models': models, 'efforts': efforts,
            'seconds': span(first, last)}


def last_result(trace_path):
    res = None
    for d in read_jsonl(trace_path):
        if d.get('type') == 'result':
            res = d
    return res


def model_usage_check(trace_path, total):
    res = last_result(trace_path) if trace_path and os.path.exists(trace_path) else None
    mu = (res or {}).get('modelUsage') or {}
    if not mu:
        return 'нет данных'
    ref = empty_tokens()
    for v in mu.values():
        ref['input'] += v.get('inputTokens') or 0
        ref['cache_write'] += v.get('cacheCreationInputTokens') or 0
        ref['cache_read'] += v.get('cacheReadInputTokens') or 0
        ref['output'] += v.get('outputTokens') or 0
    diff = {k: total[k] - ref[k] for k in TOKEN_KEYS if total[k] != ref[k]}
    return 'сходится' if not diff else 'расходится: ' + ', '.join('%s %+d' % kv for kv in diff.items())


def run_sources(launch, case, arm, index, run):
    raw = os.path.join(launch, 'raw', case, '%s-%d' % (arm, index))
    if os.path.isdir(raw):
        return 'raw', os.path.join(raw, 'trace.jsonl'), os.path.join(raw, 'transcripts')
    tp = run.get('tracePath') or ''
    if tp and os.path.exists(tp):
        root = os.path.dirname(os.path.dirname(tp))
        return 'keep-temp', tp, os.path.join(root, 'config', 'projects')
    return 'нет', None, None


def report_records(trace_lines):
    out = []
    for line in trace_lines:
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if d.get('type') == 'system' and d.get('subtype') == 'task_notification':
            out.append(line)
        elif d.get('type') == 'user' and not d.get('parent_tool_use_id') and 'Subagent hand-back' in line:
            out.append(line)
    return out


def judge_window(run, trace_lines):
    """Видел ли судья отчёт роли. Судья (llm, focus: trace) получает в evidence первые и последние 12 записей следа; запись отчёта
    роли (уведомление о задаче с summary или результат Agent с «Subagent hand-back») между ними выпадает. None — судей нет или
    записи отчёта в следе нет (тогда это провал роли, а не окна)."""
    evidences = [g['evidence'] for g in run.get('graders') or [] if g.get('judgeVotes') is not None and g.get('evidence')]
    reports = report_records(trace_lines)
    if not evidences or not reports:
        return None
    for ev in evidences:
        seen = set(ev.split('\n'))
        if not any(line in seen for line in reports):
            return False
    return True


def grader_files(evals_dir, case):
    out = {}
    for p in sorted(glob.glob(os.path.join(evals_dir, case, 'graders', '*.md'))):
        with open(p, encoding='utf-8') as f:
            head = f.read().split('\n---', 1)[0]
        fields = dict(m.groups() for m in re.finditer(r"^(\w+): '?(.*?)'?$", head, re.M))
        if fields.get('type') == 'regex' and fields.get('target') == 'trace':
            out[os.path.basename(p)[:-len('.md')]] = fields
    return out


def regrade(row, evals_dir, trace_text):
    for name, f in grader_files(evals_dir, row['case']).items():
        flags = (re.I if 'i' in f.get('flags', '') else 0) | (re.M if 'm' in f.get('flags', '') else 0) | (
            re.S if 's' in f.get('flags', '') else 0)
        found = bool(re.search(f['pattern'], trace_text, flags))
        passed = not found if f.get('match') == 'not_contains' else found
        old = row['graders'].get(name, {}).get('passed')
        row['graders'][name] = {'passed': passed, 'scored': True, 'regraded': True, 'was': old}


def link_parents(subs):
    by_id = {s['id']: s for s in subs}
    tool_owner = {tid: s['id'] for s in subs for tid in s['tool_ids']}
    unlinked = 0
    for s in subs:
        parent = s['meta'].get('parentAgentId') or tool_owner.get(s['meta'].get('toolUseId'))
        s['parent'] = parent if parent in by_id and parent != s['id'] else None
        if s['parent'] is None and (s['meta'].get('spawnDepth') or 1) > 1:
            unlinked += 1
    return by_id, unlinked


def role_subtree(subs, role):
    by_id, unlinked = link_parents(subs)

    def ancestors(s):
        seen = set()
        while s['parent'] and s['parent'] not in seen:
            seen.add(s['parent'])
            s = by_id[s['parent']]
            yield s

    roots = [s for s in subs if (s['type'] == role and not any(p['type'] == role for p in ancestors(s)))
             or (not role and s['parent'] is None)]
    root_ids = {s['id'] for s in roots}
    tree = [s for s in subs if s['id'] in root_ids or any(p['id'] in root_ids for p in ancestors(s))]
    return roots, tree, unlinked


def collect_run(launch, case, arm, index, run, role, regrade_evals=None):
    source, trace, projects = run_sources(launch, case, arm, index, run)
    row = {'case': case, 'arm': arm, 'run': index, 'score': run.get('score'), 'error': run.get('error'),
           'turns': run.get('turns'), 'eval_seconds': run.get('durationSeconds'), 'source': source,
           'graders': {g['name']: {'passed': bool(g.get('passed')), 'scored': g.get('scored', True)}
                       for g in run.get('graders') or []}}
    if source == 'нет':
        return row
    with open(trace, encoding='utf-8') as f:
        trace_text = f.read()
    row['judge_saw_report'] = judge_window(run, [line for line in trace_text.split('\n') if line.strip()])
    if regrade_evals:
        regrade(row, regrade_evals, trace_text)
    mains = [scan_transcript(p) for p in sorted(glob.glob(os.path.join(projects, '*', '*.jsonl')))]
    subs = []
    for p in sorted(glob.glob(os.path.join(projects, '*', '*', 'subagents', 'agent-*.jsonl'))):
        meta_path = p[:-len('.jsonl')] + '.meta.json'
        meta = {}
        if os.path.exists(meta_path):
            with open(meta_path, encoding='utf-8') as f:
                meta = json.load(f)
        s = scan_transcript(p)
        s['id'] = os.path.basename(p)[len('agent-'):-len('.jsonl')]
        s['type'] = meta.get('agentType')
        s['meta'] = meta
        subs.append(s)
    roots, mine, unlinked = role_subtree(subs, role)
    roots.sort(key=lambda s: (s['last'] is not None, s['last'] or ''))
    row['main'] = summarize(mains)
    row['session_seconds'] = row['main']['seconds']
    row['role'] = summarize(mine)
    row['role']['agents'] = len(mine)
    row['role']['nested'] = len(mine) - len(roots)
    row['role']['answer_chars'] = roots[-1]['answer_chars'] if roots else 0
    row['subagent_types'] = [s['type'] for s in subs]
    row['subagents_unlinked'] = unlinked
    everything = summarize(mains + subs)
    row['run_tokens'] = everything['tokens']
    row['model_usage_check'] = model_usage_check(trace, everything['tokens'])
    return row


def collect(launch, role=None, regrade_evals=None):
    with open(os.path.join(launch, 'eval', 'aggregate-result.json'), encoding='utf-8') as f:
        agg = json.load(f)
    rows = []
    for c in agg.get('cases') or []:
        for arm, runs in (c.get('arms') or {}).items():
            for i, r in enumerate(runs, 1):
                rows.append(collect_run(launch, c['name'], arm, i, r, role, regrade_evals))
    return rows


def fmt_k(n):
    if n is None:
        return '—'
    return '%.1fk' % (n / 1000.0) if n >= 1000 else str(n)


def markdown(rows, title):
    out = ['## ' + title, '',
           '| кейс | прогон | оценка | грейдеры | судья видел отчёт | eval, с | сессия, с | роль, с | агенты роли | вход | '
           'запись кэша | чтение кэша | выход | всего | вызовы | ответ, знаков | токены прогона | сверка |',
           '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|']
    for r in rows:
        grades = ' '.join('%s=%s%s' % (k, 'P' if v['passed'] else 'F', '*' if v.get('regraded') and v.get('was') != v['passed']
                                       else '') for k, v in sorted(r['graders'].items()))
        window = {True: 'да', False: 'НЕТ', None: '—'}[r.get('judge_saw_report')]
        role = r.get('role')
        if role:
            t = role['tokens']
            agents = '%d+%d' % (role['agents'] - role['nested'], role['nested']) if role['nested'] else str(role['agents'])
            check = r['model_usage_check'] + ('; без родителя: %d' % r['subagents_unlinked'] if r['subagents_unlinked'] else '')
            cells = [str(r['session_seconds']), str(role['seconds']), agents, fmt_k(t['input']), fmt_k(t['cache_write']),
                     fmt_k(t['cache_read']), fmt_k(t['output']), fmt_k(t['total']), str(role['tool_calls']),
                     str(role['answer_chars']), fmt_k(r['run_tokens']['total']), check]
        else:
            cells = ['—'] * 11 + ['нет транскриптов']
        err = ' ошибка: %s' % r['error'] if r.get('error') else ''
        out.append('| %s | %s-%d | %s | %s%s | %s | %s | %s |' % (r['case'], r['arm'], r['run'], r['score'], grades, err, window,
                                                              r['eval_seconds'], ' | '.join(cells)))
    return '\n'.join(out) + '\n'


def main():
    ap = argparse.ArgumentParser(description='Метрики стенда ролей по каталогу запуска run.py')
    ap.add_argument('launch')
    ap.add_argument('--role', help='тип агента роли, например team:validator: сабагенты этого типа и всё, что они запустили сами; '
                                   'без ключа — все сабагенты')
    ap.add_argument('--json', dest='json_out')
    ap.add_argument('--md', dest='md_out')
    ap.add_argument('--regrade-evals', help='каталог кейсов: заново оценить их регулярки по следу (target: trace) на сохранённых '
                                            'прогонах, без новых прогонов; изменённая оценка помечена * в таблице')
    a = ap.parse_args()
    rows = collect(a.launch, a.role, a.regrade_evals)
    text = markdown(rows, 'Прогоны: %s' % os.path.basename(os.path.normpath(a.launch)))
    if a.json_out:
        with open(a.json_out, 'w', encoding='utf-8') as f:
            json.dump(rows, f, ensure_ascii=False, indent=1, default=str)
    if a.md_out:
        with open(a.md_out, 'w', encoding='utf-8') as f:
            f.write(text)
    sys.stdout.write(text)
    return 0


if __name__ == '__main__':
    sys.exit(main())

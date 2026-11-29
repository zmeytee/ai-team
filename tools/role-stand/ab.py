#!/usr/bin/env python3
"""Сводка A/B двух версий роли (двух копий плагина) по запускам стенда: качество не хуже — и что с ценой.

  ab.py --a ЗАПУСК… --b ЗАПУСК… [--name-a ИМЯ] [--name-b ИМЯ] [--md ФАЙЛ] [--force]

ЗАПУСК — каталог, который пишет run.py (meta.json, eval/aggregate-result.json, metrics.json). У каждой стороны — один запуск или
несколько; прогоны стороны складываются.

Сравнимость: набор кейсов и усилие обязаны совпасть у всех запусков, иначе отказ (--force — сравнить всё равно: расхождение уходит в
предупреждения, а при разном усилии итог прямо говорит, что усилие разное и для решения сводка не годится). Хэш набора пересчитывается по
копии кейсов в каталоге запуска (cases_sha из run.py: подкаталоги evals/ под шаблоном --case запуска, без README и results/). Версия
Claude Code (по результату оценки), модель роли, -j (меняет время роли: прогоны делят один предел запросов), гранты, прогонов на кейс и
предел фонового ожидания — предупреждение в сводке. Усилие сторон названо в итоге: решение — на усилии, на котором роль работает в жизни.
Годность прогона: прогон, где грейдер dispatch не прошёл (роль не вызвана или поручение передано не тем текстом), прогон, кончившийся
ошибкой API, прогон, где судья не видел отчёт роли (judge_saw_report из metrics.py: запись отчёта выпала из окна следа), и прогон без
транскрипта роли (нет ни одного агента роли — нули в цене), в сравнение не идут и считаются отдельно. Прогон, оборванный по времени,
идёт: грейдеры оценили, что было.
Качество — по каждому кейсу и грейдеру, кроме dispatch: доля прошедших прогонов у A и у B. B ниже A больше чем на один прогон (по доле A
на числе прогонов B) — ПОТЕРЯ (правило метода: ни одной потерянной находки или доказательства); ровно на один — «ПОТЕРЯ? — прочитать
отчёты»: один голос судьи на верном отчёте даёт такую разницу. Так же «лучше» и «лучше?». Кейс без годных прогонов у одной стороны —
потеря; у обеих — «нет данных»: решения по правилу нет.
Цена — медиана по годным прогонам кейса и разброс (мин–макс): время сессии и роли (по транскриптам), токены роли (вход, запись и
чтение кэша, выход, всего), вызовы инструментов роли, размер ответа роли, токены всего прогона, время прогона в eval (с запуском
сессии и голосами судей); Δ — B против A. «≈» — разбросы пересекаются: разница не доказана. Меньше MIN_RUNS годных прогонов кейса у
стороны — «мало прогонов»: направление не определяется, и цена в итог не идёт.
Итог по правилу метода: потеря — отбросить; иначе выигрыш, если время, токены или ответ роли меньше вне разброса, либо качество выше.
Код выхода: 0 — сводка построена, 2 — отказ (несравнимые кейсы или усилие, нет данных).
"""
import argparse
import importlib.util
import json
import os
import sys
from statistics import median

HERE = os.path.dirname(os.path.abspath(__file__))

COST = [('время сессии, с', lambda r: r.get('session_seconds')),
        ('время роли, с', lambda r: r['role']['seconds']),
        ('токены роли: вход', lambda r: r['role']['tokens']['input']),
        ('токены роли: запись кэша', lambda r: r['role']['tokens']['cache_write']),
        ('токены роли: чтение кэша', lambda r: r['role']['tokens']['cache_read']),
        ('токены роли: выход', lambda r: r['role']['tokens']['output']),
        ('токены роли: всего', lambda r: r['role']['tokens']['total']),
        ('вызовы инструментов роли', lambda r: r['role']['tool_calls']),
        ('ответ роли, знаков', lambda r: r['role']['answer_chars']),
        ('токены прогона: всего', lambda r: r['run_tokens']['total']),
        ('прогон в eval с оценкой, с', lambda r: r.get('eval_seconds'))]
DECISIVE = ('время роли, с', 'токены роли: всего', 'ответ роли, знаков')
API_ERROR_MARKS = ('api error', 'rate limit', 'usage limit', 'overloaded', 'http ')
MIN_RUNS = 2
COMPARABLE = (('claude_version', 'версия Claude Code'), ('concurrency', '-j'), ('allow_tools', 'гранты'),
              ('runs', 'прогонов на кейс (--runs)'), ('bg_wait_ms', 'предел фонового ожидания'))


def load_run_module():
    spec = importlib.util.spec_from_file_location('role_stand_run', os.path.join(HERE, 'run.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_launch(path, run_module):
    def read(name):
        with open(os.path.join(path, name), encoding='utf-8') as f:
            return json.load(f)
    try:
        launch = {'path': path, 'meta': read('meta.json'), 'rows': read('metrics.json')}
    except (OSError, ValueError) as e:
        sys.stderr.write('ОТКАЗ: %s — нет meta.json или metrics.json (%s)\n' % (path, e))
        sys.exit(2)
    staged = os.path.join(path, 'plugin', launch['meta'].get('plugin_name') or '', 'evals')
    if os.path.isdir(staged):
        launch['meta']['evals_sha'] = run_module.cases_sha(staged, launch['meta'].get('case') or '*')
    return launch


def invalid_reason(row):
    g = row['graders'].get('dispatch')
    if g is not None and not g['passed']:
        return 'роль не вызвана поручением кейса'
    err = (row.get('error') or '').lower()
    if err and any(m in err for m in API_ERROR_MARKS):
        return 'ошибка API'
    if row.get('judge_saw_report') is False:
        return 'судья не видел отчёт роли (выпал из окна следа)'
    if 'role' not in row:
        return 'нет транскриптов'
    if not row['role'].get('agents'):
        return 'нет транскрипта роли'
    return None


def comparable_value(meta, key):
    if key == 'claude_version':
        value = (meta.get('eval') or {}).get('claudeVersion') or meta.get('claude_version')
    else:
        value = meta.get(key)
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def models_of(rows):
    out = set()
    for r in rows:
        out.update((r.get('role') or {}).get('models', {}).keys())
    return sorted(out)


def spread(values):
    vals = [v for v in values if v is not None]
    if not vals:
        return None
    return median(vals), min(vals), max(vals), len(vals)


def fmt_num(v):
    if v is None:
        return '—'
    if isinstance(v, float) and not v.is_integer() and abs(v) < 1000:
        return '%.1f' % v
    return '{:,}'.format(int(round(v))).replace(',', ' ')


def role_file_sha(meta):
    role = meta.get('role')
    if not role:
        return None
    return (meta.get('agents_sha') or {}).get(role.split(':')[-1] + '.md')


def fmt_spread(s):
    return '—' if s is None else '%s (%s–%s)' % (fmt_num(s[0]), fmt_num(s[1]), fmt_num(s[2]))


def compare_cost(sa, sb):
    if sa is None or sb is None:
        return '—', None
    delta = '%+.0f%%' % ((sb[0] - sa[0]) * 100.0 / sa[0]) if sa[0] else ('0%' if sb[0] == sa[0] else 'н/д')
    if min(sa[3], sb[3]) < MIN_RUNS:
        return delta + ' (мало прогонов)', 'few'
    if sb[2] < sa[1]:
        return delta + ' ↓', 'down'
    if sb[1] > sa[2]:
        return delta + ' ↑', 'up'
    return delta + ' ≈', 'same'


def main():
    ap = argparse.ArgumentParser(description='Сводка A/B по запускам стенда ролей')
    ap.add_argument('--a', nargs='+', required=True)
    ap.add_argument('--b', nargs='+', required=True)
    ap.add_argument('--name-a', default='A')
    ap.add_argument('--name-b', default='B')
    ap.add_argument('--md')
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()

    run_module = load_run_module()
    sides = {'A': [load_launch(p, run_module) for p in a.a], 'B': [load_launch(p, run_module) for p in a.b]}
    names = {'A': a.name_a, 'B': a.name_b}
    launches = sides['A'] + sides['B']
    lines = ['# A/B: %s против %s' % (names['A'], names['B']), '']
    for s in ('A', 'B'):
        for L in sides[s]:
            m = L['meta']
            lines.append('- %s: `%s` — плагин `%s` (дерево %s, файл роли %s), кейсы %s, усилие %s, %s' % (
                names[s], os.path.basename(os.path.normpath(L['path'])), m.get('plugin_source'),
                (m.get('plugin_sha') or '')[:12], (role_file_sha(m) or 'н/д')[:12], (m.get('evals_sha') or '')[:12],
                m.get('effort'), m.get('claude_version')))

    warnings = []
    for s in ('A', 'B'):
        if len({role_file_sha(L['meta']) for L in sides[s]}) > 1:
            warnings.append('у стороны %s текст роли различается между запусками' % names[s])
    if len({L['meta'].get('evals_sha') for L in launches}) > 1:
        msg = 'кейсы различаются (evals_sha): сравнивать нельзя'
        if not a.force:
            sys.stderr.write('ОТКАЗ: %s; --force — сравнить всё равно\n' % msg)
            return 2
        warnings.append(msg + ' — сравнено по --force')
    all_efforts = sorted({str(L['meta'].get('effort')) for L in launches})
    if len(all_efforts) > 1:
        msg = 'усилие различается: %s — решение по такой сводке не принимается' % ', '.join(all_efforts)
        if not a.force:
            sys.stderr.write('ОТКАЗ: %s; --force — сравнить всё равно\n' % msg)
            return 2
        warnings.append(msg + ' — сравнено по --force')
    for key, title in COMPARABLE:
        values = sorted({comparable_value(L['meta'], key) for L in launches})
        if len(values) > 1:
            warnings.append('%s различается: %s' % (title, ', '.join(values)))
    rows = {s: [r for L in sides[s] for r in L['rows']] for s in sides}
    ma, mb = models_of(rows['A']), models_of(rows['B'])
    if ma != mb:
        warnings.append('модель роли различается: %s — %s, %s — %s' % (names['A'], ma, names['B'], mb))
    if not rows['A'] or not rows['B']:
        sys.stderr.write('ОТКАЗ: у одной из сторон нет прогонов\n')
        return 2

    valid = {}
    lines += ['', '## Годность прогонов', '']
    for s in sides:
        bad = [(r, invalid_reason(r)) for r in rows[s] if invalid_reason(r)]
        valid[s] = [r for r in rows[s] if not invalid_reason(r)]
        lines.append('- %s: прогонов %d, годных %d%s' % (names[s], len(rows[s]), len(valid[s]), ''.join(
            '; негоден %s %s-%d — %s' % (r['case'], r['arm'], r['run'], why) for r, why in bad)))

    cases = []
    for s in sides:
        for r in rows[s]:
            if r['case'] not in cases:
                cases.append(r['case'])

    losses, gains, doubtful, missing = [], [], [], []
    lines += ['', '## Качество: доля прошедших прогонов по грейдерам', '',
              '| кейс | грейдер | %s | %s | итог |' % (names['A'], names['B']), '|---|---|---|---|---|']
    for case in cases:
        if not any(r['case'] == case for s in sides for r in valid[s]):
            missing.append(case)
            lines.append('| %s | все | 0 годных | 0 годных | нет данных |' % case)
            continue
        graders = []
        for s in sides:
            for r in valid[s]:
                if r['case'] == case:
                    for g in r['graders']:
                        if g != 'dispatch' and g not in graders:
                            graders.append(g)
        for g in sorted(graders):
            cnt = {}
            for s in sides:
                runs = [r for r in valid[s] if r['case'] == case]
                cnt[s] = (sum(1 for r in runs if r['graders'].get(g, {}).get('passed')), len(runs))
            ra = cnt['A'][0] / cnt['A'][1] if cnt['A'][1] else None
            rb = cnt['B'][0] / cnt['B'][1] if cnt['B'][1] else None
            item = '%s/%s %d/%d → %d/%d' % (case, g, cnt['A'][0], cnt['A'][1], cnt['B'][0], cnt['B'][1])
            if ra is None or rb is None:
                verdict = 'нет годных прогонов'
                losses.append('%s/%s: нет годных прогонов у одной из сторон' % (case, g))
            elif rb < ra:
                one_run = ra * cnt['B'][1] - cnt['B'][0] <= 1 + 1e-9
                verdict = 'ПОТЕРЯ? — прочитать отчёты' if one_run else 'ПОТЕРЯ'
                (doubtful if one_run else losses).append(item)
            elif rb > ra:
                one_run = cnt['B'][0] - ra * cnt['B'][1] <= 1 + 1e-9
                verdict = 'лучше? — прочитать отчёты' if one_run else 'лучше'
                (doubtful if one_run else gains).append(item)
            else:
                verdict = 'то же'
            lines.append('| %s | %s | %d/%d | %d/%d | %s |' % (case, g, cnt['A'][0], cnt['A'][1], cnt['B'][0], cnt['B'][1],
                                                             verdict))

    lines += ['', '## Цена: медиана по годным прогонам (мин–макс), Δ — %s против %s' % (names['B'], names['A']), '']
    decisive = {k: [] for k in DECISIVE}
    for case in cases + ['все кейсы']:
        lines += ['### ' + case, '', '| метрика | %s | %s | Δ |' % (names['A'], names['B']), '|---|---|---|---|']
        for title, get in COST:
            sp = {}
            for s in sides:
                if case == 'все кейсы':
                    per_case = [spread([get(r) for r in valid[s] if r['case'] == c]) for c in cases]
                    per_case = [p for p in per_case if p]
                    sp[s] = (sum(p[0] for p in per_case), sum(p[1] for p in per_case), sum(p[2] for p in per_case),
                             min(p[3] for p in per_case)) if per_case and len(per_case) == len(cases) else None
                else:
                    sp[s] = spread([get(r) for r in valid[s] if r['case'] == case])
            delta, direction = compare_cost(sp['A'], sp['B'])
            if case == 'все кейсы' and title in decisive:
                decisive[title].append(direction)
            lines.append('| %s | %s | %s | %s |' % (title, fmt_spread(sp['A']), fmt_spread(sp['B']), delta))
        lines.append('')

    lines += ['## Итог', '']
    if warnings:
        lines += ['- Предупреждения: ' + '; '.join(warnings)]
    if losses:
        lines.append('- Качество: ПОТЕРЯ — ' + '; '.join(losses))
    if gains:
        lines.append('- Качество: лучше — ' + '; '.join(gains))
    if doubtful:
        lines.append('- Качество под вопросом, разница в один прогон — прочитать отчёты: ' + '; '.join(doubtful))
    if missing:
        lines.append('- Качество: нет данных — ни одного годного прогона ни у одной стороны: ' + ', '.join(missing))
    if not losses and not gains and not doubtful and not missing:
        lines.append('- Качество: различий нет (все грейдеры всех кейсов — та же доля прошедших прогонов)')
    cheaper = [t for t, d in decisive.items() if d and d[0] == 'down']
    dearer = [t for t, d in decisive.items() if d and d[0] == 'up']
    few = [t for t, d in decisive.items() if d and d[0] == 'few']
    lines.append('- Цена (все кейсы, сумма медиан): меньше вне разброса — %s; больше вне разброса — %s%s' % (
        ', '.join(cheaper) or 'нет', ', '.join(dearer) or 'нет',
        '; не сравнивается, меньше %d годных прогонов кейса у стороны — %s' % (MIN_RUNS, ', '.join(few)) if few else ''))
    if missing:
        rule = 'решения нет: по кейсам %s нет годных прогонов — сравнение неполное' % ', '.join(missing)
    elif losses:
        rule = 'отбросить: потеря качества'
    elif cheaper or gains:
        rule = 'принять: качество не хуже, ' + ', '.join((['качество выше'] if gains else []) + (
            ['меньше: ' + ', '.join(cheaper)] if cheaper else []))
    elif few:
        rule = 'решения нет: мало годных прогонов для сравнения цены (меньше %d на кейс у стороны)' % MIN_RUNS
    else:
        rule = 'выигрыша нет: качество то же, цена в пределах разброса'
    if doubtful and not losses and not missing:
        rule = 'под вопросом: разница в один прогон — прочитать отчёты; если отчёты полны — %s' % rule
    if len(all_efforts) > 1:
        rule = 'УСИЛИЕ РАЗНОЕ (%s), сравнено по --force — для решения сводка не годится; по цифрам: %s' % (', '.join(all_efforts), rule)
    efforts = ', '.join('%s — %s' % (names[s], '/'.join(sorted({str(L['meta'].get('effort')) for L in sides[s]}))) for s in sides)
    lines.append('- По правилу метода (усилие: %s): %s. Решение — за сессией роли и владельцем, на усилии, на котором роль работает '
                 'в жизни; малая выборка — повод добавить прогоны.' % (efforts, rule))

    text = '\n'.join(lines) + '\n'
    if a.md:
        with open(a.md, 'w', encoding='utf-8') as f:
            f.write(text)
    sys.stdout.write(text)
    return 0


if __name__ == '__main__':
    sys.exit(main())

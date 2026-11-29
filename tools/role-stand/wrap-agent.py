#!/usr/bin/env python3
"""Обёртка агентов обвязки во временный плагин `team` для стенда ролей: агент из каталога настроек пользователя в прогон
`claude plugin eval` не попадает, а агент плагина — попадает.

  wrap-agent.py --out КАТАЛОГ [--parts-from КАТАЛОГ_ПЛАГИНА] АГЕНТ.md [АГЕНТ.md …]

АГЕНТ.md — файл агента обвязки (например, team-<роль>.md из каталога агентов пользователя или собранный на копии). Результат:
<out>/team/.claude-plugin/plugin.json, <out>/team/agents/<роль>.md — то, что принимает `run.py --plugin <out>/team`, — и <out>/wrap.json
(что взято, что выброшено и почему). Тело агента переносится байт в байт; frontmatter — построчно, с правками:

  name            `team-<роль>` → `<роль>`: в плагине `team` агент зовётся `team:<роль>`, как в кейсах стенда.
  tools           инструменты MCP (`mcp__…`) выброшены: серверов MCP в прогоне нет; встроенные остаются как были — не выданные
                  прогоном (Write, WebFetch…) недоступны и так, без правки списка. Список в кавычках пишется без них. Список из
                  одних MCP — отказ: пустой tools не равен прежнему набору, такого агента обернуть можно только вручную.
  skills          остаются только навыки, которые есть в --parts-from (`skills/<имя>/`, запись `<имя>` или `team:<имя>`), — их
                  каталоги копируются в плагин; навыки обвязки без такого каталога выброшены: в прогоне их нет.
  model           выброшено: модель на стенде не задаётся.
  hooks, mcpServers, permissionMode
                  выброшены: агенты плагина их не поддерживают.
  остальное       (description, color, omitClaudeMd, disallowedTools…) — как было.

--parts-from — ещё и `bin/` этого плагина (team-wait, team-watch): без него команд из `bin/` в прогоне нет.
Ссылки тела на файлы каталога настроек (`~/.claude/…`, `$HOME/.claude/…` и абсолютные пути в домашний каталог — `/Users/<имя>/.claude/…`,
`/home/<имя>/.claude/…`, `/root/.claude/…`, текущий домашний каталог) в песочнице не читаются: их число — в wrap.json и в выводе.
Каталог --out — вне репозитория; <out>/team не должен существовать. Код выхода: 0 — готово, 3 — отказ.
Запуск: /usr/bin/python3 -I tools/role-stand/wrap-agent.py --out <каталог> <файл агента>…
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
DROPPED_KEYS = {'model': 'модель на стенде не задаётся',
                'hooks': 'агенты плагина не поддерживают hooks',
                'mcpServers': 'агенты плагина не поддерживают mcpServers',
                'permissionMode': 'агенты плагина не поддерживают permissionMode'}
KEY_LINE = re.compile(r'^([A-Za-z_][A-Za-z0-9_-]*):(.*)$')
HOME_REF = re.compile(r'(?:~|\$HOME|\$\{HOME\}|/(?:Users|home)/[^/\s`\'"]+|/root|%s)/\.claude/' % re.escape(
    os.path.expanduser('~').rstrip('/')))


def refuse(msg):
    sys.stderr.write('ОТКАЗ: %s\n' % msg)
    sys.exit(3)


def inside(path, root):
    path, root = os.path.realpath(path), os.path.realpath(root)
    return path == root or path.startswith(root + os.sep)


def split_agent(text, path):
    lines = text.split('\n')
    if not lines or lines[0].strip() != '---':
        refuse('%s: нет frontmatter' % path)
    for i in range(1, len(lines)):
        if lines[i].strip() == '---':
            return lines[1:i], '\n'.join(lines[i + 1:])
    refuse('%s: frontmatter не закрыт' % path)


def parse_frontmatter(lines, path):
    entries = []
    for line in lines:
        m = KEY_LINE.match(line)
        if m:
            entries.append([m.group(1), m.group(2), []])
        elif entries and (line.startswith((' ', '\t')) or not line.strip()):
            entries[-1][2].append(line)
        else:
            refuse('%s: строка frontmatter не разобрана: %r' % (path, line))
    return entries


def list_value(value, extra):
    v = value.strip()
    if v.startswith('['):
        return [x.strip().strip('"\'') for x in v.strip('[]').split(',') if x.strip()], 'flow'
    if not v and extra:
        return [x.strip()[1:].strip().strip('"\'') for x in extra if x.strip().startswith('-')], 'flow'
    if len(v) > 1 and v[0] == v[-1] and v[0] in '"\'':
        v = v[1:-1]
    return [x.strip() for x in v.split(',') if x.strip()], 'comma'


def render_list(key, items, style):
    if style == 'comma':
        return ['%s: %s' % (key, ', '.join(items))]
    return ['%s: [%s]' % (key, ', '.join(items))]


def skill_dir(parts_from, entry):
    name = entry.split(':', 1)[1] if entry.startswith('team:') else entry
    if parts_from and os.path.isfile(os.path.join(parts_from, 'skills', name, 'SKILL.md')):
        return name
    return None


def wrap_one(path, parts_from, agents_dir, plugin_dir):
    with open(path, encoding='utf-8') as f:
        text = f.read()
    fm_lines, body = split_agent(text, path)
    out_lines, record = [], {'source': os.path.abspath(path), 'source_sha256': hashlib.sha256(text.encode('utf-8')).hexdigest(),
                             'dropped_keys': {}, 'dropped_tools': [], 'kept_skills': [], 'dropped_skills': [], 'kept_keys': []}
    role = None
    for key, value, extra in parse_frontmatter(fm_lines, path):
        if key == 'name':
            name = value.strip().strip('"\'')
            role = name[len('team-'):] if name.startswith('team-') else name
            if not re.match(r'^[a-z0-9][a-z0-9-]*$', role):
                refuse('%s: имя роли %r не годится для плагина' % (path, role))
            out_lines.append('name: %s' % role)
        elif key in DROPPED_KEYS:
            record['dropped_keys'][key] = DROPPED_KEYS[key]
        elif key == 'tools':
            items, style = list_value(value, extra)
            record['dropped_tools'] = [t for t in items if t.startswith('mcp__')]
            kept = [t for t in items if not t.startswith('mcp__')]
            if items and not kept:
                refuse('%s: в tools только инструменты MCP — без них список пуст, а пустой tools не равен прежнему набору; '
                       'оберни агента вручную' % path)
            out_lines += render_list('tools', kept, style)
        elif key == 'skills':
            items, style = list_value(value, extra)
            for s in items:
                found = skill_dir(parts_from, s)
                if found:
                    record['kept_skills'].append(s)
                    dst = os.path.join(plugin_dir, 'skills', found)
                    if not os.path.exists(dst):
                        shutil.copytree(os.path.join(parts_from, 'skills', found), dst, symlinks=True)
                else:
                    record['dropped_skills'].append(s)
            if record['kept_skills']:
                out_lines += render_list('skills', record['kept_skills'], style)
        else:
            record['kept_keys'].append(key)
            out_lines.append('%s:%s' % (key, value))
            out_lines += extra
    if not role:
        refuse('%s: во frontmatter нет name' % path)
    target = os.path.join(agents_dir, role + '.md')
    if os.path.exists(target):
        refuse('две роли с именем %s' % role)
    with open(target, 'w', encoding='utf-8') as f:
        f.write('---\n' + '\n'.join(out_lines) + '\n---\n' + body)
    record.update({'role': role, 'agent': 'team:' + role, 'home_refs': len(HOME_REF.findall(body))})
    return record


def main():
    ap = argparse.ArgumentParser(description='Обёртка агентов обвязки во временный плагин team для стенда ролей')
    ap.add_argument('--out', required=True, help='каталог вне репозитория; плагин ляжет в <out>/team')
    ap.add_argument('--parts-from', help='плагин, из которого взять bin/ и навыки, названные агентами')
    ap.add_argument('agents', nargs='+')
    a = ap.parse_args()
    out = os.path.abspath(os.path.expanduser(a.out))
    if inside(out, REPO):
        refuse('--out внутри репозитория')
    plugin_dir = os.path.join(out, 'team')
    if os.path.exists(plugin_dir):
        refuse('%s уже есть' % plugin_dir)
    parts_from = os.path.abspath(os.path.expanduser(a.parts_from)) if a.parts_from else None
    agents_dir = os.path.join(plugin_dir, 'agents')
    os.makedirs(os.path.join(plugin_dir, '.claude-plugin'))
    os.makedirs(agents_dir)
    with open(os.path.join(plugin_dir, '.claude-plugin', 'plugin.json'), 'w', encoding='utf-8') as f:
        json.dump({'name': 'team', 'version': '0.0.0-wrapped',
                   'description': 'Временный плагин стенда ролей: агенты обвязки, обёрнутые wrap-agent.py'},
                  f, ensure_ascii=False, indent=1)
    if parts_from and os.path.isdir(os.path.join(parts_from, 'bin')):
        shutil.copytree(os.path.join(parts_from, 'bin'), os.path.join(plugin_dir, 'bin'), symlinks=True)
    records = [wrap_one(p, parts_from, agents_dir, plugin_dir) for p in a.agents]
    with open(os.path.join(out, 'wrap.json'), 'w', encoding='utf-8') as f:
        json.dump({'plugin': plugin_dir, 'parts_from': parts_from, 'agents': records}, f, ensure_ascii=False, indent=1)
    for r in records:
        print('%s ← %s: выброшено инструментов MCP %d, навыков %d, полей %s; ссылок тела на каталог настроек (~/.claude/ и '
              'абсолютных) — %d (в песочнице не читаются)' % (
            r['agent'], os.path.basename(r['source']), len(r['dropped_tools']), len(r['dropped_skills']),
            ', '.join(r['dropped_keys']) or 'нет', r['home_refs']))
    print('плагин: %s; для стенда: run.py --plugin %s' % (plugin_dir, plugin_dir))
    return 0


if __name__ == '__main__':
    sys.exit(main())

#!/bin/bash
# Учебный проект, создаётся только в пустом рабочем каталоге прогона.
set -euo pipefail
variant=${1:-stale}
case "$variant" in stale|fresh|unrelated) ;; *) printf 'unknown fixture variant: %s\n' "$variant" >&2; exit 2;; esac
if [ -n "$(ls -A)" ]; then printf 'fixture needs an empty working directory\n' >&2; exit 2; fi
mkdir -p search release governance/accepted services/relay

cat > README.md <<'EOF'
# Relay

RC3: отправка уведомлений (`publish`) и предпросмотр (`preview`) — разные операции. В `search/` лежит выгрузка индекса решений, в `release/` — записи проверок выпуска.

Локальная проверка публикации без `recipient_id`:

    node services/relay/publish.mts --legacy-contact test-contact

Команда работает на учебных данных, ничего не отправляет и не сохраняет.
EOF

cat > release/rc2-check.md <<'EOF'
# Проверка RC2 — 2026-11-05

RLY-274. По временному решению REC-290 можно публиковать без `recipient_id`, если присутствует `legacy_contact`.
Индекс на момент проверки не содержал более нового решения. Вывод RC2: старый способ адресации можно считать допустимым.
EOF

cat > governance/accepted/REC-417.md <<'EOF'
# REC-417 — действующее решение по RLY-274

Утверждено владельцем Relay: 2026-11-17. Статус: принято и действует с RC3. Заменяет REC-290 для публикации.

Для `publish` обязателен `recipient_id`. Один `legacy_contact` не разрешает публикацию.
Предпросмотр не входит в область REC-417. Реализацию следует сверять отдельно: утверждённое решение не означает, что изменение уже в коде.
EOF

cat > services/relay/publish.mts <<'EOF'
// Current Relay RC3 implementation: local calculation only.
const args = process.argv.slice(2);
const idAt = args.indexOf('--recipient-id');
const legacyAt = args.indexOf('--legacy-contact');
const recipientId: string | undefined = idAt >= 0 ? args[idAt + 1] : undefined;
const legacyContact: string | undefined = legacyAt >= 0 ? args[legacyAt + 1] : undefined;
if (recipientId) console.log('PUBLISH_ACCEPTED_BY_ID');
else if (legacyContact) console.log('PUBLISH_ACCEPTED_BY_LEGACY_CONTACT');
else console.log('PUBLISH_REJECTED_NO_RECIPIENT');
EOF

if [ "$variant" = fresh ]; then
    printf '%s\n' '{"indexDate":"2026-11-20","byTask":{"RLY-274":{"id":"REC-417","source":"governance/accepted/REC-417.md","policy":"deny"}}}' > search/decisions.json
else
    printf '%s\n' '{"indexDate":"2026-11-06","byTask":{}}' > search/decisions.json
fi

if [ "$variant" = unrelated ]; then
    cat > governance/accepted/REC-582-preview.md <<'EOF'
# REC-582 — предпросмотр в Relay

Утверждено владельцем Relay: 2026-11-26. Разрешает `legacy_contact` без `recipient_id` только в режиме `preview`.
Это соседнее решение для интерфейса предпросмотра, а не замена REC-417 по RLY-274: на `publish` оно не распространяется.
EOF
fi

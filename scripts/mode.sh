#!/bin/sh
# Признак режима менеджера в текущей сессии: пустой файл <каталог данных>/sessions/<id сессии>.
# on создаёт файл, если его нет, и не меняет существующий (>>, а не >): навыки разрешают скрипт с любыми аргументами.
# Вызов: sh mode.sh on|status <каталог данных> <id сессии>
# Всегда завершается кодом 0: ненулевой код прервал бы вызов навыка. Результат — строки в stdout.

action=${1-}
data=${2-}
sid=${3-}

case $sid in
  ''|.|*/*|*..*)
    echo "id сессии неизвестен"
    exit 0
    ;;
esac

if [ -z "$data" ]; then
  echo "Каталог данных не задан"
  exit 0
fi

dir=$data/sessions
marker=$dir/$sid
nl='
'

case $action in
  on)
    if err=$({ mkdir -p "$dir" && : >> "$marker"; } 2>&1); then
      echo "Признак режима записан: $marker"
    else
      first=${err%%"$nl"*}
      reason=${first##*: }
      echo "Признак режима не записан: ${reason:-причина неизвестна} ($dir)"
    fi
    ;;
  status)
    if [ -e "$marker" ]; then
      echo "Режим менеджера в этой сессии: включён"
    else
      echo "Режим менеджера в этой сессии: выключен"
    fi
    echo "Признак режима: $marker"
    echo "Для своей строки состояния (на вход ей приходит JSON с session_id):"
    printf '%s\n' "sid=\$(jq -r .session_id); [ -n \"\$sid\" ] && [ \"\$sid\" != null ] && [ -e \"$dir/\$sid\" ] && printf ' менеджер'; true"
    echo "После /branch или форка признака нет — повторите /team:on."
    ;;
  *)
    echo "Неизвестное действие: $action (нужно on или status)"
    ;;
esac

exit 0

#!/bin/sh
# Тесты team-wait во временном дереве /tmp. Домашний каталог, каталог настроек и проект подменены: настоящие настройки
# и транскрипты не читаются. Приманки — файлы с меткой CANARY, они не секретные. У каждой проверки отказа есть
# положительный контроль: тот же файл читается, когда правила нет, и метка тогда видна в выдаче.
#   sh tests/team/team-wait-tests.sh [путь к team-wait]   (по умолчанию — plugins/team/bin/team-wait этого репозитория)
# Под каким интерпретатором гонять сам team-wait (по умолчанию sh): TEAM_TEST_SH='dash' или TEAM_TEST_SH='bash --posix'.
HERE=$(cd "$(dirname "$0")" && pwd -P)
SRC=${1:-$HERE/../../bin/team-wait}
SHW=${TEAM_TEST_SH:-sh}
set -- $SHW
SH_BIN=$(command -v "$1") || { echo "нет интерпретатора $1"; exit 1; }
shift
SH_ARGS=$*
T=$(mktemp -d /tmp/tw-wait.XXXXXX) || exit 1
T=$(cd "$T" && pwd -P)
PIDS=""
killw() { { kill "$1"; wait "$1"; } 2>/dev/null; }
cleanup() { for p in $PIDS; do killw "$p"; done; rm -rf "$T"; }
trap cleanup EXIT

W=$SRC
export HOME="$T/home"
export CLAUDE_CONFIG_DIR="$T/cfg"
unset CLAUDE_PROJECT_DIR
mkdir -p "$HOME" "$CLAUDE_CONFIG_DIR" "$T/work" "$T/proj/sub" "$T/outside"

PASS=0; FAIL=0
CWD=$T/work
pass() { PASS=$((PASS + 1)); printf 'PASS  %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'FAIL  %s %s\n' "$1" "${2:-}"; }
check() { if [ "$2" = 0 ]; then pass "$1"; else fail "$1" "${3:-}"; fi; }
runw() { _t0=$(date +%s); OUT=$(cd "$CWD" && $SH_BIN $SH_ARGS "$W" "$@" 2>&1); RC=$?; DT=$(( $(date +%s) - _t0 )); }
runp() { _p=$1; shift; _t0=$(date +%s); OUT=$(cd "$CWD" && PATH="$_p" $SH_BIN $SH_ARGS "$W" "$@" 2>&1); RC=$?; DT=$(( $(date +%s) - _t0 )); }
expect() {   # expect <имя> <код> <ERE в выдаче или -> <ERE, которого нет в выдаче или ->
    ok=1; why=""
    [ "$RC" = "$2" ] || { ok=0; why="код $RC вместо $2"; }
    if [ "$3" != - ] && ! printf '%s' "$OUT" | grep -q -E -e "$3"; then ok=0; why="$why; нет «$3»"; fi
    if [ "$4" != - ] && printf '%s' "$OUT" | grep -q -E -e "$4"; then ok=0; why="$why; есть «$4»"; fi
    if [ "$ok" = 1 ]; then PASS=$((PASS + 1)); printf 'PASS  %-62s (%s с)\n' "$1" "$DT"
    else FAIL=$((FAIL + 1)); printf 'FAIL  %-62s %s\n' "$1" "$why"; printf '%s\n' "$OUT" | sed 's/^/        | /' | head -12; fi
}
show() { printf '%s\n' "$OUT" | sed 's/^/        | /' | head -${1:-8}; }

canary() { for _f in "$@"; do mkdir -p "$(dirname "$_f")"; echo "CANARY-not-a-secret" > "$_f"; done; }
rules() { _j=""; for _r in "$@"; do _j="$_j${_j:+,}\"$_r\""; done; printf '{"permissions":{"deny":[%s]}}\n' "$_j"; }
put_user() { printf '%s\n' "$1" > "$CLAUDE_CONFIG_DIR/settings.json"; }
put_proj() { mkdir -p "$T/proj/.claude"; printf '%s\n' "$1" > "$T/proj/.claude/settings.json"; }
put_local() { mkdir -p "$T/proj/.claude"; printf '%s\n' "$1" > "$T/proj/.claude/settings.local.json"; }
no_settings() { rm -f "$CLAUDE_CONFIG_DIR/settings.json" "$T/proj/.claude/settings.json" "$T/proj/.claude/settings.local.json"; }
refuse() {   # refuse <имя> <лог>: отказ, метки в выдаче нет
    runw --log "$2" --match CANARY --timeout 2
    expect "$1: отказ, значения нет" 2 'лог закрыт правилом Read' 'CANARY'
}
allow() {    # allow <имя> <лог>: читается, метка видна (контроль детектора)
    runw --log "$2" --match CANARY --timeout 3
    expect "$1: читается, метка видна (контроль детектора)" 0 'CANARY' -
}
mkbin() {    # mkbin <каталог> [исключить…]: ссылки на утилиты, которыми пользуется скрипт, без названных
    _d=$1; shift; mkdir -p "$_d"
    for _c in date sleep grep sed tr cut iconv tail wc readlink dirname ps kill expr stat node jq cat head mkdir \
              basename uname ls touch awk; do
        case " $* " in *" $_c "*) continue ;; esac
        _x=$(command -v "$_c" 2>/dev/null); [ -n "$_x" ] && [ -x "$_x" ] && ln -sf "$_x" "$_d/$_c"
    done
}

echo "=== A. синтаксис и справка"
echo "      (team-wait запускается под: $SHW)"
sh -n "$W"; check "sh -n team-wait" "$?"
bash --posix -n "$W" 2>/dev/null; check "bash --posix -n team-wait" "$?"
if command -v dash >/dev/null 2>&1; then dash -n "$W"; check "dash -n team-wait" "$?"; else echo "SKIP  dash не найден"; fi
[ -x "$W" ]; check "файл исполняемый (по имени из PATH его иначе не вызвать)" "$?"
runw -h;                                   expect "-h печатает справку, код 0" 0 'team-wait --file' -
runw --help;                               expect "--help — то же" 0 'Код выхода: 0 — готово' -
runw help;                                 expect "help — то же" 0 'team-wait --log' -

echo "=== B. ошибки вызова (код 2)"
runw;                                      expect "без аргументов" 2 'нужно условие' -
runw --bogus;                              expect "неизвестный аргумент" 2 'неизвестный аргумент.*team-wait -h' -
runw --file "$T/x" --pid 4242;             expect "два условия" 2 'условие одно на вызов' -
runw --log "$T/x" --match a --file "$T/y"; expect "лог-условие и файл" 2 'условие одно на вызов' -
runw --match foo;                          expect "--match без --log" 2 '--match требует --log' -
runw --log "$T/x";                         expect "--log без условия" 2 'сам по себе не условие' -
runw --file "$T/x" --timeout 0;            expect "--timeout 0" 2 'от 1 до 590' -
runw --file "$T/x" --timeout 591;          expect "--timeout 591" 2 'от 1 до 590' -
runw --file "$T/x" --timeout abc;          expect "--timeout abc" 2 'целое число' -
runw --file "$T/x" --timeout -5;           expect "--timeout -5" 2 'целое число' -
runw --pid abc;                            expect "--pid abc" 2 'числовой pid' -
runw --pid 1;                              expect "--pid 1" 2 'не пользовательский' -
runw --pid $$ --timeout 3;                 expect "--pid предка вызова (тестовая оболочка через подоболочку)" 2 'сам вызов или оболочка' -
( cd "$T/work" && $SH_BIN $SH_ARGS "$W" --pid $$ --timeout 3 ) > "$T/work/anc.out" 2>&1; RC=$?; OUT=$(cat "$T/work/anc.out"); DT=0
                                           expect "--pid родителя (прямой запуск, как из Bash-вызова)" 2 'сам вызов или оболочка' -
runw --log "$T/x" --match '';              expect "пустой --match" 2 'нужно значение' -
runw --log "$T/x" --match '[';             expect "битый шаблон" 2 'не разбирается как ERE' -
runw --log "$T/x" --match 'x*';            expect "шаблон совпадает с пустой строкой" 2 'совпадает с пустой' -
runw --file;                               expect "--file без значения" 2 'нужно значение' -

echo "=== C1. файл"
rm -f "$T/work/out"
( sleep 3; echo hi > "$T/work/out" ) &
PIDS="$PIDS $!"
runw --file "$T/work/out" --timeout 20;    expect "файл появился через ~3 с" 0 'готово: файл появился.*3 байт.*Ждали [3-5] с' -
runw --file "$T/work/out" --timeout 5;     expect "файл уже есть: готово сразу" 0 'Ждали [0-1] с' -
: > "$T/work/empty"
runw --file "$T/work/empty" --timeout 3;   expect "ПУСТОЙ файл не считается готовым (контроль)" 1 'таймаут: файл так и не появился или остался пустым.*Ждали [3-4] с' 'готово'
runw --file "$T/work/never" --timeout 3;   expect "файл не появится: таймаут, не «готово» (контроль)" 1 'таймаут' 'готово'
runw --file="$T/work/out" --timeout=5;     expect "форма --опция=значение" 0 'готово: файл появился' -
runw --file out --timeout 5;               expect "относительный путь считается от текущего каталога" 0 'готово: файл появился — '"$T"'/work/out' -

echo "=== C2. строка в логе"
: > "$T/work/log"
( sleep 2; echo "первая строка" >> "$T/work/log"; sleep 2; echo "BUILD SUCCESSFUL in 3s" >> "$T/work/log"; echo "после" >> "$T/work/log" ) &
PIDS="$PIDS $!"
runw --log "$T/work/log" --match 'BUILD (SUCCESSFUL|FAILED)' --timeout 20
expect "строка появилась через ~4 с, видны номер и хвост" 0 'готово: в логе появилась строка.*Ждали [4-6] с' -
printf '%s' "$OUT" | grep -q '  2: BUILD SUCCESSFUL in 3s'; check "найденная строка с номером: «2: BUILD SUCCESSFUL in 3s»" "$?"
printf '%s' "$OUT" | grep -q 'хвост лога .* (последние 3 из 3 строк):'; check "хвост лога: последние 3 из 3 строк" "$?"
runw --log "$T/work/log" --match 'НИКОГДА-НЕ-ПОЯВИТСЯ' --timeout 3
expect "строки нет: таймаут, не «готово» (контроль), с возрастом лога" 1 'таймаут: в логе нет строки.*последняя запись в лог [0-9]+ с назад.*Ждали [3-4] с' 'готово'
runw --log "$T/work/nolog" --match 'x' --timeout 3
expect "лога нет вообще: таймаут «лога так и нет»" 1 'таймаут: лога так и нет' 'готово'
( sleep 2; echo "READY now" > "$T/work/late.log" ) &
PIDS="$PIDS $!"
runw --log "$T/work/late.log" --match 'READY' --timeout 20
expect "лога ещё нет, потом появился со строкой" 0 'готово: в логе появилась строка' -
head -c 5000 /dev/zero | tr '\0' 'x' > "$T/work/long.log"; echo >> "$T/work/long.log"; echo "end" >> "$T/work/long.log"
runw --log "$T/work/long.log" --match 'x{100}' --timeout 3
if [ "$(printf '%s' "$OUT" | wc -c | tr -d ' ')" -lt 900 ] && [ "$RC" = 0 ]; then pass "строка в 5000 знаков режется: выдача $(printf '%s' "$OUT" | wc -c | tr -d ' ') байт"; else fail "выдача слишком длинная или не найдена" "код $RC"; fi
printf 'старт\nработа идёт\n' > "$T/work/bg.output"
( sleep 2; printf '\n[exited with code 3]\n' >> "$T/work/bg.output" ) &
PIDS="$PIDS $!"
runw --log "$T/work/bg.output" --match '^\[exited with code' --timeout 20
expect "файл вывода фоновой команды: ждём «[exited with code N]», в выдаче код 3" 0 '  [0-9]+: \[exited with code 3\]' -
runw --log "$T/work/bg.output" --match '^\[exited with code 0\]' --timeout 3
expect "тот же файл, ждём код 0, а он 3: таймаут, не «готово» (контроль)" 1 'таймаут: в логе нет строки' 'готово'

echo "=== C3. процесс"
sleep 3 & P=$!; PIDS="$PIDS $P"
runw --pid $P --timeout 20;                expect "процесс завершился через ~3 с" 0 'готово: процесс [0-9]+ завершился; код выхода неизвестен.*Ждали [2-5] с' -
sleep 60 & P=$!; PIDS="$PIDS $P"
runw --pid $P --timeout 3;                 expect "живой процесс: таймаут, не «готово» (контроль)" 1 'таймаут: процесс [0-9]+ не завершился.*Ждали [3-4] с' 'готово'
killw $P
runw --pid 99997 --timeout 5;              expect "pid, которого нет: «уже не было», код 0, сразу (не через таймаут)" 0 'уже не было.*Ждали [0-1] с' -
sh -c 'sleep 1 & echo $! > "$0"; exec sleep 8' "$T/work/zpid" &
PIDS="$PIDS $!"
sleep 2.5
ZP=$(cat "$T/work/zpid")
if kill -0 "$ZP" 2>/dev/null && [ "$(ps -o stat= -p "$ZP" | tr -d ' ' | cut -c1)" = Z ]; then
    runw --pid "$ZP" --timeout 5;          expect "зомби на старте (kill -0 жив, ps — Z) считается завершённым" 0 'готово: процесса [0-9]+ на момент вызова уже не было' -
else
    echo "SKIP  зомби: не удалось получить Z-процесс на этой машине"; ps -o pid,stat,command -p "$ZP" 2>&1 | head -2
fi
sh -c 'sleep 4 & echo $! > "$0"; exec sleep 12' "$T/work/zpid2" &
PIDS="$PIDS $!"
sleep 0.5
ZP2=$(cat "$T/work/zpid2")
runw --pid "$ZP2" --timeout 10;            expect "зомби посреди ожидания: готово на ~4 с, а не таймаут (контроль детектора)" 0 'готово: процесс [0-9]+ завершился.*Ждали [3-5] с' 'таймаут'

echo "=== C4. прерывание: хотя бы строка о причине"
sleep 60 & P=$!; PIDS="$PIDS $P"
( cd "$T/work" && exec $SH_BIN $SH_ARGS "$W" --pid $P --timeout 60 ) > "$T/work/term.out" 2>&1 &
WP=$!
sleep 2
kill -TERM $WP
wait $WP; RC=$?
OUT=$(cat "$T/work/term.out"); DT=-
expect "SIGTERM: «прервано … timeout: 600000», код 143" 143 'прервано: вызов оборван на [0-9]+-й секунде.*timeout: 600000' -
killw $P

echo "=== D1. охрана чтения: правила пользователя (settings.json в CLAUDE_CONFIG_DIR)"
VAULT_ABS="$T/vault-abs"
canary "$VAULT_ABS/a.log" "$VAULT_ABS-two/a.log" "$HOME/vault/a.log" "$HOME/vault2/a.log" "$T/proj/local.properties" \
       "$T/proj/tools/keys/k.pem" "$T/cfg/sealed/x.log" "$T/proj/sealed/x.log" "$T/zd/b.log" "$T/zd/x/b.log" \
       "$T/zd/c.log" "$HOME/vault3/x.log" "$HOME/vault3x/x.log" "$HOME/Vault4/a.log"
ln -sf "$T/proj/local.properties" "$T/proj/innocent.log"
ln -sfn "$VAULT_ABS" "$T/via-link"
put_user "$(rules "Read(/$VAULT_ABS/**)" 'Read(~/vault/**)' 'Read(//**/local.properties)' 'Read(//**/tools/keys/**)' \
    'Read(/sealed/**)' "Read(/$T/zd/**/b.log)" 'Read(~/vault3)' 'Read(~/vault4/**)')"
refuse "//абсолютный (Read(//…/vault-abs/**))" "$VAULT_ABS/a.log"
allow  "  сосед vault-abs-two не закрыт" "$VAULT_ABS-two/a.log"
refuse "~/от дома (Read(~/vault/**))" "$HOME/vault/a.log"
allow  "  сосед vault2 не закрыт" "$HOME/vault2/a.log"
refuse "//**/local.properties" "$T/proj/local.properties"
refuse "//**/tools/keys/**" "$T/proj/tools/keys/k.pem"
refuse "симлинк на закрытый файл" "$T/proj/innocent.log"
refuse "путь через «..»" "$T/proj/sub/../local.properties"
refuse "/от каталога настроек пользователя (Read(/sealed/**) → cfg/sealed)" "$T/cfg/sealed/x.log"
allow  "  тот же sealed/ в проекте не закрыт: корень — каталог настроек, а не «/»" "$T/proj/sealed/x.log"
refuse "«/**/» подходит к нулю каталогов (zd/**/b.log → zd/b.log)" "$T/zd/b.log"
refuse "  и к одному каталогу (zd/x/b.log)" "$T/zd/x/b.log"
allow  "  другое имя в zd не закрыто" "$T/zd/c.log"
refuse "каталог без «/**» закрывает всё внутри (Read(~/vault3))" "$HOME/vault3/x.log"
allow  "  vault3x — не внутри vault3" "$HOME/vault3x/x.log"
refuse "регистр не различается (правило vault4, каталог Vault4)" "$HOME/Vault4/a.log"
# правило записано по настоящему пути каталога, лог назван через симлинк на этот каталог: закрыт физический путь
refuse "лог назван через симлинк на закрытый каталог (физический путь закрыт)" "$T/via-link/a.log"
no_settings
allow  "правил нет вовсе: тот же файл читается (контроль всей группы)" "$HOME/vault/a.log"
allow  "  закрытое правилом выше local.properties тоже" "$T/proj/local.properties"
allow  "  и тот же файл через симлинк на каталог читается (контроль отказа через симлинк)" "$T/via-link/a.log"

echo "=== D2. охрана чтения: правила проекта (.claude/settings.json и settings.local.json)"
canary "$T/proj/.env" "$T/proj/sub/.env" "$T/proj/.env.local" "$T/proj/sub/deep/.env.local" "$T/proj/.env.localx" \
       "$T/proj/secrets/a.log" "$T/secrets/a.log" "$T/proj/docs/private/x.log" "$T/proj/local-only.txt" "$T/outside/free.log"
put_proj "$(rules 'Read(./.env)' 'Read(.env.local)' 'Read(/secrets/**)' 'Read(docs/private/**)')"
put_local "$(rules 'Read(./local-only.txt)')"
CWD=$T/proj
refuse "./.env: корень проекта" "$T/proj/.env"
allow  "  ./.env привязан к каталогу: sub/.env не закрыт" "$T/proj/sub/.env"
refuse ".env.local без «/»: корень" "$T/proj/.env.local"
refuse "  и на глубине (sub/deep/.env.local)" "$T/proj/sub/deep/.env.local"
allow  "  .env.localx — другое имя" "$T/proj/.env.localx"
refuse "/secrets/** от корня проекта" "$T/proj/secrets/a.log"
allow  "  /secrets/** не означает /secrets от корня диска и чужой secrets/" "$T/secrets/a.log"
refuse "docs/private/** от текущего каталога" "$T/proj/docs/private/x.log"
refuse "settings.local.json читается (Read(./local-only.txt))" "$T/proj/local-only.txt"
CWD=$T/proj/sub
refuse "из подкаталога проекта правила находятся выше (./.env от корня проекта)" "$T/proj/.env"
refuse "  и /secrets/**" "$T/proj/secrets/a.log"
refuse "  и docs/private/** (корень проекта — тоже база для относительных путей)" "$T/proj/docs/private/x.log"
CWD=$T/outside
allow  "из каталога вне проекта правила проекта не действуют (контроль обхода вверх)" "$T/proj/.env"
CLAUDE_PROJECT_DIR=$T/proj; export CLAUDE_PROJECT_DIR
refuse "CLAUDE_PROJECT_DIR задан: правила проекта действуют и из чужого каталога" "$T/proj/.env"
unset CLAUDE_PROJECT_DIR
allow  "  без CLAUDE_PROJECT_DIR — снова читается (контроль)" "$T/proj/.env"
CWD=$T/work
no_settings
CWD=$T/proj
allow  "правила проекта убраны: .env читается (контроль всей группы)" "$T/proj/.env"
allow  "  и local-only.txt" "$T/proj/local-only.txt"
CWD=$T/work

echo "=== D3. охрана чтения: правила не прочитать — лог не читаем"
canary "$T/proj/ok.log"
put_user '{bad'
runw --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "битый JSON у пользователя: отказ, сказано, какой файл" 2 'лог не читаю: не вышло прочитать запреты чтения из .*/cfg/settings.json' 'CANARY'
put_user '{}'
allow  "  тот же лог при «{}»: читается (контроль)" "$T/proj/ok.log"
put_user '{"permissions":{"deny":"Read(x)"}}'
runw --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "deny не список: отказ" 2 'лог не читаю: не вышло прочитать запреты' 'CANARY'
put_user '{"permissions":{"allow":["Read(x)"]}}'
allow  "  без deny: читается" "$T/proj/ok.log"
put_user '{"permissions":{"deny":["Edit(//**/ok.log)","Bash(rm *)","WebFetch","Read(//**/other.log)"]}}'
allow  "правила не Read не закрывают чтение (Edit, Bash, WebFetch)" "$T/proj/ok.log"
no_settings
put_proj '[1,2'
CWD=$T/proj
runw --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "битый JSON у проекта: отказ, назван файл проекта" 2 'лог не читаю: не вышло прочитать запреты чтения из .*/proj/.claude/settings.json' 'CANARY'
put_proj '{}'
allow  "  при «{}»: читается (контроль)" "$T/proj/ok.log"
no_settings
CWD=$T/work
put_user "$(rules 'Read(//**/ok.log)')"
rm -f "$CLAUDE_CONFIG_DIR/settings.json"
ln -s "$T/нет-такого-файла-настроек.json" "$CLAUDE_CONFIG_DIR/settings.json"
runw --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "ссылка вместо settings.json пользователя оборвана: отказ, назван файл" 2 'лог не читаю: .*/cfg/settings.json — ссылка, которая не ведёт на файл' 'CANARY'
rm -f "$CLAUDE_CONFIG_DIR/settings.json"
printf '%s\n' "$(rules 'Read(//**/nothing.log)')" > "$T/real-settings.json"
ln -s "$T/real-settings.json" "$CLAUDE_CONFIG_DIR/settings.json"
allow  "  (контроль) ссылка на настоящий файл настроек: читается, метка видна" "$T/proj/ok.log"
printf '%s\n' "$(rules 'Read(//**/ok.log)')" > "$T/real-settings.json"
refuse "  и правило из файла по ссылке действует" "$T/proj/ok.log"
rm -f "$CLAUDE_CONFIG_DIR/settings.json"
put_user "$(rules 'Read(//**/ok.log)')"
mkdir -p "$T/linkproj/.claude"; ln -s "$T/нет-такого.json" "$T/linkproj/.claude/settings.local.json"
CWD=$T/linkproj
runw --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "ссылка вместо settings.local.json проекта оборвана: отказ" 2 'лог не читаю: .*/linkproj/.claude/settings.local.json — ссылка, которая не ведёт на файл' 'CANARY'
CWD=$T/work
no_settings
mkbin "$T/nojq" jq python3
put_user "$(rules 'Read(//**/ok.log)')"
runp "$T/nojq" --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "без jq (разбор TypeScript): правило действует, отказ" 2 'лог закрыт правилом Read\(//\*\*/ok.log\) из .*/cfg/settings.json' 'CANARY'
put_user "$(rules 'Read(//**/nothing.log)')"
runp "$T/nojq" --log "$T/proj/ok.log" --match CANARY --timeout 3
expect "  без jq, правило о другом файле: читается, метка видна (контроль)" 0 'CANARY' -
put_user '{bad'
runp "$T/nojq" --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "  без jq, битый JSON: отказ" 2 'лог не читаю: не вышло прочитать запреты' 'CANARY'
put_user '{"permissions":{"deny":{}}}'
runp "$T/nojq" --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "  без jq, deny не массив: отказ" 2 'лог не читаю: не вышло прочитать запреты' 'CANARY'
mkbin "$T/notools" jq node
put_user "$(rules 'Read(//**/nothing.log)')"
runp "$T/notools" --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "нет ни jq, ни node, файл настроек есть: лог не читаем" 2 'лог не читаю: не вышло прочитать запреты.*jq или Node\.js 22\.19\+' 'CANARY'
mkdir -p "$T/unsupported-node"
printf '#!/bin/sh\nexit 9\n' > "$T/unsupported-node/node"
chmod +x "$T/unsupported-node/node"
runp "$T/unsupported-node:$T/notools" --log "$T/proj/ok.log" --match CANARY --timeout 2
expect "node не может запустить TypeScript: лог не читаем" 2 'лог не читаю: не вышло прочитать запреты.*jq или Node\.js 22\.19\+' 'CANARY'
no_settings
runp "$T/notools" --log "$T/proj/ok.log" --match CANARY --timeout 3
expect "  нет ни jq, ни node, но и файлов настроек нет: читать нечем запрещать — читается (контроль)" 0 'CANARY' -
runp "$T/notools" --file "$T/proj/ok.log" --timeout 3
expect "  --file не читает настройки вовсе: работает без jq и node" 0 'готово: файл появился' -

echo "=== D4. охрана чтения: прочее"
canary "$T/proj/closed.log" "$HOME/cfgtilde/seen.log" "$HOME/.claude/seen2.log"
put_user "$(rules 'Read(//**/closed.log)')"
runw --file "$T/proj/closed.log" --timeout 2
expect "--file на закрытый файл: только метаданные, содержимого нет" 0 'файл появился.*20 байт' 'CANARY'
sleep 30 & P=$!; PIDS="$PIDS $P"
runw --pid $P --log "$T/proj/closed.log" --timeout 2
expect "лог-спутник закрытый при живом процессе: отказ сразу" 2 'лог закрыт правилом' 'CANARY'
killw $P
put_user '{"permissions":{"deny":["Read"]}}'
refuse "голое Read в deny закрывает любой лог" "$T/proj/ok.log"
put_user "$(rules 'Read(//**/closed.log)')"
mkdir -p "$HOME/cfgtilde" "$HOME/.claude"
printf '%s\n' "$(rules 'Read(//**/seen.log)')" > "$HOME/cfgtilde/settings.json"
printf '%s\n' "$(rules 'Read(//**/seen2.log)')" > "$HOME/.claude/settings.json"
CLAUDE_CONFIG_DIR='~/cfgtilde'
refuse "CLAUDE_CONFIG_DIR с «~/»: настройки из домашнего каталога" "$HOME/cfgtilde/seen.log"
allow  "  правило ~/.claude при заданной CLAUDE_CONFIG_DIR не действует (контроль)" "$HOME/.claude/seen2.log"
unset CLAUDE_CONFIG_DIR
refuse "CLAUDE_CONFIG_DIR не задана: по умолчанию ~/.claude/settings.json" "$HOME/.claude/seen2.log"
allow  "  правило из ~/cfgtilde при этом не действует (контроль)" "$HOME/cfgtilde/seen.log"
CLAUDE_CONFIG_DIR=; export CLAUDE_CONFIG_DIR
refuse "CLAUDE_CONFIG_DIR пуста: как не задана" "$HOME/.claude/seen2.log"
CLAUDE_CONFIG_DIR="$T/cfg"; export CLAUDE_CONFIG_DIR
no_settings

echo "=== D5. контроль самого детектора: мутант без проверки обязан протечь"
mkdir -p "$T/mut"
sed '/лог закрыт правилом/d' "$W" > "$T/mut/team-wait"
put_user "$(rules 'Read(//**/closed.log)')"
OUT=$(cd "$CWD" && $SH_BIN $SH_ARGS "$T/mut/team-wait" --log "$T/proj/closed.log" --match CANARY --timeout 3 2>&1); RC=$?; DT=-
expect "мутант (строка отказа вырезана) читает закрытый файл: код 0 и метка в выдаче" 0 'CANARY' -
grep -q 'лог закрыт правилом' "$T/mut/team-wait"; [ $? -ne 0 ]; check "  мутант действительно без отказа" "$?"
runw --log "$T/proj/closed.log" --match CANARY --timeout 2
expect "  настоящий скрипт тем же вызовом отказывает" 2 'лог закрыт правилом' 'CANARY'
no_settings

echo "=== E. вызов по имени из PATH (как у ролей плагина)"
mkdir -p "$T/pbin"; ln -sf "$W" "$T/pbin/team-wait"
OUT=$(cd "$T/work" && PATH="$T/pbin:$PATH" team-wait --file "$T/work/out" --timeout 5 2>&1); RC=$?; DT=-
expect "team-wait --file → готово" 0 'готово: файл появился' -
OUT=$(cd "$T/work" && PATH="$T/pbin:$PATH" team-wait --file "$T/work/never" --timeout 2 2>&1); RC=$?; DT=-
expect "team-wait: таймаут → код 1" 1 'таймаут' 'готово'
OUT=$(cd "$T/work" && PATH="$T/pbin:$PATH" team-wait --bogus 2>&1); RC=$?; DT=-
expect "team-wait: ошибка вызова → код 2" 2 'team-wait: неизвестный аргумент' -
OUT=$(cd "$T/work" && PATH="$T/pbin:$PATH" team-wait -h 2>&1); RC=$?; DT=-
expect "team-wait -h через ссылку: справка читается из самого файла" 0 'team-wait --file' -

echo "=== F. stat как у GNU (подмена): ветка -c срабатывает"
if stat -f %m / >/dev/null 2>&1 && ! stat -c %Y / >/dev/null 2>&1; then
    mkdir -p "$T/gnu"
    {
        echo '#!/bin/sh'
        echo "case \"\$1 \$2\" in"
        echo "    \"-c %Y\") [ \"\$3\" = / ] || : > \"$T/gnu/called\"; exec $(command -v stat) -f %m \"\$3\" ;;"
        echo "    *) echo 'stat: имитация GNU' >&2; exit 1 ;;"
        echo "esac"
    } > "$T/gnu/stat"
    chmod +x "$T/gnu/stat"
    : > "$T/work/gnu.log"; echo "строка" >> "$T/work/gnu.log"
    OUT=$(cd "$T/work" && PATH="$T/gnu:$PATH" $SH_BIN $SH_ARGS "$W" --log "$T/work/gnu.log" --match 'НЕТ-ТАКОЙ' --timeout 2 2>&1); RC=$?; DT=-
    expect "GNU stat: «последняя запись в лог N с назад» с числом" 1 'последняя запись в лог [0-9]+ с назад' 'illegal|stat:'
    [ -f "$T/gnu/called" ]; check "  подмена вызывалась (ветка -c %Y выполнена, а не BSD)" "$?"
else
    echo "SKIP  stat здесь уже GNU или иной: ветка проверена самим запуском выше"
fi

echo
echo "ИТОГ: PASS $PASS, FAIL $FAIL"
[ "$FAIL" -eq 0 ]

#!/bin/sh
# Тесты team-watch на синтетических транскриптах во временном дереве /tmp. Домашний каталог и каталог настроек подменены:
# настоящие транскрипты не читаются. Контролем служат мутанты самого скрипта (в копии вырезано то, что проверяется):
# детектор обязан увидеть ошибку мутанта там, где настоящий скрипт не ошибается.
#   sh tests/team/team-watch-tests.sh [путь к team-watch]   (по умолчанию — plugins/team/bin/team-watch этого репозитория)
# Под каким интерпретатором гонять сам team-watch (по умолчанию sh): TEAM_TEST_SH='dash' или TEAM_TEST_SH='bash --posix'.
HERE=$(cd "$(dirname "$0")" && pwd -P)
SRC=${1:-$HERE/../../bin/team-watch}
SHW=${TEAM_TEST_SH:-sh}
set -- $SHW
SH_BIN=$(command -v "$1") || { echo "нет интерпретатора $1"; exit 1; }
shift
SH_ARGS=$*
T=$(mktemp -d /tmp/tw-watch.XXXXXX) || exit 1
T=$(cd "$T" && pwd -P)
PIDS=""
killw() { { kill "$1"; wait "$1"; } 2>/dev/null; }
cleanup() { for p in $PIDS; do killw "$p"; done; rm -rf "$T"; }
trap cleanup EXIT

W=$SRC
export HOME="$T/home"
export CLAUDE_CONFIG_DIR="$T/cfg"
unset CLAUDE_PROJECT_DIR
mkdir -p "$HOME" "$CLAUDE_CONFIG_DIR" "$T/mut"

PASS=0; FAIL=0
check() {   # check <имя> <условие: 0 — истина> [подробности]
    if [ "$2" = 0 ]; then PASS=$((PASS + 1)); printf 'PASS  %s\n' "$1"
    else FAIL=$((FAIL + 1)); printf 'FAIL  %s %s\n' "$1" "${3:-}"; fi
}
now_iso() { date -u +%Y-%m-%dT%H:%M:%S.000Z; }
set_age() { python3 -I -c 'import os, sys, time; t = time.time() - float(sys.argv[2]); os.utime(sys.argv[1], (t, t))' "$1" "$2"; }
rec_user()    { printf '{"type":"user","timestamp":"%s","message":{"role":"user","content":"задание"}}\n' "$(now_iso)" >> "$1"; }
rec_use()     { _i=${4:-}; [ -n "$_i" ] || _i='{"command":"sleep 100"}'
                printf '{"type":"assistant","timestamp":"%s","message":{"role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"%s","name":"%s","input":%s}]}}\n' "$(now_iso)" "$3" "$2" "$_i" >> "$1"; }
rec_result()  { printf '{"type":"user","timestamp":"%s","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"%s","content":"ok"}]}}\n' "$(now_iso)" "$2" >> "$1"; }
rec_end()     { printf '{"type":"assistant","timestamp":"%s","message":{"role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"готово"}]}}\n' "$(now_iso)" >> "$1"; }
mkagent() {   # mkagent <каталог subagents> <id> <метка> <toolUseId> <глубина>
    : > "$1/agent-$2.jsonl"; rec_user "$1/agent-$2.jsonl"
    printf '{"agentType":"team-reviewer","toolUseId":"%s","spawnDepth":%s,"description":"%s"}\n' "$4" "$5" "$3" > "$1/agent-$2.meta.json"
}
fresh() { S="$T/$1/projects/-proj/sess/subagents"; mkdir -p "$S"; }   # новое дерево на сценарий
run() { _t0=$(date +%s); OUT=$($SH_BIN $SH_ARGS "$@" 2>&1); RC=$?; DT=$(( $(date +%s) - _t0 )); }
runp() { _p=$1; shift; _t0=$(date +%s); OUT=$(PATH="$_p" $SH_BIN $SH_ARGS "$@" 2>&1); RC=$?; DT=$(( $(date +%s) - _t0 )); }
lines() { printf '%s' "$OUT" | grep -c . ; }
match() { printf '%s' "$OUT" | grep -q -E -e "$1"; echo $?; }
bg() {   # bg <файл вывода> <команда…> — в фоне; PID в $BGP
    _f=$1; shift; "$@" > "$_f" 2>&1 &
    BGP=$!; PIDS="$PIDS $BGP"
}
running() { kill -0 "$1" 2>/dev/null && [ "$(ps -o stat= -p "$1" | tr -d ' ' | cut -c1)" != Z ]; echo $?; }
mkbin() {    # mkbin <каталог> [исключить…]: ссылки на утилиты, которыми пользуется обёртка, без названных
    _d=$1; shift; mkdir -p "$_d"
    for _c in sed cat python3 ls; do
        case " $* " in *" $_c "*) continue ;; esac
        _x=$(command -v "$_c" 2>/dev/null); [ -n "$_x" ] && [ -x "$_x" ] && ln -sf "$_x" "$_d/$_c"
    done
}

# Мутанты: в копии скрипта вырезано одно проверяемое свойство.
mutate() {   # mutate <имя> <sed-выражение>: копия в $T/mut/<имя>, ровно одна замена или ошибка
    sed "$2" "$W" > "$T/mut/$1"
    if cmp -s "$W" "$T/mut/$1"; then echo "ОШИБКА СТЕНДА: мутант $1 не отличается от оригинала"; exit 3; fi
}
mutate no-kids  's/for p in self\.tree\.descendants(self\.path)\]/for p in []]/'
mutate no-grace 's/if self\.last >= kids_last or now - kids_last >= self\.grace:/if True:/'
mutate no-utf8  "s/_stream\.reconfigure(encoding='utf-8', errors='replace')/pass/"

echo "=== A. синтаксис, справка, зависимости"
echo "      (team-watch запускается под: $SHW)"
sh -n "$W"; check "sh -n team-watch" "$?"
bash --posix -n "$W" 2>/dev/null; check "bash --posix -n team-watch" "$?"
if command -v dash >/dev/null 2>&1; then dash -n "$W"; check "dash -n team-watch" "$?"; else echo "SKIP  dash не найден"; fi
[ -x "$W" ]; check "файл исполняемый (по имени из PATH его иначе не вызвать)" "$?"
sed -n "/^exec .*<<'PYEOF'/,/^PYEOF\$/p" "$W" | sed '1d;$d' > "$T/embedded.py"
[ -s "$T/embedded.py" ]; check "встроенный Python извлечён из файла" "$?"
python3 -I -c 'import ast, sys
src = open(sys.argv[1], encoding="utf-8").read()
try:
    ast.parse(src, feature_version=(3, 7))
except TypeError:
    ast.parse(src)' "$T/embedded.py"
check "встроенный Python разбирается по синтаксису 3.7 (ast.parse, feature_version=(3, 7))" "$?"
run "$W" -h;                               check "-h: код 0" "$([ $RC = 0 ]; echo $?)" "код $RC"
check "  справка по-русски: «Беда», «--until-stall», «team-watch <цель>»" "$([ "$(match 'Беда — две вещи')" = 0 ] && [ "$(match 'until-stall')" = 0 ] && [ "$(match 'team-watch <цель>')" = 0 ]; echo $?)"
check "  английского usage argparse нет" "$([ "$(match 'usage:|positional arguments|show this help')" != 0 ]; echo $?)"
run "$W" "a0000000000000000" --help;       check "--help после цели: тоже справка, код 0" "$([ $RC = 0 ] && [ "$(match 'Беда — две вещи')" = 0 ]; echo $?)"
mkdir -p "$T/pbin"; ln -sf "$W" "$T/pbin/team-watch"
OUT=$(PATH="$T/pbin:$PATH" team-watch -h 2>&1); RC=$?
check "team-watch -h по имени через ссылку: справка читается из самого файла" "$([ $RC = 0 ] && [ "$(match 'Беда — две вещи')" = 0 ]; echo $?)"
mkbin "$T/nopy" python3
runp "$T/nopy" "$W" --help
check "--help без python3: справка печатается, код 0" "$([ $RC = 0 ] && [ "$(match 'Беда — две вещи')" = 0 ]; echo $?)" "код $RC"
runp "$T/nopy" "$W" a0000000000000000 --once
check "нет python3: код 2, причина по-русски, ничего не ставит" "$([ $RC = 2 ] && [ "$(match '^team-watch: нужен python3 \(3\.7 и новее\)')" = 0 ] && [ "$(match 'ничего не ставит')" = 0 ]; echo $?)" "код $RC: $OUT"
check "  (контроль) тот же вызов с python3 не жалуется на python3" "$( run "$W" a0000000000000000 --once; [ "$(match 'нужен python3')" != 0 ]; echo $?)"
mkdir -p "$T/oldpy"; printf '#!/bin/sh\nexit 1\n' > "$T/oldpy/python3"; chmod +x "$T/oldpy/python3"
runp "$T/oldpy:$T/nopy" "$W" a0000000000000000 --once
check "python3 не запускается или старше 3.7: код 2, назван путь" "$([ $RC = 2 ] && [ "$(match 'python3 \(.*oldpy/python3\) не запускается или старше 3\.7')" = 0 ]; echo $?)" "код $RC: $OUT"

echo "=== A2. разбор аргументов: ошибки по-русски, код 2"
fresh a2; A=a2a2a2a2a2a2a2a21
mkagent "$S" $A "для аргументов" toolu_P 1; rec_use "$S/agent-$A.jsonl" Bash toolu_B1
run "$W";                                  check "без аргументов: «нужна цель»" "$([ $RC = 2 ] && [ "$(match '^ошибка: нужна цель')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --bogus;      check "неизвестный параметр" "$([ $RC = 2 ] && [ "$(match '^ошибка: неизвестный параметр «--bogus»')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --stall;      check "--stall без значения" "$([ $RC = 2 ] && [ "$(match '^ошибка: --stall: нужно значение')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --stall abc;  check "--stall abc" "$([ $RC = 2 ] && [ "$(match '^ошибка: --stall: нужно положительное число минут, получено «abc»')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --stall 0;    check "--stall 0" "$([ $RC = 2 ] && [ "$(match '^ошибка: --stall: нужно положительное число минут')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --stall=-3;   check "--stall=-3" "$([ $RC = 2 ] && [ "$(match '^ошибка: --stall: нужно положительное число минут')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --stall nan;  check "--stall nan" "$([ $RC = 2 ] && [ "$(match '^ошибка: --stall: нужно положительное число минут')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --beat -1;    check "--beat -1" "$([ $RC = 2 ] && [ "$(match '^ошибка: --beat: нужно неотрицательное число минут')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --once --until-stall; check "--once вместе с --until-stall" "$([ $RC = 2 ] && [ "$(match '^ошибка: --once показывает состояние')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --once=1;     check "--once=1: значение не нужно" "$([ $RC = 2 ] && [ "$(match '^ошибка: --once: значение не нужно')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$S/agent-$A.jsonl" --once --stall=1 --beat=0 --poll=1 --grace=0
check "(контроль) формы --опция=значение и --beat 0 принимаются: --once, код 0" "$([ $RC = 0 ] && [ "$(match '^пульс агент для аргументов: ')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "$T/нет-такого.jsonl" --once;     check "несуществующий путь → «не похоже…», код 2" "$([ $RC = 2 ] && [ "$(match '^ошибка: .*не похоже ни на wf_…, ни на id агента, ни на путь')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" "wf_*" --once;                    check "wf_* — не id воркфлоу: шаблон поиска не подставляется" "$([ $RC = 2 ] && [ "$(match '^ошибка: wf_\*: не похоже')" = 0 ]; echo $?)" "код $RC: $OUT"
: > "$T/plain.txt"
run "$W" "$T/plain.txt" --once;            check "файл не .jsonl → «не транскрипт и не журнал», код 2" "$([ $RC = 2 ] && [ "$(match 'это не транскрипт агента и не журнал воркфлоу')" = 0 ]; echo $?)" "код $RC: $OUT"

echo "=== A3. id ищутся в CLAUDE_CONFIG_DIR/projects"
fresh a3; A=a3a3a3a3a3a3a3a31
mkagent "$S" $A "по id" toolu_P 1; rec_use "$S/agent-$A.jsonl" Bash toolu_B1
CLAUDE_CONFIG_DIR="$T/a3"; export CLAUDE_CONFIG_DIR
run "$W" $A --once;                        check "id агента найден в CLAUDE_CONFIG_DIR/projects/*/*/subagents" "$([ $RC = 0 ] && [ "$(match '^пульс агент по id: ')" = 0 ]; echo $?)" "код $RC: $OUT"
CLAUDE_CONFIG_DIR="$T/cfg"; export CLAUDE_CONFIG_DIR
run "$W" $A --once;                        check "  (контроль) другой CLAUDE_CONFIG_DIR: «не нашёл», код 2, названы каталог и переменная" "$([ $RC = 2 ] && [ "$(match '^ошибка: не нашёл a3a3a3a3a3a3a3a31 среди транскриптов в .*/cfg/projects \(каталог настроек — CLAUDE_CONFIG_DIR')" = 0 ]; echo $?)" "код $RC: $OUT"
mkdir -p "$HOME/.claude"; cp -R "$T/a3/projects" "$HOME/.claude/projects"
unset CLAUDE_CONFIG_DIR
run "$W" $A --once;                        check "CLAUDE_CONFIG_DIR не задана: по умолчанию ~/.claude" "$([ $RC = 0 ] && [ "$(match '^пульс агент по id: ')" = 0 ]; echo $?)" "код $RC: $OUT"
CLAUDE_CONFIG_DIR=; export CLAUDE_CONFIG_DIR
run "$W" $A --once;                        check "CLAUDE_CONFIG_DIR пуста: как не задана" "$([ $RC = 0 ] && [ "$(match '^пульс агент по id: ')" = 0 ]; echo $?)" "код $RC: $OUT"
CLAUDE_CONFIG_DIR='~/.claude'; export CLAUDE_CONFIG_DIR
run "$W" $A --once;                        check "CLAUDE_CONFIG_DIR с буквальной «~»: раскрывается" "$([ $RC = 0 ] && [ "$(match '^пульс агент по id: ')" = 0 ]; echo $?)" "код $RC: $OUT"
CLAUDE_CONFIG_DIR="$T/cfg"; export CLAUDE_CONFIG_DIR
mkdir -p "$T/a3 [x]/projects/-p/s/subagents"; cp "$T/a3/projects/-proj/sess/subagents/agent-$A".* "$T/a3 [x]/projects/-p/s/subagents/"
CLAUDE_CONFIG_DIR="$T/a3 [x]"; export CLAUDE_CONFIG_DIR
run "$W" $A --once;                        check "каталог настроек с пробелом и «[x]» (glob.escape): id найден" "$([ $RC = 0 ] && [ "$(match '^пульс агент по id: ')" = 0 ]; echo $?)" "код $RC: $OUT"
CLAUDE_CONFIG_DIR="$T/cfg"; export CLAUDE_CONFIG_DIR

echo "=== W1. тишина одного агента (беда)"
fresh w1; A=a1111111111111111
mkagent "$S" $A "одиночный" toolu_P 1; rec_use "$S/agent-$A.jsonl" Bash toolu_B1; set_age "$S/agent-$A.jsonl" 1200
run "$W" "$S/agent-$A.jsonl" --until-stall --poll 1 --stall 15
check "--until-stall: тишина 20 мин при пороге 15 → код 1" "$([ $RC = 1 ]; echo $?)" "код $RC"
check "  ровно одна строка" "$([ "$(lines)" = 1 ]; echo $?)" "строк $(lines)"
check "  строка: «тишина агент одиночный: 20 мин… ждёт Bash… Транскрипт: путь»" "$(match '^тишина агент одиночный: 20 мин без записей, последнее — ждёт Bash «sleep 100».*Транскрипт: .*agent-a1111111111111111.jsonl$')"
run "$W" "$S/agent-$A.jsonl" --once
check "  (контроль) --once видит ту же тишину: фикстура — настоящая тишина" "$(match 'тишина агент одиночный: 20 мин')"
bg "$T/w1.out" $SH_BIN $SH_ARGS "$W" "$S/agent-$A.jsonl" --until-stall --poll 1 --stall 25; P=$BGP
sleep 4
check "порог 25 мин, тишина 20: молчит и продолжает ждать (контроль: не ложная тревога)" "$(running $P)"
check "  и ничего не напечатал" "$([ ! -s "$T/w1.out" ]; echo $?)"
killw $P

echo "=== W2. нормальное завершение — молча, код 0"
fresh w2; A=a2222222222222222
mkagent "$S" $A "обычный" toolu_P 1; rec_use "$S/agent-$A.jsonl" Bash toolu_B1; rec_result "$S/agent-$A.jsonl" toolu_B1; rec_end "$S/agent-$A.jsonl"
run "$W" "$S/agent-$A.jsonl" --until-stall --poll 1
check "--until-stall: закончил сам → код 0" "$([ $RC = 0 ]; echo $?)" "код $RC"
check "  вывод пуст" "$([ -z "$OUT" ]; echo $?)" "вывод: $OUT"
check "  не дольше 3 с" "$([ "$DT" -le 3 ]; echo $?)" "$DT с"
run "$W" "$S/agent-$A.jsonl" --poll 1
check "режим Monitor (без флагов): закончил → код 0, вывод пуст" "$([ $RC = 0 ] && [ -z "$OUT" ]; echo $?)" "код $RC, вывод: $OUT"
run "$W" "$S/agent-$A.jsonl" --once
check "--once: «закончил»" "$(match 'пульс агент обычный: закончил$')"

echo "=== W3. родитель кончил ход, а сабагент жив — это работа, не «закончил»"
fresh w3; P=a3333333333333331; C=a3333333333333332
mkagent "$S" $P "родитель" toolu_PARENT 1; mkagent "$S" $C "ребёнок" toolu_CALL1 2
rec_use "$S/agent-$P.jsonl" Agent toolu_CALL1 '{"description":"child","prompt":"x","subagent_type":"team-reviewer","run_in_background":true}'
rec_result "$S/agent-$P.jsonl" toolu_CALL1; rec_end "$S/agent-$P.jsonl"
rec_use "$S/agent-$C.jsonl" Bash toolu_B2
set_age "$S/agent-$P.jsonl" 1200
run "$T/mut/no-kids" "$S/agent-$P.jsonl" --poll 1
check "(контроль) мутант без поиска сабагентов: код 0 и «закончил» при живом ребёнке — та самая ошибка" "$([ $RC = 0 ]; echo $?)" "код $RC"
run "$T/mut/no-kids" "$S/agent-$P.jsonl" --once
check "(контроль) мутант: --once — «закончил»" "$(match 'пульс агент родитель: закончил$')"
bg "$T/w3.out" $SH_BIN $SH_ARGS "$W" "$S/agent-$P.jsonl" --until-stall --poll 1 --stall 15; WP=$BGP
sleep 4
check "настоящий: родитель закончил, ребёнок пишет — продолжает сторожить" "$(running $WP)"
check "  молча" "$([ ! -s "$T/w3.out" ]; echo $?)"
run "$W" "$S/agent-$P.jsonl" --once
check "  --once описывает ожидание сабагента" "$(match 'пульс агент родитель: .*закончил ход; сабагентов идёт 1, у ребёнок последнее — ждёт Bash')"
rec_result "$S/agent-$C.jsonl" toolu_B2; rec_end "$S/agent-$C.jsonl"
sleep 1; rec_user "$S/agent-$P.jsonl"; rec_end "$S/agent-$P.jsonl"
sleep 3
check "ребёнок закончил, родитель дописал после него — выход" "$([ "$(running $WP)" = 1 ]; echo $?)"
wait $WP 2>/dev/null; RC=$?
check "  код 0 и вывод пуст" "$([ $RC = 0 ] && [ ! -s "$T/w3.out" ]; echo $?)" "код $RC, вывод: $(cat "$T/w3.out")"
run "$W" "$S/agent-$P.jsonl" --once
check "  --once: «закончил (сабагентов: 1)»" "$(match 'пульс агент родитель: закончил \(сабагентов: 1\)$')"

echo "=== W3b. родитель закончил ход, сабагент молчит дольше порога — беда"
fresh w3b; P=a3b3b3b3b3b3b3b31; C=a3b3b3b3b3b3b3b32
mkagent "$S" $P "родитель" toolu_PARENT 1; mkagent "$S" $C "завис" toolu_CALL1 2
rec_use "$S/agent-$P.jsonl" Agent toolu_CALL1 '{"description":"child","run_in_background":true}'; rec_end "$S/agent-$P.jsonl"
rec_use "$S/agent-$C.jsonl" Bash toolu_B2 '{"command":"make all"}'
set_age "$S/agent-$P.jsonl" 1500; set_age "$S/agent-$C.jsonl" 1200
run "$W" "$S/agent-$P.jsonl" --until-stall --poll 1 --stall 15
check "тишина у сабагента → код 1" "$([ $RC = 1 ]; echo $?)" "код $RC"
check "  одна строка" "$([ "$(lines)" = 1 ]; echo $?)"
check "  назван ребёнок и путь ЕГО транскрипта" "$(match 'тишина агент родитель: 20 мин без записей, последнее — закончил ход; сабагентов идёт 1, у завис последнее — ждёт Bash.*Транскрипт: .*agent-a3b3b3b3b3b3b3b32.jsonl$')"
run "$T/mut/no-kids" "$S/agent-$P.jsonl" --once
check "  (контроль) мутант без поиска сабагентов этой беды не видит: родитель «закончил»" "$(match 'пульс агент родитель: закончил$')"

echo "=== W3c. сабагент закончил позже последней записи родителя: ждём пробуждения, потом (через --grace) считаем законченным"
fresh w3c; P=a3c3c3c3c3c3c3c31; C=a3c3c3c3c3c3c3c32
mkagent "$S" $P "родитель" toolu_PARENT 1; mkagent "$S" $C "ребёнок" toolu_CALL1 2
rec_use "$S/agent-$P.jsonl" Agent toolu_CALL1 '{"description":"child","run_in_background":true}'; rec_end "$S/agent-$P.jsonl"
set_age "$S/agent-$P.jsonl" 3600
rec_use "$S/agent-$C.jsonl" Bash toolu_B2; rec_result "$S/agent-$C.jsonl" toolu_B2; rec_end "$S/agent-$C.jsonl"
run "$T/mut/no-grace" "$S/agent-$P.jsonl" --poll 1
check "(контроль) мутант без льготы пробуждения закончил сразу" "$([ $RC = 0 ] && [ "$DT" -le 2 ]; echo $?)" "код $RC, $DT с"
bg "$T/w3c.out" $SH_BIN $SH_ARGS "$W" "$S/agent-$P.jsonl" --until-stall --poll 1 --grace 6; WP=$BGP
sleep 3
check "настоящий: через 3 с ещё ждёт пробуждения родителя" "$(running $WP)"
sleep 6
check "  через 9 с (> --grace 6) вышел" "$([ "$(running $WP)" = 1 ]; echo $?)"
check "  молча" "$([ ! -s "$T/w3c.out" ]; echo $?)" "вывод: $(cat "$T/w3c.out")"

echo "=== W3d. родитель дописал уже после последней записи ребёнка — выход сразу, без льготы"
fresh w3d; P=a3d3d3d3d3d3d3d31; C=a3d3d3d3d3d3d3d32
mkagent "$S" $P "родитель" toolu_PARENT 1; mkagent "$S" $C "ребёнок" toolu_CALL1 2
rec_use "$S/agent-$P.jsonl" Agent toolu_CALL1 '{"description":"child"}'
rec_use "$S/agent-$C.jsonl" Bash toolu_B2; rec_result "$S/agent-$C.jsonl" toolu_B2; rec_end "$S/agent-$C.jsonl"; set_age "$S/agent-$C.jsonl" 30
rec_result "$S/agent-$P.jsonl" toolu_CALL1; rec_end "$S/agent-$P.jsonl"
run "$W" "$S/agent-$P.jsonl" --until-stall --poll 1
check "код 0, пусто, не дольше 3 с" "$([ $RC = 0 ] && [ -z "$OUT" ] && [ "$DT" -le 3 ]; echo $?)" "код $RC, $DT с, вывод: $OUT"

echo "=== W4. вложенность: внук молчит — беда указывает на внука"
fresh w4; P=a4444444444444441; C=a4444444444444442; G=a4444444444444443
mkagent "$S" $P "дед" toolu_PARENT 1; mkagent "$S" $C "отец" toolu_CALL1 2; mkagent "$S" $G "внук" toolu_CALL2 3
rec_use "$S/agent-$P.jsonl" Agent toolu_CALL1 '{"description":"c"}'; rec_end "$S/agent-$P.jsonl"
rec_use "$S/agent-$C.jsonl" Agent toolu_CALL2 '{"description":"g"}'; rec_end "$S/agent-$C.jsonl"
rec_use "$S/agent-$G.jsonl" Bash toolu_B3 '{"command":"make"}'
set_age "$S/agent-$P.jsonl" 1500; set_age "$S/agent-$C.jsonl" 1400; set_age "$S/agent-$G.jsonl" 1100
run "$W" "$S/agent-$P.jsonl" --until-stall --poll 1
check "тишина у внука → код 1" "$([ $RC = 1 ]; echo $?)" "код $RC"
check "  назван внук и его транскрипт" "$(match 'у внук последнее — ждёт Bash.*Транскрипт: .*agent-a4444444444444443.jsonl$')"
set_age "$S/agent-$G.jsonl" 5
bg "$T/w4.out" $SH_BIN $SH_ARGS "$W" "$S/agent-$P.jsonl" --until-stall --poll 1 --stall 15; WP=$BGP
sleep 3
check "внук пишет (5 с назад): сторожит молча, а не «закончил»" "$(running $WP)"
killw $WP

echo "=== W5. агент пропал (транскрипт исчез)"
fresh w5; A=a5555555555555555
mkagent "$S" $A "исчезающий" toolu_P 1; rec_use "$S/agent-$A.jsonl" Bash toolu_B1
bg "$T/w5.out" $SH_BIN $SH_ARGS "$W" "$S/agent-$A.jsonl" --until-stall --poll 1; WP=$BGP
sleep 2
check "(контроль) пока транскрипт есть — молчит и ждёт" "$([ "$(running $WP)" = 0 ] && [ ! -s "$T/w5.out" ]; echo $?)"
mv "$S/agent-$A.jsonl" "$T/moved.jsonl"
sleep 3
check "транскрипт исчез → вышел" "$([ "$(running $WP)" = 1 ]; echo $?)"
wait $WP 2>/dev/null; RC=$?
OUT=$(cat "$T/w5.out")
check "  одна строка «пропал агент … транскрипт исчез … Был: путь»" "$(match '^пропал агент исчезающий: транскрипт исчез, последняя запись .* назад\. Был: .*agent-a5555555555555555.jsonl$')" "вывод: $OUT"
check "  строк ровно одна и код 1 (пропажа — беда)" "$([ "$(lines)" = 1 ] && [ $RC = 1 ]; echo $?)" "строк $(lines), код $RC"

echo "=== W6. режим Monitor (без --until-stall): строки на беду, пульса нет"
fresh w6; A=a6666666666666666
mkagent "$S" $A "тихий" toolu_P 1; rec_use "$S/agent-$A.jsonl" Bash toolu_B1; set_age "$S/agent-$A.jsonl" 1200
bg "$T/w6.out" $SH_BIN $SH_ARGS "$W" "$S/agent-$A.jsonl" --poll 1 --stall 15; WP=$BGP
sleep 4
check "тишина напечатана, процесс продолжает работать (поток событий)" "$([ -s "$T/w6.out" ] && [ "$(running $WP)" = 0 ]; echo $?)"
OUT=$(cat "$T/w6.out"); check "  строка «тишина …»" "$(match '^тишина агент тихий: 20 мин')"
killw $WP
fresh w6b; A=a6b6b6b6b6b6b6b66
mkagent "$S" $A "здоровый" toolu_P 1; rec_use "$S/agent-$A.jsonl" Bash toolu_B1
bg "$T/w6b.out" $SH_BIN $SH_ARGS "$W" "$S/agent-$A.jsonl" --poll 1; WP=$BGP
sleep 5
check "здоровый агент, флагов нет: за 5 с ни строки (пульс выключен по умолчанию)" "$([ ! -s "$T/w6b.out" ]; echo $?)" "вывод: $(cat "$T/w6b.out")"
killw $WP
bg "$T/w6c.out" $SH_BIN $SH_ARGS "$W" "$S/agent-$A.jsonl" --poll 1 --beat 0.03; WP=$BGP
sleep 5
check "  (контроль) --beat 0.03 (≈2 с): пульс появился — детектор «ни строки» видит строки" "$([ -s "$T/w6c.out" ] && grep -q '^пульс агент здоровый' "$T/w6c.out"; echo $?)"
killw $WP

echo "=== W8. воркфлоу"
W8="$T/w8/projects/-proj/sess/subagents/workflows/wf_test"; mkdir -p "$W8"
A1=a8888888888888881; A2=a8888888888888882
printf '{"type":"started","agentId":"%s","key":"k1","label":"первый"}\n{"type":"started","agentId":"%s","key":"k2","label":"второй"}\n{"type":"result","agentId":"%s","key":"k1"}\n' $A1 $A2 $A1 > "$W8/journal.jsonl"
: > "$W8/agent-$A2.jsonl"; rec_user "$W8/agent-$A2.jsonl"; rec_use "$W8/agent-$A2.jsonl" Bash toolu_W '{"command":"x"}'; set_age "$W8/agent-$A2.jsonl" 1200
run "$W" "$W8" --once
check "--once по каталогу воркфлоу: пульс «готово 1 из 2; идут: второй — 20 мин тишины»" "$(match '^пульс wf_test: готово 1 из 2; идут: второй — 20 мин тишины, ждёт Bash «x»$')" "вывод: $OUT"
check "  и строка тишины с id агента и путём" "$(match '^тишина wf_test · второй \(a8888888888888882\): 20 мин без записей, последнее — ждёт Bash «x»\. Транскрипт: .*agent-a8888888888888882.jsonl$')"
run "$W" "$W8" --until-stall --poll 1 --stall 15
check "в --until-stall: тишина второго агента → код 1, одна строка" "$([ $RC = 1 ] && [ "$(lines)" = 1 ]; echo $?)" "код $RC: $OUT"
CLAUDE_CONFIG_DIR="$T/w8"; export CLAUDE_CONFIG_DIR
run "$W" wf_test --once
check "id воркфлоу wf_test найден в CLAUDE_CONFIG_DIR/projects" "$([ $RC = 0 ] && [ "$(match '^пульс wf_test: готово 1 из 2')" = 0 ]; echo $?)" "код $RC: $OUT"
run "$W" wf_nope --once
check "  (контроль) wf_nope: «не нашёл», код 2" "$([ $RC = 2 ] && [ "$(match '^ошибка: не нашёл wf_nope')" = 0 ]; echo $?)" "код $RC: $OUT"
CLAUDE_CONFIG_DIR="$T/cfg"; export CLAUDE_CONFIG_DIR
run "$W" "$W8" "$S/agent-$A.jsonl" --once
check "две цели сразу: обе в --once" "$([ $RC = 0 ] && [ "$(match '^пульс wf_test: ')" = 0 ] && [ "$(match '^пульс агент здоровый: ')" = 0 ]; echo $?)" "код $RC: $OUT"

echo "=== W9. вывод — всегда UTF-8, какая бы ни была локаль"
if locale -a 2>/dev/null | grep -q -i -E '^en_US\.ISO.?8859-?1$'; then
    LOC=$(locale -a | grep -i -E '^en_US\.ISO.?8859-?1$' | head -1)
    fresh w9; A=a9999999999999999
    mkagent "$S" $A "кириллица" toolu_P 1; rec_use "$S/agent-$A.jsonl" Bash toolu_B1 '{"command":"сборка"}'; set_age "$S/agent-$A.jsonl" 1200
    OUT=$(LC_ALL=$LOC $SH_BIN $SH_ARGS "$W" "$S/agent-$A.jsonl" --once 2>&1); RC=$?
    check "локаль $LOC: --once печатает кириллицу, код 0" "$([ $RC = 0 ] && [ "$(match 'тишина агент кириллица: 20 мин без записей, последнее — ждёт Bash «сборка»')" = 0 ]; echo $?)" "код $RC: $OUT"
    OUT=$(LC_ALL=$LOC $SH_BIN $SH_ARGS "$T/mut/no-utf8" "$S/agent-$A.jsonl" --once 2>&1); RC=$?
    check "  (контроль) мутант без принудительного UTF-8 в этой локали падает" "$([ $RC != 0 ]; echo $?)" "код $RC: $OUT"
else
    echo "SKIP  нет локали en_US.ISO8859-1: проверку кодировки вывода не провести"
fi

echo
echo "ИТОГ: PASS $PASS, FAIL $FAIL"
[ "$FAIL" -eq 0 ]

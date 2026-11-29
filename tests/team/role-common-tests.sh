#!/bin/sh
# Проверки навыка role-common — общих блоков ролей «Как ждать» и «Форма ответа» — и его подгрузки ролями, без Claude Code
# и без модели. Навык из поля `skills` агента, которого нет, Claude Code пропускает молча (предупреждение — только
# в отладочном журнале), а голое имя без префикса плагина молча подменяется одноимённым навыком пользователя; поэтому
# наличие, имя и подгружаемость проверяются здесь. Frontmatter, который не разбирается как YAML, `claude plugin validate`
# не отмечает, а Claude Code читает его запасным разбором, и что станет со `skills` и `disallowedTools`, не гарантировано, —
# поэтому frontmatter разбирается настоящим парсером YAML
# (`ruby`, строгий YAML 1.1; он строже разбора Claude Code — имя с двоеточием в потоковом списке без кавычек не примет,
# поэтому имена в `skills` взяты в кавычки); нет парсера — проверки YAML помечаются SKIP и считаются в итоге, а не
# проходят. Контроль — мутанты копии плагина во временном каталоге: каждая проверка обязана упасть на своём мутанте,
# а копия без изменений — пройти целиком.
#   sh tests/team/role-common-tests.sh [каталог плагина]   (по умолчанию — plugins/team этого репозитория)
#   YAML_RUBY=<путь к ruby> — другой интерпретатор для разбора YAML
HERE=$(cd "$(dirname "$0")" && pwd -P)
SRC=$(cd "${1:-$HERE/../..}" && pwd -P) || { echo "нет каталога плагина"; exit 1; }
T=$(mktemp -d /tmp/tw-rolecommon.XXXXXX) || exit 1
T=$(cd "$T" && pwd -P)
trap 'rm -rf "$T"' EXIT
export LC_ALL=C   # сравнение по байтам: тексты в UTF-8, шаблоны — фиксированные строки
SKILL=role-common
YAML_RUBY=${YAML_RUBY:-ruby}

PASS=0; FAIL=0; SKIP=0
res() {   # res <имя> <код: 0 — верно> [подробности]
    if [ "$2" = 0 ]; then PASS=$((PASS + 1)); printf 'PASS  %s\n' "$1"
    else FAIL=$((FAIL + 1)); printf 'FAIL  %s%s\n' "$1" "${3:+ — $3}"; fi
}
skip() { SKIP=$((SKIP + 1)); printf 'SKIP  %s — %s\n' "$1" "$2"; }   # skip <имя> <почему не проверено>

fm()   { awk 'NR == 1 { if ($0 != "---") exit; next } $0 == "---" { exit } { print }' "$1"; }
body() { awk 'NR == 1 && $0 == "---" { f = 1; next } f == 1 && $0 == "---" { f = 2; next } f == 2 { print }' "$1"; }
plugin_name() { sed -n 's/^[[:space:]]*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1/.claude-plugin/plugin.json" | head -1; }
skills_of() {   # skills_of <файл агента>: записи поля skills (список в строке или по строкам), по одной в строке
    awk '
        NR == 1 { if ($0 != "---") exit; next }
        $0 == "---" { exit }
        inl && /^[ \t]*-/ { s = $0; sub(/^[ \t]*-/, "", s); gsub("[\"\047 \t]", "", s); if (s != "") print s; next }
        { inl = 0 }
        /^skills:/ {
            s = $0; sub(/^skills:/, "", s); gsub("[\"\047 \t]", "", s)
            if (s == "") { inl = 1; next }
            sub(/^\[/, "", s); sub(/\]$/, "", s)
            n = split(s, a, ","); for (i = 1; i <= n; i++) if (a[i] != "") print a[i]
        }
    ' "$1"
}
frags() {   # frags <файл навыка>: куски общих блоков от 40 байт — по ним ищутся остатки блоков в ролях
    body "$1" | awk '
        function emit(s,   n, a, i) { n = split(s, a, /\. |; /); for (i = 1; i <= n; i++) if (length(a[i]) >= 40) print a[i] }
        /^## (Как ждать|Форма ответа)$/ { sec = 1; next }
        /^## / { sec = 0; next }
        sec && NF { emit($0) }
    '
}
yaml_ok() {   # yaml_ok: есть ли парсер YAML
    command -v "$YAML_RUBY" > /dev/null 2>&1 && "$YAML_RUBY" -ryaml -e 'exit 0' > /dev/null 2>&1
}
yaml_bad() {   # yaml_bad <файл>…: одним вызовом парсера — по строке «имя (ошибка)» на каждый файл, чей frontmatter не годен:
               # не YAML-словарь, name или description — не непустая строка, skills или disallowedTools — не список строк
    rm -rf "$T/yfm"; mkdir "$T/yfm"
    for f in "$@"; do fm "$f" > "$T/yfm/$(basename "$f")"; done
    "$YAML_RUBY" -ryaml -e '# encoding: utf-8
        ARGV.each do |p|
            err = begin
                h = YAML.safe_load(File.read(p, encoding: "UTF-8"))
                if !h.is_a?(Hash) then "не словарь"
                elsif !%w[name description].all? { |k| h[k].is_a?(String) && !h[k].empty? } then "name или description — не строка"
                elsif !%w[skills disallowedTools].all? { |k| !h.key?(k) || (h[k].is_a?(Array) && h[k].all? { |x| x.is_a?(String) && !x.empty? }) }
                    "skills или disallowedTools — не список строк"
                end
            rescue Exception => e
                e.message.lines.first.to_s.strip
            end
            puts "#{File.basename(p)} (#{err})" if err
        end' "$T/yfm"/* 2>&1
}
skill_ok() {   # skill_ok <каталог плагина> <имя навыка>: файл есть, имя совпадает, подгрузку не запрещает
    [ -f "$1/skills/$2/SKILL.md" ] || return 1
    fm "$1/skills/$2/SKILL.md" > "$T/x.fm"
    grep -q -x -F "name: $2" "$T/x.fm" && ! grep -q -E '^disable-model-invocation:[[:space:]]*true' "$T/x.fm"
}

role_files() {   # role_files <корень плагина>: плоские роли и роли адаптера claude, без профилей других хостов
    {
        find "$1/agents" -maxdepth 1 -type f -name '*.md' -print
        [ ! -d "$1/agents/claude" ] || find "$1/agents/claude" -type f -name '*.md' -print
    } | sort
}

verify() {   # verify <каталог плагина>: по строке PASS или FAIL на каждую проверку
    P=$1; SK=$P/skills/$SKILL/SKILL.md
    PN=$(plugin_name "$P"); PFX="$PN:"
    [ -n "$PN" ]; res "[P0] имя плагина из plugin.json: ${PN:-нет}" $?

    [ -f "$SK" ]; res "[S1] навык есть: skills/$SKILL/SKILL.md" $?
    fm "$SK" > "$T/sk.fm" 2>/dev/null; body "$SK" > "$T/sk.body" 2>/dev/null
    grep -q -x -F "name: $SKILL" "$T/sk.fm"; res "[S2] name: $SKILL" $?
    grep -q -x -F 'user-invocable: false' "$T/sk.fm"; res "[S3] user-invocable: false — в меню пользователя навыка нет" $?
    ! grep -q -E '^disable-model-invocation:[[:space:]]*true' "$T/sk.fm"
    res "[S4] нет disable-model-invocation: true — с ним навык в агента не подгружается" $?
    grep -q -E '^description:.*Не вызывать' "$T/sk.fm"; res "[S5] описание говорит модели «Не вызывать»" $?
    grep -q -x -F '## Как ждать' "$T/sk.body" && grep -q -x -F '## Форма ответа' "$T/sk.body"
    res "[S6] в навыке оба блока: «Как ждать» и «Форма ответа»" $?
    e=0; for c in team-wait team-watch; do
        grep -q -F "\${CLAUDE_PLUGIN_ROOT}/bin/$c" "$T/sk.body" && [ -x "$P/bin/$c" ] || e=1
    done
    res "[S7] запасные пути \${CLAUDE_PLUGIN_ROOT}/bin/team-wait и team-watch в навыке, файлы есть в bin/" $e
    below=$(grep -c -F 'ниже' "$T/sk.body"); above=$(grep -o -F 'выше' "$T/sk.body" | wc -l); quoted=$(grep -o -F '«выше»' "$T/sk.body" | wc -l)
    grep -q -F 'Форма роли — в тексте роли' "$T/sk.body" && [ "$below" -eq 0 ] && [ $((above - quoted)) -eq 0 ]
    res "[S8] ссылка на форму роли не зависит от порядка: «Форма роли — в тексте роли», без «ниже» и «выше»" $? \
        "ниже: $below, выше вне кавычек: $((above - quoted))"
    frags "$SK" > "$T/frags" 2>/dev/null; nf=$(wc -l < "$T/frags" | tr -d ' ')
    [ "$nf" -ge 10 ]; res "[S9] кусков общих блоков для поиска остатков: $nf (не меньше 10)" $?
    # Навык приходит после поручения и перевешивает текст роли: жёсткая шкала здесь заменяла роли её собственную (смоук формы на стенде).
    grep -q -F 'по шкале из текста роли' "$T/sk.body" && ! grep -q -F '`СТАТУС: done | partial | blocked | needs_decision`' "$T/sk.body"
    res "[S10] шкала СТАТУСА — из текста роли, без жёсткой строки «СТАТУС: done | partial | blocked | needs_decision»" $?
    YOK=0; yaml_ok && YOK=1
    Y="[Y1] frontmatter навыка разбирается как YAML: словарь, name и description — строки"
    if [ "$YOK" = 1 ]; then
        if [ -f "$SK" ]; then e=$(yaml_bad "$SK"); else e="нет файла навыка"; fi
        [ -z "$e" ]; res "$Y" $? "$e"
    else skip "$Y" "нет парсера YAML ($YAML_RUBY): не проверено"; fi

    N=0; f1=""; f2=""; f3=""; f4=""; f5=""; f6=""
    for f in $(role_files "$P"); do
        [ -f "$f" ] || continue
        N=$((N + 1)); r=$(basename "$f" .md)
        skills_of "$f" > "$T/r.skills"; body "$f" > "$T/r.body"
        grep -q -x -F "$PFX$SKILL" "$T/r.skills" || f1="$f1 $r"
        awk -v p="$PFX" 'index($0, p) != 1 { n++ } END { exit (n > 0) }' "$T/r.skills" || f2="$f2 $r"
        while IFS= read -r s; do
            skill_ok "$P" "${s#"$PFX"}" || { f3="$f3 $r:$s"; }
        done < "$T/r.skills"
        if grep -q -x -F '## Как ждать' "$T/r.body" || { [ -s "$T/frags" ] && grep -q -F -f "$T/frags" "$T/r.body"; }; then f4="$f4 $r"; fi
        grep -q -F "$SKILL" "$T/r.body" && f5="$f5 $r"
        grep -q '^Форма роли' "$T/r.body" || f6="$f6 $r"
    done
    [ "$N" -ge 1 ]; res "[R0] ролей в agents/: $N" $?
    [ -z "$f1" ]; res "[R1] у каждой роли в skills есть $PFX$SKILL" $? "нет:$f1"
    [ -z "$f2" ]; res "[R2] имена в skills — с префиксом плагина $PFX (голое имя подменит навык пользователя)" $? "без префикса:$f2"
    [ -z "$f3" ]; res "[R3] каждый навык из skills есть в плагине и подгружаем" $? "не найден или не подгрузится:$f3"
    [ -z "$f4" ]; res "[R4] в телах ролей нет остатков общих блоков" $? "остатки:$f4"
    [ -z "$f5" ]; res "[R5] тела ролей не упоминают навык $SKILL" $? "упоминают:$f5"
    [ -z "$f6" ]; res "[R6] у каждой роли осталась своя форма («Форма роли…»)" $? "нет:$f6"
    Y="[Y2] frontmatter каждой роли разбирается как YAML: словарь, name и description — строки, skills и disallowedTools — списки строк"
    if [ "$YOK" = 1 ]; then
        if [ "$N" -ge 1 ]; then e=$(yaml_bad $(role_files "$P")); else e=""; fi
        [ -z "$e" ]; res "$Y" $? "не годен: $(printf '%s' "$e" | tr '\n' ';')"
    else skip "$Y" "нет парсера YAML ($YAML_RUBY): не проверено"; fi
}

PN0=$(plugin_name "$SRC")
echo "=== A. навык $SKILL и роли плагина $PN0"
verify "$SRC"

echo "=== B. контроль: копия без изменений проходит, каждая проверка падает на своём мутанте"
mk()   { rm -rf "$T/m"; cp -R "$SRC" "$T/m"; M=$T/m; R=$(role_files "$M" | head -1); }
edit() { sed "$2" "$1" > "$1.new" && mv "$1.new" "$1"; }   # edit <файл> <выражение sed>
run_copy() { ( PASS=0; FAIL=0; SKIP=0; verify "$M" ) > "$T/out" 2>&1; }
expect_fail() {   # expect_fail <мутант> <id…>
    name=$1; shift; run_copy
    for id in "$@"; do
        if grep -q -F "SKIP  [$id]" "$T/out"; then skip "мутант «$name»: [$id] падает" "сама проверка пропущена"; continue; fi
        grep -q -F "FAIL  [$id]" "$T/out"; res "мутант «$name»: [$id] падает" $? "$(grep -F "[$id]" "$T/out" | head -1)"
    done
}
S=$SRC/skills/$SKILL/SKILL.md
mk; run_copy; ! grep -q '^FAIL' "$T/out"; res "копия без изменений: ни одного FAIL" $? "$(grep '^FAIL' "$T/out" | head -3)"
mk; rm -r "$M/skills/$SKILL"; expect_fail "нет навыка" S1 R3
mk; edit "$M/skills/$SKILL/SKILL.md" "s/^name: $SKILL\$/name: ${SKILL}x/"; expect_fail "другое имя навыка" S2 R3
mk; edit "$M/skills/$SKILL/SKILL.md" '/^user-invocable: false$/d'; expect_fail "навык виден в меню" S3
mk; awk 'NR > 1 && $0 == "---" && !d { print "disable-model-invocation: true"; d = 1 } { print }' "$S" > "$M/skills/$SKILL/SKILL.md"
expect_fail "disable-model-invocation: true" S4 R3
mk; edit "$M/skills/$SKILL/SKILL.md" 's/Не вызывать/Можно вызывать/'; expect_fail "описание без «Не вызывать»" S5
mk; edit "$M/skills/$SKILL/SKILL.md" '/^## Как ждать$/d'; expect_fail "в навыке нет заголовка «Как ждать»" S6
mk; rm "$M/bin/team-wait"; expect_fail "нет bin/team-wait" S7
mk; rm "$M/bin/team-watch"; expect_fail "нет bin/team-watch" S7
mk; edit "$M/skills/$SKILL/SKILL.md" 's|${CLAUDE_PLUGIN_ROOT}/bin/team-watch|team-watch|'; expect_fail "в навыке нет запасного пути team-watch" S7
mk; edit "$M/.claude-plugin/plugin.json" '/^[[:space:]]*"name"[[:space:]]*:/d'; expect_fail "в plugin.json нет имени" P0
mk; rm -r "$M/agents"; expect_fail "в agents/ нет ролей" R0
mk; edit "$M/skills/$SKILL/SKILL.md" '/^description:/s/"$//'; expect_fail "битый YAML во frontmatter навыка (кавычка не закрыта)" Y1
mk; edit "$M/skills/$SKILL/SKILL.md" 's/формой роли\./формой роли ниже./'; expect_fail "ссылка по порядку «ниже»" S8
mk; { echo ---; fm "$S"; echo ---; } > "$M/skills/$SKILL/SKILL.md"; expect_fail "навык без текста" S6 S9
mk; edit "$M/skills/$SKILL/SKILL.md" 's/`СТАТУС: <значение>`/`СТАТУС: done | partial | blocked | needs_decision`/'; expect_fail "жёсткая шкала СТАТУСА" S10
mk; edit "$M/skills/$SKILL/SKILL.md" 's/по шкале из текста роли/по шкале/'; expect_fail "нет отсылки к шкале роли" S10
mk; edit "$R" "/^skills:/s/$PN0:$SKILL/$SKILL/"; expect_fail "голое имя навыка в $(basename "$R")" R1 R2
mk; edit "$R" '/^skills:/d'; expect_fail "у $(basename "$R") нет skills" R1
mk; edit "$M/.claude-plugin/plugin.json" "s/\"name\": \"$PN0\"/\"name\": \"${PN0}x\"/"; expect_fail "другое имя плагина" R1 R2
mk; body "$S" | awk '/^## Как ждать$/ { p = 1; next } /^## / { p = 0 } p' >> "$R"
expect_fail "в $(basename "$R") пункты «Как ждать» без заголовка" R4
mk; body "$S" | awk '/^## Форма ответа$/ { p = 1; next } p && NF { print; exit }' | sed 's/формой роли\./формой роли ниже./' >> "$R"
expect_fail "в $(basename "$R") прежний общий абзац формы" R4
mk; body "$S" | grep -F 'Отчёт — текстом в ответе.' >> "$R"; expect_fail "в $(basename "$R") абзац политики отчётов" R4
mk; body "$S" | grep -F 'Форма роли — в тексте роли' >> "$R"; expect_fail "в $(basename "$R") строка «Форма роли — в тексте роли…»" R4
mk; printf '\nОбщие правила — в навыке %s.\n' "$SKILL" >> "$R"; expect_fail "$(basename "$R") упоминает навык" R5
mk; edit "$R" '/^Форма роли/d'; expect_fail "у $(basename "$R") нет своей формы" R6
mk; edit "$R" '/^skills:/s/]$//'; expect_fail "битый YAML во frontmatter $(basename "$R") (список skills не закрыт)" Y2
mk; edit "$R" "/^skills:/s/\"$PN0:$SKILL\"/$PN0:$SKILL/"
expect_fail "имя навыка без кавычек в потоковом списке $(basename "$R"): строгий YAML его не разбирает" Y2
mk; ( YAML_RUBY=/nonexistent/ruby; PASS=0; FAIL=0; SKIP=0; verify "$M" ) > "$T/out" 2>&1
grep -q -F 'SKIP  [Y1]' "$T/out" && grep -q -F 'SKIP  [Y2]' "$T/out" && ! grep -q -E '^(PASS|FAIL)  \[Y[12]\]' "$T/out"
res "нет парсера YAML: [Y1] и [Y2] — SKIP, а не PASS" $? "$(grep -F '[Y' "$T/out" | head -2 | tr '\n' ';')"

echo
echo "ИТОГ: PASS $PASS, FAIL $FAIL, SKIP $SKIP"
[ "$SKIP" -eq 0 ] || echo "ПРОПУЩЕНО $SKIP: нет парсера YAML ($YAML_RUBY) — frontmatter не проверен; нужен ruby в PATH или YAML_RUBY"
[ "$FAIL" -eq 0 ]

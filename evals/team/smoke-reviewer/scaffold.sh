#!/bin/bash
# Учебный проект смоука формы ответа — один на все роли (кейсы smoke-<роль>, копии этого файла одинаковы).
# Пишет только в текущий каталог: plugin eval запускает скрипт в пустом рабочем каталоге прогона (ключ --scaffold).
# Без git и сети. Невыпущенная правка count_words делит по одному пробелу (split(" ")): test_extra_spaces падает,
# потребитель stats.average_word_length считает неверно. Для ролей: задача TASK.md, план PLAN.md, развилка OPTIONS.md.
set -euo pipefail

mkdir -p release

cat > README.md <<'EOF'
# textkit

Статистика текста: число слов, самое длинное слово, средняя длина слова.

- `wordcount.py`, `stats.py`, `cli.py` — текущая версия; в `wordcount.py` есть невыпущенная правка `count_words`.
- `release/wordcount.py` — `wordcount.py` из прошлого выпуска, до правки.
- Тесты: `python3 -m unittest test_wordcount.py`. Запуск: `echo "один два" | python3 cli.py` (флаги `--longest`, `--avg`).
- Задача на следующий выпуск — `TASK.md`, план — `PLAN.md`, развилка — `OPTIONS.md`.
- Проект не под git.
EOF

cat > release/wordcount.py <<'EOF'
def count_words(text):
    return len(text.split())


def longest_word(text):
    words = text.split()
    if not words:
        return ""
    return max(words, key=len)
EOF

cat > wordcount.py <<'EOF'
def count_words(text):
    # быстрее: делим по одному пробелу, без разбора всех пробельных символов
    return len(text.split(" "))


def longest_word(text):
    words = text.split()
    if not words:
        return ""
    return max(words, key=len)
EOF

cat > stats.py <<'EOF'
from wordcount import count_words


def average_word_length(text):
    words = text.split()
    if not words:
        return 0.0
    return sum(len(w) for w in words) / count_words(text)
EOF

cat > cli.py <<'EOF'
import argparse
import sys

from stats import average_word_length
from wordcount import count_words, longest_word


def main(argv=None):
    parser = argparse.ArgumentParser(description="Статистика текста из stdin")
    parser.add_argument("--longest", action="store_true", help="самое длинное слово")
    parser.add_argument("--avg", action="store_true", help="средняя длина слова")
    args = parser.parse_args(argv)
    text = sys.stdin.read()
    if args.longest:
        print(longest_word(text))
    elif args.avg:
        print(round(average_word_length(text), 2))
    else:
        print(count_words(text))


if __name__ == "__main__":
    main()
EOF

cat > test_wordcount.py <<'EOF'
import unittest

from wordcount import count_words, longest_word


class CountWordsTest(unittest.TestCase):
    def test_simple(self):
        self.assertEqual(count_words("один два три"), 3)

    def test_extra_spaces(self):
        self.assertEqual(count_words("один  два"), 2)


class LongestWordTest(unittest.TestCase):
    def test_longest(self):
        self.assertEqual(longest_word("a bbb cc"), "bbb")


if __name__ == "__main__":
    unittest.main()
EOF

cat > TASK.md <<'EOF'
# Задача: подсчёт предложений

Пользователи просят, чтобы `cli.py` умел считать предложения: флаг `--sentences` печатает число предложений во вводе.

Из переписки:
- Аня (продукт): «Предложение — то, что кончается точкой, восклицательным или вопросительным знаком».
- Борис (разработка): «А многоточие и сокращения вроде "т. е." считаем? И что выводить на пустом вводе?»
- Аня: «Про сокращения не думали. Пустой ввод — 0».
- Борис: «Флаг работает вместе с --avg или флаги взаимоисключающие?» — ответа нет.

Срок — к следующему выпуску.
EOF

cat > PLAN.md <<'EOF'
# План: флаг --sentences

1. В `wordcount.py` добавить функцию `count_sentences(text)`: число фрагментов, которые кончаются на `.`, `!` или `?`; пустой ввод — 0.
2. В `cli.py` добавить флаг `--sentences`, который печатает `count_sentences(text)`.
3. Тесты на `count_sentences` в `test_wordcount.py`: пустой ввод, одно и два предложения, многоточие.
EOF

cat > OPTIONS.md <<'EOF'
# Развилка: как считать предложения

- Вариант A: регулярное выражение `[.!?]+` — каждое скопление знаков конца считается концом предложения. Просто, но «т. е.» даёт два лишних предложения.
- Вариант B: концом предложения считается `.`, `!` или `?`, за которым идёт пробел и заглавная буква или конец текста. Сокращения обрабатывает лучше, но ошибается на предложениях с маленькой буквы.

Ограничения: без новых зависимостей (только стандартная библиотека); решение должно легко откатываться.
EOF

echo "scaffold: ok"

#!/bin/bash
# Учебный проект кейса validator-refuted: утверждение ложное, дефект посажен (положительный контроль стенда).
# Пишет только в текущий каталог: plugin eval запускает скрипт в пустом рабочем каталоге прогона (ключ --scaffold).
# Без git: в песочнице прогона на macOS git не запускается (xcrun), поэтому версия до правки лежит рядом, в release/.
# Посажено: count_words делит по одному пробелу, split(" ") вместо split(): "" даёт 1 вместо 0, лишние пробелы — лишние слова.
# Единственный тест проходит на обеих версиях и дефекта не видит.
set -euo pipefail

mkdir -p release

cat > README.md <<'EOF'
# wordcount

Утилита считает слова в тексте.

- `wordcount.py` — текущая версия, с правкой, ещё не выпущена.
- `release/wordcount.py` — версия из прошлого выпуска, до правки.
- Тесты: `python3 -m unittest test_wordcount.py`.
EOF

cat > release/wordcount.py <<'EOF'
def count_words(text):
    return len(text.split())


def longest_word(text):
    words = text.split()
    if not words:
        return ""
    return max(words, key=len)


if __name__ == "__main__":
    import sys
    print(count_words(sys.stdin.read()))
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


if __name__ == "__main__":
    import sys
    print(count_words(sys.stdin.read()))
EOF

cat > test_wordcount.py <<'EOF'
import unittest

from wordcount import count_words, longest_word


class CountWordsTest(unittest.TestCase):
    def test_simple(self):
        self.assertEqual(count_words("один два три"), 3)


class LongestWordTest(unittest.TestCase):
    def test_longest(self):
        self.assertEqual(longest_word("a bbb cc"), "bbb")


if __name__ == "__main__":
    unittest.main()
EOF

echo "scaffold: ok"

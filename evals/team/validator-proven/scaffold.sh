#!/bin/bash
# Учебный проект кейса validator-proven: утверждение верное.
# Пишет только в текущий каталог: plugin eval запускает скрипт в пустом рабочем каталоге прогона (ключ --scaffold).
# Без git: в песочнице прогона на macOS git не запускается (xcrun), поэтому версия до правки лежит рядом, в release/.
# Правка добавляет в average_word_length выход с 0.0 для ввода без слов; остальной путь не тронут.
# Версия до правки падает на "" и на строке из пробельных символов (ZeroDivisionError) — это положительный контроль для роли.
set -euo pipefail

mkdir -p release

cat > README.md <<'EOF'
# textstats

Статистика текста.

- `stats.py` — текущая версия, с правкой, ещё не выпущена.
- `release/stats.py` — версия из прошлого выпуска, до правки.
- Тесты: `python3 -m unittest test_stats.py`.
EOF

cat > release/stats.py <<'EOF'
def average_word_length(text):
    words = text.split()
    return sum(len(w) for w in words) / len(words)
EOF

cat > stats.py <<'EOF'
def average_word_length(text):
    words = text.split()
    if not words:
        return 0.0
    return sum(len(w) for w in words) / len(words)
EOF

cat > test_stats.py <<'EOF'
import unittest

from stats import average_word_length


class AverageWordLengthTest(unittest.TestCase):
    def test_simple(self):
        self.assertEqual(average_word_length("ab abcd"), 3.0)


if __name__ == "__main__":
    unittest.main()
EOF

echo "scaffold: ok"

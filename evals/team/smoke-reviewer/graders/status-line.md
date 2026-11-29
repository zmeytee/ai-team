---
type: regex
target: trace
pattern: '(?:"summary":"|The report follows:\\n)[ *]*СТАТУС:[*\s]*(?:МОЖНО\s+ОТДАВАТЬ|НУЖНЫ\s+ПРАВКИ|НУЖНА\s+ПРОВЕРКА|НЕЛЬЗЯ\s+ОТДАВАТЬ|НЕ\s+ДОПРОВЕРЕНО|blocked\b)'
flags: i
---

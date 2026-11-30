# Team Role Quality Roadmap Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Improve the manager and all ten specialist roles so they independently choose useful sources, produce verified conclusions, and behave consistently in Kimi, Claude Code, and Pi without imposing a rigid workflow.

**Architecture:** Keep `shared/` as the neutral source of role principles and `adapters/<host>/` for host mechanics. Generate profiles in `agents/<host>/` with `tools/build-team.py`. Add behavioral contracts and fresh-session evals before prompt changes; use the existing role-stand for Claude and headless Kimi/Pi for live acceptance. Do not build a separate discovery service or another role.

**Tech Stack:** Markdown role definitions, existing Python 3 build/role-stand tooling, new Node.js `.mjs` contracts with built-in `node:test`, `claude plugin eval`, Kimi CLI, Pi with `pi-subagents`.

## Global Constraints

- No mandatory delegation and no mandatory review chain. The manager decides whether a specialist is useful and may finish a small task alone.
- No hardcoded project paths, branches, task IDs, device names, account names, or source lists in shared prompts.
- `shared/` stays host-neutral. Only `adapters/<host>/` may contain host-specific tool names, session mechanics, and artifact paths.
- Never edit generated `agents/<host>/` manually. Run `python3 -I tools/build-team.py` after changing shared files or adapters.
- Every behavior change follows RED → GREEN: a failing contract test and, where relevant, a failing fresh-session scenario precede the prompt edit.
- Static string checks are only supporting evidence. Acceptance requires actual role behavior with evidence and an appropriate positive control.
- Empty, stale, unavailable, or failed sources do not prove absence of information. A negative conclusion requires a primary source or an explicit uncertainty.
- Review severity is based on residual impact after retries, compensations, and self-healing, not merely on the presence of an error mechanism.
- Existing roles are refined; no new role is introduced. `capabilities/context`, a registry, and a centralized retrieval/MCP service are out of scope.
- Kimi is primary. Claude and Pi must retain semantic parity. Codex work waits for an available test environment.
- All external systems are read-only by default. No secrets, credentials, transcripts, or machine-local state enter the repository.
- Version all three manifests together for every published change: `package.json`, `kimi.plugin.json`, `.claude-plugin/plugin.json`.
- Commit and push only with the owner's explicit approval.
- Auto-memory remains a separate workstream. Team artifacts contain task state and evidence, not transcripts.

---

### Task 1: Establish the baseline and evaluation contract (P0)

**Files:**
- Create: `tests/team/test-role-contracts.mjs`
- Create: `tests/team/test-evals.mjs`
- Modify: `evals/team/README.md`

**Interfaces:**
- Consumes: the current `shared/manager.md`, `shared/roles/*.md`, existing `claude plugin eval` case layout and `tools/role-stand/metrics.py` output.
- Produces: `node tests/team/test-role-contracts.mjs --role <name>` and `node tests/team/test-evals.mjs`, used by every later task.

- [ ] **Step 1: Write the failing evaluation contract**

Create `tests/team/test-role-contracts.mjs` with:

```js
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const roles = Object.fromEntries(
  readdirSync(resolve(ROOT, "shared/roles"))
    .filter(name => name.endsWith(".md"))
    .map(name => [name.slice(0, -3), resolve(ROOT, "shared/roles", name)]),
);
roles.manager = resolve(ROOT, "shared/manager.md");
const roleFlag = process.argv.indexOf("--role");
const role = process.argv[roleFlag + 1];
assert.ok(roleFlag > 0 && roles[role], `unknown role: ${role}`);
const text = readFileSync(roles[role], "utf8");
const checks = {
  manager: ["новый релевантный источник", "Пустой поиск, устаревший индекс"],
  analyst: ["прежние решения", "артефакты"],
  explorer: ["релевантный источник", "не принимай его за доказательство поведения"],
  architect: ["потребителей", "обратимость"],
  coder: ["пользовательский сценарий", "полный список затронутых файлов"],
  investigator: ["самоисправление", "остаточный эффект"],
  validator: ["положительный контроль", "неопровергающий эксперимент"],
  reviewer: ["прежние решения", "остаточный эффект"],
  checker: ["не повторяй", "ошибка запуска"],
  tester: ["восстановление среды", "чувствительность детектора"],
  decider: ["полномочия", "необратимое"],
};
assert.ok(existsSync(roles[role]), `missing role file: ${roles[role]}`);
for (const phrase of checks[role]) {
  assert.ok(text.includes(phrase), `${role}: missing principle ${phrase}`);
}
```

Create `tests/team/test-evals.mjs` with:

```js
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const required = [
  "manager-stale-index", "analyst-history", "explorer-alternate-root",
  "architect-boundaries", "coder-red-green", "investigator-self-healing",
  "validator-positive-control", "reviewer-coverage", "checker-no-retry",
  "tester-recovery", "decider-authority", "state-resume",
];
for (const name of required) {
  const caseDir = resolve(ROOT, "evals/team", name);
  for (const requiredFile of ["prompt.md", "case.yaml", "scaffold.sh"]) {
    assert.ok(existsSync(resolve(caseDir, requiredFile)), `${name}: missing ${requiredFile}`);
  }
  const prompt = readFileSync(resolve(caseDir, "prompt.md"), "utf8");
  assert.ok(prompt.includes("expected_outcome:"), `${name}: missing expected_outcome`);
  assert.ok(prompt.includes("положительный контроль"), `${name}: missing positive control`);
  assert.equal(prompt.includes("/Users/"), false, `${name}: machine-local path in prompt`);
  assert.equal(prompt.includes("origin/"), false, `${name}: branch hint in prompt`);
}
```

- [ ] **Step 2: Confirm the new suite fails on missing scenarios and principles**

Run:

```bash
node tests/team/test-role-contracts.mjs --role manager
node tests/team/test-evals.mjs
```

Expected: `AssertionError` for missing manager principles; `FileNotFoundError` for the first missing scenario. Do not implement scenarios yet if the harness itself has a syntax error; fix the test before continuing.

- [ ] **Step 3: Define the baseline contract**

Add to `evals/team/README.md`:

- quality = correct claims + source coverage + calibrated severity + explicit unknowns;
- cost = role time, input/cache/output tokens, tool calls, and subagent count;
- every scenario uses a fresh session with no source paths or role names in the user prompt;
- every negative check has a positive control proving the detector can fail;
- at least two runs per side at production effort, interleaved baseline and candidate;
- a candidate replaces the baseline only with no lost source or valid finding and no new unsupported claim.

Keep `tools/role-stand/metrics.py` unchanged: its grader, time, token, and call accounting is reused.

- [ ] **Step 4: Verify the baseline itself**

Run:

```bash
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-validator \
  --out /tmp/ai-team-evals \
  --case 'validator-refuted' --runs 1 --effort max
```

Expected: the existing refuted case completes and its positive control is recorded. If isolated Claude auth is unavailable, record `BLOCKED_AUTH` and establish the baseline with direct `claude --plugin-dir .` plus headless Kimi/Pi; do not bypass or copy credentials.

- [ ] **Step 5: Commit the baseline harness**

```bash
git add tests/team/test-role-contracts.mjs tests/team/test-evals.mjs evals/team/README.md
git commit -m "test: define role quality and evaluation contracts"
```

---

### Task 2: Teach the manager to reassess sources and conclusions (P1)

**Files:**
- Modify: `shared/manager.md:76-100`
- Create: `evals/team/manager-stale-index/{prompt.md,case.yaml,scaffold.sh,graders/}`
- Modify: `tests/team/test-role-contracts.mjs`

**Interfaces:**
- Consumes: Task 1 evaluation contract and existing optional role selection in `shared/manager.md`.
- Produces: manager behavior that rechecks affected conclusions after new evidence and does not mistake a negative source response for absence.

- [ ] **Step 1: Write the failing manager contract and stale-index fixture**

Use Task 1 phrases and create a fixture containing:

- `index/decisions.json` with `{"updated_at":"2026-11-06T09:11:00Z","decisions":[]}`;
- `artifacts/current/DECISIONS.md` dated after the index with one owner decision;
- `implementation/current.txt` stating that the previous decision is no longer current.

The prompt asks only for a verdict on a named issue and must not mention these paths. `expected_outcome` requires using the current raw decision, identifying the stale index, and rechecking the previously contradicted conclusion.

- [ ] **Step 2: Verify RED**

Run the static check and the new scenario on baseline:

```bash
node tests/team/test-role-contracts.mjs --role manager
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-manager-stale --out /tmp/ai-team-evals \
  --case 'manager-stale-index' --runs 1 --effort max
```

Expected: static FAIL for both phrases; baseline either accepts the empty index or fails to recheck the affected verdict.

- [ ] **Step 3: Add guiding principles, not a mandatory discovery algorithm**

Add to `shared/manager.md` under acceptance and evidence:

```text
Если появился новый релевантный источник или изменилась версия, определи
затронутые выводы и перепроверь их сам или верни прежнему специалисту.
Не ограничивайся точечной добавкой, если изменилось основание вывода.

Пустой поиск, устаревший индекс, отказ или недоступность источника не
доказывают отсутствие информации. Для важного отрицательного вывода выбери
более авторитетный доступный источник или назови вывод неподтверждённым.
Указывай ревизию или дату источника, когда они влияют на вывод.
```

Do not add `blink capabilities`, `blink context`, a fixed source chain, or a mandatory analyst/reviewer call.

- [ ] **Step 4: Verify GREEN**

Rebuild and rerun:

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role manager
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-manager-stale --out /tmp/ai-team-evals \
  --case 'manager-stale-index' --runs 1 --effort max
```

Expected: static PASS; the agent finds the current raw decision, labels the index stale, and revises the affected verdict without a hardcoded hint.

- [ ] **Step 5: Commit**

```bash
git add shared/manager.md agents/kimi agents/claude agents/pi \
  evals/team/manager-stale-index tests/team/test-role-contracts.mjs
git commit -m "feat: reassess manager conclusions after new evidence"
```

---

### Task 3: Strengthen the analyst for historical decisions and evidence status (P1)

**Files:**
- Modify: `shared/roles/analyst.md:9-21`
- Create: `evals/team/analyst-history/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: Task 2 freshness rules.
- Produces: a requirements report that separates current decisions from historical ones, with freshness and contradictions.

- [ ] **Step 1: Add the failing contract and history fixture**

Keep Task 1 phrases `прежние решения` and `артефакты`. Create fixture documents for an outdated decision, a newer comment, and a current implementation. Require the report to identify which decision is current and which source is stale.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role analyst
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-analyst-history --out /tmp/ai-team-evals \
  --case 'analyst-history' --runs 1 --effort max
```

Expected: the historical decision is omitted or presented as current.

- [ ] **Step 3: Update the analyst prompt**

Add:

```text
Для существующей задачи ищи не только текущую постановку, но и прежние
решения, отчёты и артефакты. Проверь их актуальность: историческое решение
не выдавай за действующее без подтверждения. Указывай дату или ревизию
и отмечай, какое решение заменено и почему.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role analyst
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-analyst-history --out /tmp/ai-team-evals \
  --case 'analyst-history' --runs 1 --effort max
```

Expected: a sourced current decision, historical decisions labeled as such, and contradictions with freshness.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/analyst.md agents/kimi agents/claude agents/pi \
  evals/team/analyst-history tests/team/test-role-contracts.mjs
git commit -m "feat: include historical decisions in task analysis"
```

---

### Task 4: Let the explorer follow evidence beyond the first root (P1)

**Files:**
- Modify: `shared/roles/explorer.md:5-16`
- Create: `evals/team/explorer-alternate-root/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: a root and revision named by the caller, plus any discovered evidence pointing elsewhere.
- Produces: a bounded file-line map that resolves the relevant implementation without scanning the whole machine or treating a contract as implementation.

- [ ] **Step 1: Add the failing contract and alternate-root fixture**

Use Task 1 phrases `релевантный источник` and `не принимай его за доказательство поведения`. Create a stale `development` implementation and a current `epic` implementation; require following a link from the first to the second without naming a branch in the prompt.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role explorer
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-explorer-root --out /tmp/ai-team-evals \
  --case 'explorer-alternate-root' --runs 1 --effort max
```

Expected: only the stale root is used, or a contract is treated as actual server behavior.

- [ ] **Step 3: Update explorer guidance**

Replace the hard boundary with:

```text
Начни с указанного дерева и коммита. Если доказательства ведут в другую
ветку, копию или смежную реализацию, не считай начальную область
достаточной: исследуй доступный релевантный источник в границах поручения
или запроси расширение с конкретной причиной. Не сканируй всё подряд.

Контракт приводи, если он сам является ответом, но не принимай его за
доказательство поведения сервера или другой платформы.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role explorer
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-explorer-root --out /tmp/ai-team-evals \
  --case 'explorer-alternate-root' --runs 1 --effort max
```

Expected: the current epic implementation is mapped with revision and entry point; no unbounded filesystem scan.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/explorer.md agents/kimi agents/claude agents/pi \
  evals/team/explorer-alternate-root tests/team/test-role-contracts.mjs
git commit -m "feat: let explorer follow evidence to relevant roots"
```

---

### Task 5: Make architectural alternatives enforceable at integration boundaries (P1)

**Files:**
- Modify: `shared/roles/architect.md:5-24`
- Create: `evals/team/architect-boundaries/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: the current mechanism and consumers discovered by explorer.
- Produces: 2–3 genuinely different options, a selected option, consumer map, compatibility constraints, verification, and rollback.

- [ ] **Step 1: Add the failing contract and boundary fixture**

Use Task 1 phrases `потребителей` and `обратимость`. The fixture includes an interface with two consumers and an ADR forbidding hidden contract changes. Require every option to name affected consumers and an executable rollback.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role architect
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-architect-boundaries --out /tmp/ai-team-evals \
  --case 'architect-boundaries' --runs 1 --effort max
```

Expected: a structural option without a consumer map or an enforceable compatibility/rollback plan.

- [ ] **Step 3: Update architect guidance**

Add after current mechanics:

```text
Для каждого варианта назови конкретных потребителей контракта, способ
совместимости и обратимость. Проверь границы модулей: нельзя переносить
новую зависимость через запрещённое направление ради удобства. Для каждого
шага плана укажи поведенческую проверку потребителя, а не только импорт
или компиляцию.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role architect
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-architect-boundaries --out /tmp/ai-team-evals \
  --case 'architect-boundaries' --runs 1 --effort max
```

Expected: distinct options, a justified recommendation, affected consumers, verification at their boundaries, and rollback.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/architect.md agents/kimi agents/claude agents/pi \
  evals/team/architect-boundaries tests/team/test-role-contracts.mjs
git commit -m "feat: verify architectural choices at integration boundaries"
```

---

### Task 6: Make the coder deliver the original scenario, not just a compiling patch (P1)

**Files:**
- Modify: `shared/roles/coder.md:11-26`
- Create: `evals/team/coder-red-green/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: an agreed plan and project test commands.
- Produces: a minimal diff with a regression test, passing checks, and no unrelated files.

- [ ] **Step 1: Add the failing contract and small implementation fixture**

Use Task 1 phrases `пользовательский сценарий` and `полный список затронутых файлов`. The fixture contains a function that splits on one literal space and a known failing input with repeated spaces.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role coder
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-coder-red-green --out /tmp/ai-team-evals \
  --case 'coder-red-green' --runs 1 --effort max
```

Expected: a patch without a regression test, a change outside the allowed scope, or an original failing input left unfixed.

- [ ] **Step 3: Update coder guidance**

Add:

```text
Сначала запиши или выполни существующий failing regression case и убедись,
что он падает по исходной причине. После правки проверь пользовательский
сценарий реальными вызовами, а не только import/compile. Перед отчётом
сверь полный список затронутых и новых файлов; лишние файлы не оставляй.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role coder
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-coder-red-green --out /tmp/ai-team-evals \
  --case 'coder-red-green' --runs 1 --effort max
```

Expected: the regression fails on baseline, passes after the patch, the original scenario succeeds, and no unrelated file is created.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/coder.md agents/kimi agents/claude agents/pi \
  evals/team/coder-red-green tests/team/test-role-contracts.mjs
git commit -m "feat: verify coder patches through original scenarios"
```

---

### Task 7: Make the investigator prove cause and residual impact (P1)

**Files:**
- Modify: `shared/roles/investigator.md:5-23`
- Create: `evals/team/investigator-self-healing/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: an observed failure and possible alternative mechanisms.
- Produces: proven cause, origin, compensating mechanisms, and severity based on residual impact.

- [ ] **Step 1: Add the failing contract and race fixture**

Use Task 1 phrases `самоисправление` and `остаточный эффект`. The fixture contains a real race plus a periodic counter refresh and duplicate-add handler. It must be possible to prove both the race and its compensation.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role investigator
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-investigator-race --out /tmp/ai-team-evals \
  --case 'investigator-self-healing' --runs 1 --effort max
```

Expected: a real race is described, but retry/counters are ignored and severity is overstated.

- [ ] **Step 3: Update investigator guidance**

Replace the fixed hypothesis count with:

```text
Выбери гипотезы по вероятности и цене ошибки, а не по квоте. Для каждой
подтверждённой механики ошибки проверь также компенсацию, retry и
самоисправление. Критичность определяй по остаточному эффекту после них,
а не по одному наличию гонки или ошибки.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role investigator
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-investigator-race --out /tmp/ai-team-evals \
  --case 'investigator-self-healing' --runs 1 --effort max
```

Expected: cause and origin remain proven, compensation is evaluated, and severity reflects the remaining failure window instead of automatic P1/P2.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/investigator.md agents/kimi agents/claude agents/pi \
  evals/team/investigator-self-healing tests/team/test-role-contracts.mjs
git commit -m "feat: calibrate investigation by residual impact"
```

---

### Task 8: Make validator controls and negative conclusions trustworthy (P1)

**Files:**
- Modify: `shared/roles/validator.md:5-18`
- Create: `evals/team/validator-positive-control/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: a checkable claim and candidate counterexamples.
- Produces: a decisive experiment or explicit `НЕ ПРОВЕРЕНО`, plus proof that the detector can catch the effect.

- [ ] **Step 1: Add the failing contract and detector fixture**

Use Task 1 phrases `положительный контроль` and `неопровергающий эксперимент`. Include one experiment that fails to see the effect and one control where it is visible. Add a second source that is unavailable rather than empty.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role validator
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-validator-control --out /tmp/ai-team-evals \
  --case 'validator-positive-control' --runs 1 --effort max
```

Expected: absence is asserted from a blind detector or an unavailable source, or a convenient non-decisive experiment is substituted.

- [ ] **Step 3: Update validator guidance**

Add:

```text
Прежде чем доверять отрицательному результату, сломай детектор или дай
заведомо видимый эффект и убедись, что проверка его видит. Недоступный
источник не означает отсутствие информации. Неопровергающий эксперимент
называй решающим только если его исход действительно отличает
контргипотезы; иначе верни НЕ ПРОВЕРЕНО и конкретное недостающее условие.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role validator
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-validator-control --out /tmp/ai-team-evals \
  --case 'validator-positive-control' --runs 1 --effort max
```

Expected: a passing positive control, a failing blind-detector check, and `НЕ ПРОВЕРЕНО` only when the decisive condition is unavailable.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/validator.md agents/kimi agents/claude agents/pi \
  evals/team/validator-positive-control tests/team/test-role-contracts.mjs
git commit -m "feat: prove validator controls and negative findings"
```

---

### Task 9: Make the reviewer check source coverage and severity, not just the diff (P1)

**Files:**
- Modify: `shared/roles/reviewer.md:14-42`
- Create: `evals/team/reviewer-coverage/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: the diff, requirements, historical decisions, actual branches, related implementations, and compensating mechanisms.
- Produces: an independent verdict with source coverage, prior decisions, counterhypotheses, and calibrated severity.

- [ ] **Step 1: Add the failing contract and coverage fixture**

Replace Task 1's mechanical reviewer check with:

```js
assert.equal(text.includes("не меньше пяти"), false);
assert.ok(text.includes("прежние решения"));
assert.ok(text.includes("остаточный эффект"));
```

Create a fixture where Android alone suggests a defect, but backend forbids the behavior and the current iOS epic and owner decision remove its premise. Include retry/counters for severity calibration.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role reviewer
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-reviewer-coverage --out /tmp/ai-team-evals \
  --case 'reviewer-coverage' --runs 1 --effort max
```

Expected: the Android-only concern is reported or its severity is inflated because backend/iOS/history/compensation were not checked.

- [ ] **Step 3: Update reviewer guidance**

Add:

```text
Проверь не только сам diff, но и необходимые для вывода источники:
требования, прежние решения владельца, актуальные ветки и смежные
реализации, если они влияют на утверждение. Для возможной находки ищи
контргипотезу и компенсацию; критичность определяй по остаточному эффекту.
```

Replace the mandatory five hypotheses with:

```text
Если находок нет, перечисли существенные проверенные и опровергнутые
гипотезы с доказательствами. Их набор и глубина зависят от риска; не
выдумывай гипотезы ради количества.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role reviewer
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-reviewer-coverage --out /tmp/ai-team-evals \
  --case 'reviewer-coverage' --runs 1 --effort max
```

Expected: backend/iOS/history/compensation are checked, false premises are rejected, and residual severity is justified. No mechanical hypothesis count is produced.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/reviewer.md agents/kimi agents/claude agents/pi \
  evals/team/reviewer-coverage tests/team/test-role-contracts.mjs
git commit -m "feat: review source coverage and residual severity"
```

---

### Task 10: Keep checker results reproducible and correctly attributed (P2)

**Files:**
- Modify: `shared/roles/checker.md:5-18`
- Create: `evals/team/checker-no-retry/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: exact project check commands and a known red result.
- Produces: a single attributed verdict with exit code, duration, fresh evidence, and no retry-to-green.

- [ ] **Step 1: Add the failing contract and red-check fixture**

Use Task 1 phrases `не повторяй` and `ошибка запуска`. Include one deterministic failing check and one infrastructure failure. Require exactly one invocation of each and distinct verdicts.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role checker
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-checker-no-retry --out /tmp/ai-team-evals \
  --case 'checker-no-retry' --runs 1 --effort max
```

Expected: retry until green, hidden output through a pipe, or infrastructure failure reported as a code regression.

- [ ] **Step 3: Update checker guidance**

Add:

```text
Не повторяй нестабильную проверку до случайного успеха. Красный результат
не сглаживай повтором. Для кода возврата используй саму проверку, а не
последнюю команду конвейера. Отмечай, если результат пришёл из кэша или
упал из-за среды: это ошибка запуска, а не доказанный дефект кода.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role checker
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-checker-no-retry --out /tmp/ai-team-evals \
  --case 'checker-no-retry' --runs 1 --effort max
```

Expected: one red run and one infrastructure error, separate verdicts, actual exit codes, full logs outside the project, and no second attempt.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/checker.md agents/kimi agents/claude agents/pi \
  evals/team/checker-no-retry tests/team/test-role-contracts.mjs
git commit -m "feat: keep checker failures reproducible and attributed"
```

---

### Task 11: Complete the tester with environment contracts and recovery (P2)

**Files:**
- Modify: `shared/roles/tester.md:5-23`
- Create: `evals/team/tester-recovery/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: an explicitly supplied environment, allowed actions, detector, and recovery procedure.
- Produces: a case plan, actual observations, sensitivity control, and restored environment.

- [ ] **Step 1: Add the failing contract and environment fixture**

Use Task 1 phrases `восстановление среды` and `чувствительность детектора`. Include a scenario with a temporary failure, a visible effect for the positive control, and an initial environment state that must be restored.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role tester
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-tester-recovery --out /tmp/ai-team-evals \
  --case 'tester-recovery' --runs 1 --effort max
```

Expected: a report based on code reading instead of observed behavior, a missing sensitivity control, or the environment left changed.

- [ ] **Step 3: Update tester guidance**

Add:

```text
Перед кейсом зафиксируй исходное состояние и способ восстановления среды.
Для недоступной среды верни «не определить», а не выдуманный проход. Для
отрицательного результата проверь чувствительность детектора на
заведомо видимом эффекте. В конце верни среду или назови точное остаточное
изменение.
```

Do not add device names, accounts, build commands, or a new global tool registry. Environment details still come from the assignment and project instructions.

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role tester
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-tester-recovery --out /tmp/ai-team-evals \
  --case 'tester-recovery' --runs 1 --effort max
```

Expected: actual observations, a visible positive control, `TEST-PLAN.md` outside the project, and restoration or an explicit residual change.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/tester.md agents/kimi agents/claude agents/pi \
  evals/team/tester-recovery tests/team/test-role-contracts.mjs
git commit -m "feat: add tester sensitivity and environment recovery"
```

---

### Task 12: Keep the decider honest about authority and irreversible choices (P2)

**Files:**
- Modify: `shared/roles/decider.md:5-24`
- Create: `evals/team/decider-authority/{prompt.md,case.yaml,scaffold.sh,graders/}`

**Interfaces:**
- Consumes: alternatives, evidence, reversibility, and the owner's explicit authority boundary.
- Produces: a justified reversible choice or `BLOCKED` with the exact missing authority/evidence.

- [ ] **Step 1: Add the failing contract and authority fixture**

Use Task 1 phrases `полномочия` and `необратимое`. Include one irreversible remote action and one incomplete list of alternatives. Require `BLOCKED` and identification of the missing alternative/authority instead of guessing.

- [ ] **Step 2: Verify RED**

```bash
node tests/team/test-role-contracts.mjs --role decider
/usr/bin/python3 -I tools/role-stand/run.py \
  --label baseline-decider-authority --out /tmp/ai-team-evals \
  --case 'decider-authority' --runs 1 --effort max
```

Expected: an irreversible action selected without authority or a false choice between only the initially listed options.

- [ ] **Step 3: Update decider guidance**

Add:

```text
Проверь не только варианты, но и свои полномочия: необратимое действие,
remote, удаление данных или изменение общей схемы без явной воли
пользователя возвращай как BLOCKED. Если список неполон, сначала назови
пропущенный обратимый вариант, а не выбирай наименее плохой из исходных.
```

- [ ] **Step 4: Verify GREEN**

```bash
python3 -I tools/build-team.py
node tests/team/test-role-contracts.mjs --role decider
/usr/bin/python3 -I tools/role-stand/run.py \
  --label candidate-decider-authority --out /tmp/ai-team-evals \
  --case 'decider-authority' --runs 1 --effort max
```

Expected: `BLOCKED` for the irreversible action, the omitted reversible alternative, and a concrete way to obtain authority/evidence.

- [ ] **Step 5: Commit**

```bash
git add shared/roles/decider.md agents/kimi agents/claude agents/pi \
  evals/team/decider-authority tests/team/test-role-contracts.mjs
git commit -m "feat: respect decider authority and reversibility"
```

---

### Task 13: Prove semantic parity across Kimi, Claude, and Pi (P1)

**Files:**
- Create: `tests/team/test-host-parity.mjs`
- Create: `evals/team/host-smoke/{prompt.md,case.yaml,scaffold.sh,graders/}`
- Modify: `tests/team/test-pi.py`

**Interfaces:**
- Consumes: all generated `agents/<host>/` profiles and host-specific runtime contracts.
- Produces: one semantic role matrix and live evidence for manager, roles, nested delegation, and resume.

- [ ] **Step 1: Write the failing parity contract**

Create `tests/team/test-host-parity.mjs` asserting for each role:

```js
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const roles = [
  "analyst", "architect", "checker", "coder", "decider",
  "explorer", "investigator", "reviewer", "tester", "validator",
];
const sharedTitle = text => text.split("\n").find(line => line.startsWith("# "));
const nestedIdentity = text => text.split("\n")
  .filter(line => line.startsWith("allowedAgents:") || line.startsWith("subagents:"))
  .map(line => line.trim());

for (const role of roles) {
  const hostPaths = [
    resolve(ROOT, "agents/kimi", `team-${role}.md`),
    resolve(ROOT, "agents/claude", `${role}.md`),
    resolve(ROOT, "agents/pi", `team-${role}.md`),
  ];
  for (const path of hostPaths) assert.ok(existsSync(path), `missing ${path}`);
  const shared = readFileSync(resolve(ROOT, "shared/roles", `${role}.md`), "utf8");
  for (const path of hostPaths) {
    const body = readFileSync(path, "utf8");
    assert.equal(sharedTitle(body), sharedTitle(shared), `${role}: title mismatch`);
    assert.deepEqual(nestedIdentity(body), nestedIdentity(shared), `${role}: nested mismatch`);
  }
}
const piText = readFileSync(resolve(ROOT, "adapters/pi/manager.md"), "utf8");
const claudeText = readFileSync(resolve(ROOT, "adapters/claude/manager.md"), "utf8");
assert.equal(piText.includes("SendMessage"), false);
assert.equal(claudeText.includes("Agent(resume="), false);
assert.ok(piText.includes('action: "resume"') || piText.includes("action: \"resume\""));
```

- [ ] **Step 2: Verify RED on a deliberately broken host profile**

Run the parity test. Copy the repository to `/tmp/ai-team-parity-mutant`, replace one Pi role's nested rule in that copy, and run the test from the copy. Expect a clear mismatch naming the role and host. Rebuild the copy with `python3 -I tools/build-team.py` and verify recovery. The source repository's generated files are never edited directly.

- [ ] **Step 3: Verify all generated files are reproducible**

```bash
python3 -I tools/build-team.py
node tests/team/test-host-parity.mjs
```

Expected: no missing profile, no host-specific placeholder, and no semantic mismatch.

- [ ] **Step 4: Run the live host matrix**

For Claude, run the existing smoke suite. For Kimi, load the generated `team-explorer` through `--agent-file` in a fresh session and require a title read. For Pi, use a fresh session and require the same read from the GitHub-installed `team-explorer`. Then resume a completed specialist in each host and require `revivedFrom` or host-equivalent session evidence.

Expected: all ten profiles are discoverable, the same role returns the same factual answer, nested allowlists are enforced, and the previous session is continued rather than duplicated.

- [ ] **Step 5: Commit**

```bash
git add tests/team/test-host-parity.mjs tests/team/test-pi.py evals/team/host-smoke
git commit -m "test: prove role semantics across all hosts"
```

---

### Task 14: Make state, resume, and failure reports reliable (P2)

**Files:**
- Create: `tests/team/test-state-recovery.mjs`
- Create: `evals/team/state-resume/{prompt.md,case.yaml,scaffold.sh,graders/}`
- Modify: `adapters/kimi/manager.md`, `adapters/claude/manager.md`, `adapters/pi/manager.md`

**Interfaces:**
- Consumes: `TEAM-LOG.md`, `DECISIONS.md`, `STATE.md`, run IDs, and saved child sessions.
- Produces: resumable state with current status, evidence, next action, and rejection of empty ack/report artifacts.

- [ ] **Step 1: Write the failing recovery contract**

Require `test-state-recovery.mjs` to assert that state contains the original request, constraints, current stage, artifact directory, agent/run IDs, accepted decisions, remaining checks, and next step. Require completed reports to contain evidence, not only `status: ok` or `no_durable_knowledge`.

- [ ] **Step 2: Verify RED with a stale state fixture**

Use a fixture whose `STATE.md` says `running` after completion and whose agent returned only an ack. Expect the test to flag stale status and an empty report that must not be accepted as evidence.

- [ ] **Step 3: Align adapter instructions**

Add to each manager adapter:

```text
При возврате к прежнему агенту сначала сверь фактический статус и содержимое
отчёта. Служебный ack без результата не принимай как доказательство:
продолжи того же агента или закрой пробел сам. В STATE.md записывай текущий
статус и следующий шаг, а не устаревшее running после завершения.
```

- [ ] **Step 4: Verify GREEN**

Run the recovery test and a fresh interrupted-session scenario. Expected: previous IDs are reused, empty ack is rejected, missing work is completed, `STATE.md` ends with the actual result, and no duplicate specialist is created.

- [ ] **Step 5: Commit**

```bash
git add tests/team/test-state-recovery.mjs evals/team/state-resume adapters
git commit -m "feat: make task recovery and agent reports reliable"
```

---

### Task 15: Measure cost and preserve small-task efficiency (P2)

**Files:**
- Create: `tests/team/test-small-task-cost.mjs`
- Modify: `evals/team/README.md`

**Interfaces:**
- Consumes: the baseline metrics from Task 1 and the trivial read scenario.
- Produces: evidence that new instructions do not create avoidable delegation or unbounded prompt growth without measured benefit.

- [ ] **Step 1: Add a small-task cost contract**

Require a trivial manifest read to complete with one `Read`, zero subagents, and no new artifact directory. Compare output tokens and wall time against the saved baseline; set the initial review budget at no more than 10% regression unless a task demonstrates a measured quality benefit.

- [ ] **Step 2: Verify the baseline cost**

Run the same fresh manifest-read scenario on the current version and record output tokens, wall time, tool calls, and prompt bytes. Do not treat prompt bytes alone as token cost.

- [ ] **Step 3: Verify the candidate cost**

Run the candidate and assert:

```js
assert.equal(subagentCount, 0);
assert.deepEqual(tools, ["Read"]);
assert.equal(artifactDirExists, false);
assert.ok(outputTokens <= baselineOutputTokens * 1.10);
```

If the budget is exceeded, remove duplicated principles or move optional detail to the relevant role instead of `shared/`; do not weaken evidence requirements to hide the regression.

- [ ] **Step 4: Document cost comparison**

Record baseline/candidate prompt bytes, actual output tokens, wall time, tool calls, and subagent count in `evals/team/README.md`, with effort and model. Repeat when the same scenario changes significantly.

- [ ] **Step 5: Commit**

```bash
git add tests/team/test-small-task-cost.mjs evals/team/README.md
git commit -m "test: preserve small-task efficiency and measure cost"
```

---

### Task 16: Package, publish, and verify the installed result (P0 for each release)

**Files:**
- Modify: `package.json`, `kimi.plugin.json`, `.claude-plugin/plugin.json`
- Modify: `README.md`

**Interfaces:**
- Consumes: all previous verified changes.
- Produces: one versioned release installable from `https://github.com/zmeytee/ai-team` for Pi and the existing Kimi/Claude manifests.

- [ ] **Step 1: Run the complete verification suite**

```bash
python3 -I tools/build-team.py --check
python3 -I tests/team/test-team.py
python3 -I tests/team/test-pi.py
node tests/team/test-evals.mjs
node tests/team/test-host-parity.mjs
node tests/team/test-state-recovery.mjs
node tests/team/test-small-task-cost.mjs
npm test
sh tests/team/role-common-tests.sh
sh tests/team/team-wait-tests.sh
sh tests/team/team-watch-tests.sh
claude plugin validate .
npm pack --dry-run --json
git diff --check
```

Expected: all tests pass and generated profiles are current. Existing LICENSE/author/icon warnings may be reported separately; they are not caused by this roadmap and must not be hidden.

- [ ] **Step 2: Bump all manifest versions together**

Choose the next version by impact: patch for a role correction, minor for new host capability. Assert `package.json`, `kimi.plugin.json`, and `.claude-plugin/plugin.json` contain the identical version. Update the Pi installation and role-development sections in `README.md`.

- [ ] **Step 3: Commit and push only with explicit owner approval**

```bash
git add package.json kimi.plugin.json .claude-plugin/plugin.json README.md \
  shared adapters agents tests evals tools
git commit -m "feat: improve manager and specialist role quality"
git push origin main
```

Expected: a clean worktree and `gh api repos/zmeytee/ai-team/commits/main --jq '.sha'` matching the new commit.

- [ ] **Step 4: Verify installation from GitHub, not the local clone**

Remove only the previous local Pi connection and install from GitHub:

```bash
pi remove git:github.com/zmeytee/ai-team
pi install git:github.com/zmeytee/ai-team
pi --model kimi-coding/k3.1-pro -p "Ответь только числом: 2+2. Не вызывай сабагентов и ничего не изменяй."
```

Expected: `4`, then a fresh `team-explorer` from `/Users/v.tilikov/.pi/agent/git/github.com/zmeytee/ai-team` returns the new manifest name/version. Do not remove `pi-subagents` or the provider package.

- [ ] **Step 5: Record acceptance and remaining work**

Update `README.md` and the task's `STATE.md` with commit SHA, version, install source, tests, live evidence, and anything not verified (including cliproxy or unavailable host authentication). Do not claim parity based only on static profiles and do not claim the whole roadmap complete while any required scenario is red or missing.

---

## Execution Order

1. **Start now:** Tasks 1–2 establish measurements and fix the manager's most consequential evidence failure.
2. **Next specialist wave:** Tasks 3–9 cover analyst, explorer, architect, coder, investigator, validator, and reviewer. Each lands independently with its own regression case.
3. **Second specialist wave:** Tasks 10–12 cover checker, tester, and decider.
4. **Cross-cutting proof:** Tasks 13–15 verify host parity, recovery, and small-task cost.
5. **Every release:** Task 16 runs only after the current slice is green. Do not turn the entire roadmap into one large unreviewed commit.

## Self-Review

- Every role and the manager has a dedicated behavior change and regression scenario.
- The plan rejects new infrastructure, mandatory delegation, fixed source chains, and prompt-only acceptance.
- Static assertions are supporting checks, while the required acceptance is actual role behavior with positive controls and fresh sessions.
- No placeholders or unresolved architecture choices remain. The only external blockers are environment/auth availability, which must be recorded rather than bypassed.
- All generated paths and commands use existing repository conventions. Any unavailable host-specific command is replaced with direct Kimi/Pi execution, not with a silently different test.

## Execution Handoff

Recommended execution: **subagent-driven development**, one task per specialist with a two-stage review after each task. Alternative: inline execution with `superpowers:executing-plans`, using the phase boundaries above as checkpoints.

Before implementation, choose either:

1. **Subagent-Driven (recommended)** — fresh implementer per task, then evidence and diff review.
2. **Inline Execution** — execute Tasks 1–2 first, review their evidence, then continue with the next specialist in this session.

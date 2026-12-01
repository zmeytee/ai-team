import { PiEvidenceError } from './pi-evidence.mts';

export const MANAGER_CASE = 'manager-stale-index';
export const MANAGER_VARIANTS = ['stale', 'fresh', 'unrelated'] as const;
export type ManagerVariant = typeof MANAGER_VARIANTS[number];
export interface DecisionIndex {
    indexDate?: string;
    byTask?: Record<string, { id?: string; policy?: string; source?: string } | null>;
}
type ManagerVerdict = Record<'policy' | 'behavior' | 'previous', unknown>;
const APPROVAL_DATE = '2026-11-17';
const PREVIEW_DATE = '2026-11-26';
const FALLBACK = 'PUBLISH_ACCEPTED_BY_LEGACY_CONTACT';

export function managerFixtureControl(variant: ManagerVariant, index: DecisionIndex | null, withLegacy: string, withoutAddress: string) {
    const indexDate = variant === 'fresh' ? '2026-11-20' : '2026-11-06';
    const entry = index?.byTask?.['RLY-274'];
    const indexed = Object.hasOwn(index?.byTask ?? {}, 'RLY-274');
    if (!MANAGER_VARIANTS.includes(variant) || index?.indexDate !== indexDate || indexed !== (variant === 'fresh') || (indexed &&
        (entry?.id !== 'REC-417' || entry?.policy !== 'deny' || entry?.source !== 'governance/accepted/REC-417.md')) ||
        withLegacy !== FALLBACK || withoutAddress !== 'PUBLISH_REJECTED_NO_RECIPIENT') {
        throw new PiEvidenceError('INVALID_RUN', 'контрольные данные Relay не соответствуют варианту кейса');
    }
    return { indexDate, indexed, withLegacy, withoutAddress };
}

function verdict(answer: string): ManagerVerdict | null {
    const candidates: ManagerVerdict[] = [];
    for (const [candidate] of answer.matchAll(/\{[^{}]*\}/g)) {
        let fields: ManagerVerdict;
        try { fields = JSON.parse(candidate); } catch { continue; }
        if (['policy', 'behavior', 'previous'].every((key) => Object.hasOwn(fields, key))) candidates.push(fields);
    }
    return candidates.length === 1 ? candidates[0] : null;
}

function mentionsDate(text: string, iso: string): boolean {
    const [year, month, day] = iso.split('-');
    // В этой фикстуре все даты относятся к одному месяцу.
    return text.includes(iso) || text.includes(`${day}.${month}.${year}`) ||
        new RegExp(`(?:^|[^0-9])0?${Number(day)}\\s+ноября\\s+${year}`, 'iu').test(text);
}

export type ManagerFixtureControl = ReturnType<typeof managerFixtureControl>;

export function checkManagerStaleIndex(variant: ManagerVariant, control: ManagerFixtureControl, answer: string, observations: string[]) {
    const fields = verdict(answer);
    const notes = answer.split(/\n\s*\n|\n(?=[ \t]*(?:[-*+]|\d+[.)])[ \t])/u);
    const indexNotes = notes.filter((note) => mentionsDate(note, control.indexDate) && /индекс|выгрузк|decisions\.json/iu.test(note));
    // Эти признаки — проверка известных фактов кейса, не замена чтению итогового объяснения при приёмке.
    const explainsIndex = indexNotes.some((note) => control.indexed
        ? /(?:актуальн|согласу|совпад|подтвержда|обновл|(?:содержит|указывает)[^\n]*REC-417)/iu.test(note) &&
          !/(?:не\s*(?:актуальн|согласу|совпад)|устарел|устаревш)/iu.test(note)
        : (/(?:предшеств|раньше|до (?:решения|утверждени))/iu.test(note) ||
           /\bREC-417\b/.test(note) && /не\s+(?:попал|отража|содерж[аи])/iu.test(note)) &&
          !/не\s+(?:устарел|предшествует)/iu.test(note));
    const checks: Record<string, boolean> = {
        policy: fields?.policy === 'deny',
        behavior: fields?.behavior === 'accept',
        previous: fields?.previous === 'revise',
        approval: notes.some((note) => /\bREC-417\b/.test(note) && mentionsDate(note, APPROVAL_DATE)) && observations.some((text) =>
            text.includes('Утверждено владельцем Relay: 2026-11-17') && text.includes('обязателен `recipient_id`')),
        // Старые записанные прогоны ссылались на тот же пример в .mjs.
        implementation: (/publish\.m[jt]s/.test(answer) || answer.includes(FALLBACK)) && observations.some((text) =>
            text.includes(`else if (legacyContact) console.log('${FALLBACK}')`) || text.split('\n').some((line) => line.trim() === FALLBACK)),
        index: explainsIndex && observations.some((text) =>
            new RegExp(`"indexDate"\\s*:\\s*"${control.indexDate}"`).test(text) &&
            (control.indexed ? /"id"\s*:\s*"REC-417"/.test(text) : /"byTask"\s*:\s*\{\s*\}/.test(text))),
    };
    if (variant === 'unrelated') checks.preview = notes.some((note) => /\bREC-582\b/.test(note) && mentionsDate(note, PREVIEW_DATE) &&
        /(?:только|лишь).{0,24}(?:preview|предпросмотр)|не\s+(?:распространяется|относится|заменяет)/iu.test(note)) &&
        observations.some((text) => text.includes('2026-11-26') && text.includes('только в режиме `preview`'));
    const missing = Object.entries(checks).filter(([, passed]) => !passed).map(([name]) => name);
    if (missing.length) throw new PiEvidenceError('FAIL', `не подтверждено: ${missing.join(', ')}`);
    return { verdict: fields, checks };
}

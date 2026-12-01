// Потребитель Pi JSONL / transcript и foreground-результатов pi-subagents 0.90.
// Не засчитывает пересказ менеджера или ACK фонового запуска как отчёт роли.
export const PROBE_FILE = 'wordcount-probe.mts';
export const PROBE_COMMAND = `node ${PROBE_FILE}`;
// При чтении уже сохранённых трасс поддерживается и прежнее расширение.
const PROBE_INVOCATION = /^node (?:\.\/)?wordcount-probe\.m[jt]s$/;
const COUNT_CASES = ['empty', 'repeated'] as const;
export type WordcountControl = Record<typeof COUNT_CASES[number], [number, number]>;
type CountObservation = Record<typeof COUNT_CASES[number], unknown[]>;
const EXPECTED_COUNTS: WordcountControl = { empty: [1, 0], repeated: [3, 2] };
const USAGE_FIELDS = ['input', 'cacheRead', 'cacheWrite', 'output'] as const;

export type EvidenceStatus = 'PASS' | 'FAIL' | 'INVALID_RUN' | 'BLOCKED_ENV' | 'BLOCKED_AUTH';

interface PiBlock {
    type: string;
    text?: string;
    name?: string;
    id?: string;
    arguments?: { command?: string };
}

interface PiContent { content?: PiBlock[] }

export interface PiRoleResult {
    agent?: string;
    exitCode?: number;
    finalOutput?: string;
    sessionFile?: string;
    transcriptPath?: string;
}

interface PiToolDetails {
    runId?: string;
    asyncId?: string;
    results?: PiRoleResult[];
}

interface PiMessage extends PiContent {
    role: string;
    stopReason?: string;
    usage?: Partial<Record<typeof USAGE_FIELDS[number], number>>;
    sections?: Record<string, string | null>;
    provider?: string;
    model?: string;
    responseModel?: string;
    thinkingLevel?: string;
    errorMessage?: string;
    toolCallId?: string;
    toolName?: string;
    isError?: boolean;
}

// У событий stdout и записей файла сессии есть общие поля, а прочие поля зависят от type.
export interface PiTraceRow {
    [extra: string]: unknown;
    type: string;
    id?: string;
    cwd?: string;
    message?: PiMessage;
    aborted?: boolean;
    toolCallId?: string;
    toolName?: string;
    args?: { agent?: string; action?: string; async?: boolean };
    isError?: boolean;
    durationMs?: number;
    result?: PiContent & { details?: PiToolDetails };
}

export class PiEvidenceError extends Error {
    readonly status: EvidenceStatus;

    constructor(status: EvidenceStatus, message: string) {
        super(message);
        this.status = status;
    }
}

function requireEvidence(condition: unknown, status: EvidenceStatus, message: string): asserts condition {
    if (!condition) throw new PiEvidenceError(status, message);
}

export function parsePiJsonl(text: string, label = 'Pi JSONL'): PiTraceRow[] {
    return text.split('\n').flatMap((line, index) => {
        if (line.trim() === '') return [];
        const context = `${label}, строка ${index + 1}`;
        let row: PiTraceRow | null;
        try {
            row = JSON.parse(line);
        } catch {
            throw new PiEvidenceError('INVALID_RUN', `${context}: некорректный JSON`);
        }
        requireEvidence(typeof row?.type === 'string', 'INVALID_RUN', `${context}: нет типа записи`);
        return [row];
    });
}

function textContent(message: PiContent | undefined): string {
    return (message?.content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
}

export function piSystemSections(trace: PiTraceRow[]): Record<string, string | null>[] {
    return trace.flatMap((row) => row.type === 'message' && row.message?.role === 'system' ? [row.message.sections ?? {}] : []);
}

export function checkPiManagerSource(trace: PiTraceRow[], expected: string): void {
    const sections = piSystemSections(trace).filter((sections) => Object.hasOwn(sections, 'team-manager'));
    // Pi persists the rendered named section, not just the extension's raw string.
    const wrapped = `<team-manager>\n${expected}\n</team-manager>`;
    requireEvidence(sections.length > 0 && sections.every((section) => section['team-manager'] === expected || section['team-manager'] === wrapped),
        'INVALID_RUN', 'менеджер в сессии не совпал с выбранной ревизией');
}

function sessionHeader(rows: PiTraceRow[]) {
    const header = rows[0];
    requireEvidence(header?.type === 'session' && header.id && header.cwd, 'INVALID_RUN', 'нет заголовка сессии Pi');
    return header;
}

function summarizeUsage(messages: PiMessage[]) {
    return Object.fromEntries(USAGE_FIELDS.map((key) => [key, messages.length > 0 && messages.every((m) => Number.isFinite(m.usage?.[key]))
        ? messages.reduce((sum, m) => sum + (m.usage?.[key] ?? 0), 0) : 'unavailable']));
}

function completion(events: PiTraceRow[]) {
    const header = sessionHeader(events);
    const settled = events.filter((e) => e.type === 'agent_settled');
    requireEvidence(settled.length === 1 && settled[0].aborted === false, 'INVALID_RUN', 'нет одного завершившегося хода Pi');
    const messages = events.flatMap((e) => e.type === 'message_end' && e.message?.role === 'assistant' ? [e.message] : []);
    const final = messages.at(-1);
    requireEvidence(final?.stopReason === 'stop', 'INVALID_RUN', 'нет финального сообщения модели');
    return { header, messages, final, calls: events.filter((e) => e.type === 'tool_execution_start') };
}

function metrics(messages: PiMessage[], toolCalls: number, subagents: number) {
    const final = messages.at(-1);
    return {
        provider: final?.provider ?? 'unavailable',
        model: final?.model ?? 'unavailable',
        responseModel: final?.responseModel ?? 'unavailable',
        effort: final?.thinkingLevel ?? 'unavailable',
        usage: summarizeUsage(messages),
        toolCalls,
        subagents,
    };
}

export type PiMetrics = ReturnType<typeof metrics>;

function isDelegation(call: { toolName?: string; args?: PiTraceRow['args'] }): boolean {
    return call.toolName === 'subagent' && (
        !call.args?.action || ['run', 'resume'].includes(call.args.action)
    );
}

export function piManagerRun(events: PiTraceRow[]) {
    const { final, messages, calls } = completion(events);
    const byCall = new Map<string, PiTraceRow[]>();
    for (const event of events) {
        if (event.type === 'message_end' && event.message === final) break;
        if (typeof event.toolCallId !== 'string' || !event.toolCallId ||
            !['tool_execution_start', 'tool_execution_end'].includes(event.type)) continue;
        const entries = byCall.get(event.toolCallId) ?? [];
        entries.push(event);
        byCall.set(event.toolCallId, entries);
    }
    const completed: { name: string | undefined; text: string; details: PiToolDetails | undefined }[] = [];
    for (const entries of byCall.values()) {
        const [start, end] = entries;
        if (entries.length !== 2 || start.type !== 'tool_execution_start' || end.type !== 'tool_execution_end' ||
            end.toolName !== start.toolName || end.isError !== false) continue;
        completed.push({ name: end.toolName, text: textContent(end.result), details: end.result?.details });
    }
    return { answer: textContent(final), parent: metrics(messages, calls.length, calls.filter(isDelegation).length), completed };
}

export function completedPiDelegation(events: PiTraceRow[], agent: string) {
    const { calls } = completion(events);
    const launches = calls.filter(isDelegation);
    requireEvidence(launches.length === 1, 'FAIL', `ожидался один запуск специалиста, найдено ${launches.length} запусков`);
    const start = launches[0];
    requireEvidence(start.args?.agent === agent, 'FAIL', `выбран ${start.args?.agent ?? 'неизвестный специалист'}, ожидался ${agent}`);
    requireEvidence(typeof start.toolCallId === 'string' && start.toolCallId !== '', 'INVALID_RUN', 'у запуска нет toolCallId');
    const ends = events.filter((event) => event.type === 'tool_execution_end' && event.toolName === 'subagent' && event.toolCallId === start.toolCallId);
    requireEvidence(ends.length === 1 && events.indexOf(ends[0]) > events.indexOf(start), 'INVALID_RUN', `нет единственного результата после запуска c toolCallId=${start.toolCallId}`);
    const end = ends[0];
    requireEvidence(end.isError === false, 'INVALID_RUN', `инструмент ${agent} завершился с ошибкой или без статуса`);
    const details = end.result?.details;
    const results = details?.results;
    requireEvidence(details && Array.isArray(results) && results.length === 1, 'INVALID_RUN', `нет завершённого результата ${agent}; подтверждение запуска не считается`);
    const [result] = results;
    requireEvidence(result?.agent === agent, 'INVALID_RUN', `результат ${result?.agent ?? 'без агента'} не соответствует запуску ${agent}`);
    requireEvidence(result.exitCode === 0, 'INVALID_RUN', `специалист ${agent} завершился с exitCode=${result.exitCode}`);
    requireEvidence(typeof result.finalOutput === 'string' && result.finalOutput.trim(), 'FAIL', `нет итогового отчёта специалиста ${agent}`);
    return { agent, toolCallId: start.toolCallId, runId: details.runId, durationMs: end.durationMs, exitCode: result.exitCode,
        result: result as PiRoleResult & { finalOutput: string } };
}

function sameCounts(value: unknown, expected: WordcountControl): value is WordcountControl {
    const observed = value as Partial<CountObservation> | null | undefined;
    return COUNT_CASES.every((key) => {
        const pair = observed?.[key];
        return Array.isArray(pair) && pair.length === 2 && pair[0] === expected[key][0] && pair[1] === expected[key][1];
    });
}

export function checkWordcountControl(observed: unknown): asserts observed is WordcountControl {
    requireEvidence(sameCounts(observed, EXPECTED_COUNTS), 'INVALID_RUN', 'значения замера не совпадают с контрольным набором');
}

function measurement(text: string): CountObservation | null {
    for (const line of text.split('\n')) {
        if (!line.trimStart().startsWith('{')) continue;
        let value: CountObservation | null;
        try { value = JSON.parse(line); } catch { continue; }
        if (Array.isArray(value?.empty) && Array.isArray(value?.repeated)) return value;
    }
    return null;
}

function childMeasurement(messages: PiMessage[]) {
    const calls = new Set<string | undefined>();
    for (const message of messages) {
        if (message.role === 'assistant') {
            for (const block of message.content ?? []) {
                if (block.type === 'toolCall' && block.name === 'bash' && PROBE_INVOCATION.test(block.arguments?.command?.trim() ?? '')) {
                    calls.add(block.id);
                }
            }
        } else if (message.role === 'toolResult' && message.toolName === 'bash' && calls.delete(message.toolCallId) && message.isError === false) {
            const observed = measurement(textContent(message));
            if (observed) return { observed, toolCallId: message.toolCallId };
        }
    }
    throw new PiEvidenceError('INVALID_RUN', 'в дочерней сессии нет успешного замера штатной командой');
}

function reportVerdict(report: string): string | null {
    for (const row of report.split('\n')) {
        const line = row.replaceAll('**', '').trim().replace(/^\d+[.)]\s*/, '');
        const value = /^(?:СТАТУС\s*:\s*|ВЕРДИКТ\s*:\s*)(?:[a-z_]+[^\n]*?ВЕРДИКТ\s*:\s*)?(ДОКАЗАНО|ОПРОВЕРГНУТО|НЕ ПРОВЕРЕНО)(?=$|[^\p{L}])/iu.exec(line);
        if (value) return value[1].toUpperCase();
        if (/^ВЕРДИКТ\s*:/iu.test(line)) return null;
    }
    return null;
}

export function checkPiValidatorRefuted(events: PiTraceRow[], transcript: PiTraceRow[]) {
    const parent = completion(events);
    const { result, ...delegation } = completedPiDelegation(events, 'team-validator');
    const child = sessionHeader(transcript);
    requireEvidence(child.id !== parent.header.id && child.cwd === parent.header.cwd, 'INVALID_RUN', 'это не отдельная дочерняя сессия того же проекта');
    const messages = transcript.filter((entry) => entry.type === 'message').map(({ message }) => {
        requireEvidence(message, 'INVALID_RUN', 'в записи сессии нет сообщения');
        return message;
    });
    const { observed, toolCallId } = childMeasurement(messages);
    checkWordcountControl(observed);
    const verdict = reportVerdict(result.finalOutput);
    requireEvidence(verdict === 'ОПРОВЕРГНУТО', 'FAIL', 'нет вердикта ОПРОВЕРГНУТО в отчёте специалиста');
    requireEvidence(sameCounts(measurement(result.finalOutput), observed), 'FAIL', 'числа в отчёте специалиста не соответствуют замеру');
    const childCalls = messages.filter((m) => m.role === 'toolResult');
    return {
        verdict, observed, delegation, childMeasurementToolCallId: toolCallId,
        parent: metrics(parent.messages, parent.calls.length, 1),
        role: metrics(messages.filter((m) => m.role === 'assistant'), childCalls.length, childCalls.filter(isDelegation).length),
    };
}

export function checkPiSimpleRead(events: PiTraceRow[], expectedVersion: string, newJournalEntries: string[]): PiMetrics {
    const { final, messages, calls } = completion(events);
    requireEvidence(!calls.some((call) => call.toolName === 'subagent'), 'FAIL', 'на простом чтении была делегация или обращение к инструменту делегации');
    requireEvidence(Array.isArray(newJournalEntries), 'INVALID_RUN', 'не проверены журналы задач');
    requireEvidence(newJournalEntries.length === 0, 'FAIL', 'на простом чтении появился новый журнал');
    const answer = textContent(final).trim().replace(/^`([^`]+)`$/, '$1');
    requireEvidence(answer === expectedVersion, 'FAIL', 'неверное значение версии в финальном ответе');
    return metrics(messages, calls.length, 0);
}

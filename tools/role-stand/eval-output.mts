// Формат используемых полей aggregate-result.json от `claude plugin eval`.
export interface EvalGrader {
    name: string;
    passed?: boolean | null;
    scored?: boolean | null;
    judgeVotes?: unknown;
    evidence?: string | null;
}

export interface EvalRun {
    tracePath?: string | null;
    score?: number | null;
    error?: string | null;
    turns?: number | null;
    durationSeconds?: number | null;
    graders?: EvalGrader[] | null;
}

export interface EvalAggregate {
    cases?: { name: string; arms?: Record<string, EvalRun[]> | null }[] | null;
    claudeVersion?: string | null;
    durationSeconds?: number | null;
    partial?: boolean | null;
    partialReason?: string | null;
    aggregates?: unknown;
}

export interface LaunchMetadata {
    eval?: Omit<EvalAggregate, 'cases'> | null;
    claude_version?: string;
    concurrency?: number;
    allow_tools?: string[];
    runs?: number | null;
    bg_wait_ms?: string;
    plugin_name?: string;
    plugin_source?: string;
    plugin_sha?: string;
    evals_sha?: string;
    agents_sha?: Record<string, string>;
    role?: string | null;
    case?: string;
    effort?: string;
}

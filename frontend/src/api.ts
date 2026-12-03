// backend/src/*.ts 의 응답 타입과 맞춰 둔다 (git.ts, records.ts, testRunner.ts)

/** A: 추가, M: 수정, D: 삭제, R: 이름 변경/복사, C: 충돌(unmerged), ?: untracked */
export type ChangeKind = "A" | "M" | "D" | "R" | "C" | "?";

export interface CommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  email: string;
  date: string;
}

export interface RepoInfo {
  isRepo: boolean;
  path: string;
  root?: string;
  branch?: string | null;
  detached?: boolean;
  latestCommit?: CommitInfo | null;
}

export interface FileChange {
  path: string;
  origPath?: string;
  xy: string;
  status: ChangeKind;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface ChangesResponse {
  root: string;
  changes: FileChange[];
}

export interface FileDiff {
  root: string;
  file: string;
  status: ChangeKind | null;
  untracked: boolean;
  binary: boolean;
  additions: number;
  deletions: number;
  diff: string;
}

// ---------------------------------------------------------------- 테스트 (testRunner.ts)

export interface TestResult {
  command: string;
  exitCode: number | null; // 시간 초과 등으로 종료 코드가 없으면 null
  passed: boolean;
  timedOut: boolean;
  durationMs: number;
  output: string; // 마지막 200줄
}

export interface TestConfigStatus {
  root: string;
  configured: boolean;
  testCommand: string | null;
  timeoutSec: number | null;
  error: string | null;
}

export interface TestRunResponse {
  root: string;
  test: TestResult | null; // 테스트 명령이 설정되지 않았으면 null
}

// ---------------------------------------------------------------- 작업 기록 (records.ts)

export type RecordSource = "manual" | "agent-hook";

export interface RecordChange {
  path: string;
  origPath?: string;
  xy: string;
  status: ChangeKind;
  additions: number;
  deletions: number;
}

export interface WorkRecord {
  id: string;
  createdAt: string;
  title: string;
  reason: string;
  source: RecordSource;
  repo: { branch: string | null; head: string | null };
  changes: RecordChange[];
  patch: string;
  truncated: boolean;
  test: TestResult | null;
}

/** 목록용 요약: patch 만 빠져 있다 */
export type RecordSummary = Omit<WorkRecord, "patch">;

export interface RecordsResponse {
  root: string;
  records: RecordSummary[];
}

export interface CreateRecordBody {
  path: string;
  title: string;
  reason: string;
  runTests: boolean;
  source?: RecordSource;
}

// ---------------------------------------------------------------- 요청

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

async function get<T>(endpoint: string, params: Record<string, string>): Promise<T> {
  return parse<T>(await fetch(`${endpoint}?${new URLSearchParams(params)}`));
}

async function post<T>(endpoint: string, body: unknown): Promise<T> {
  return parse<T>(
    await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export const api = {
  repo: (path: string) => get<RepoInfo>("/api/repo", { path }),
  changes: (path: string) => get<ChangesResponse>("/api/changes", { path }),
  /** xy: 같은 경로가 여러 항목(예: "D " 와 "??")으로 나올 때 어느 항목의 diff 인지 지정 */
  diff: (path: string, file: string, xy?: string) =>
    get<FileDiff>("/api/diff", xy ? { path, file, xy } : { path, file }),

  records: (path: string) => get<RecordsResponse>("/api/records", { path }),
  record: (path: string, id: string) => get<WorkRecord>(`/api/records/${encodeURIComponent(id)}`, { path }),
  createRecord: (body: CreateRecordBody) => post<WorkRecord>("/api/records", body),

  testConfig: (path: string) => get<TestConfigStatus>("/api/tests/config", { path }),
  runTests: (path: string) => post<TestRunResponse>("/api/tests/run", { path }),
};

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

async function get<T>(endpoint: string, params: Record<string, string>): Promise<T> {
  const res = await fetch(`${endpoint}?${new URLSearchParams(params)}`);
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

export const api = {
  repo: (path: string) => get<RepoInfo>("/api/repo", { path }),
  changes: (path: string) => get<ChangesResponse>("/api/changes", { path }),
  /** xy: 같은 경로가 여러 항목(예: "D " 와 "??")으로 나올 때 어느 항목의 diff 인지 지정 */
  diff: (path: string, file: string, xy?: string) =>
    get<FileDiff>("/api/diff", xy ? { path, file, xy } : { path, file }),
};

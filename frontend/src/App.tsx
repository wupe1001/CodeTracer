import { FormEvent, useState } from "react";
import { api, ChangeKind, FileChange, FileDiff, RepoInfo } from "./api";
import DiffView from "./components/DiffView";

const LAST_PATH_KEY = "codetracer:lastPath";

const KIND_LABEL: Record<ChangeKind, string> = {
  A: "추가",
  M: "수정",
  D: "삭제",
  R: "이름 변경",
  "?": "새 파일(untracked)",
};

function readLastPath(): string {
  try {
    return localStorage.getItem(LAST_PATH_KEY) ?? "";
  } catch {
    return "";
  }
}

export default function App() {
  const [input, setInput] = useState(readLastPath);
  const [repoPath, setRepoPath] = useState("");
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(path: string) {
    setLoading(true);
    setError(null);
    setSelected(null);
    setDiff(null);
    setChanges([]);
    try {
      const info = await api.repo(path);
      setRepo(info);
      setRepoPath(path);
      try {
        localStorage.setItem(LAST_PATH_KEY, path);
      } catch {
        /* 저장 불가 환경은 무시 */
      }
      if (info.isRepo) setChanges((await api.changes(path)).changes);
    } catch (e) {
      setRepo(null);
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function openDiff(file: string) {
    setSelected(file);
    setDiffLoading(true);
    setError(null);
    try {
      setDiff(await api.diff(repoPath, file));
    } catch (e) {
      setDiff(null);
      setError((e as Error).message);
    } finally {
      setDiffLoading(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (input.trim()) load(input.trim());
  }

  return (
    <div className="app">
      <header>
        <h1>CodeTracer</h1>
        <form onSubmit={onSubmit} className="path-form">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="로컬 Git 저장소 경로 (예: C:\projects\my-repo 또는 /home/me/repo)"
            spellCheck={false}
          />
          <button type="submit" disabled={loading || !input.trim()}>
            {loading ? "불러오는 중…" : "열기"}
          </button>
          {repo?.isRepo && (
            <button type="button" className="secondary" onClick={() => load(repoPath)} disabled={loading}>
              새로고침
            </button>
          )}
        </form>
      </header>

      {error && <div className="error">{error}</div>}

      {repo && !repo.isRepo && (
        <div className="card warn">
          <strong>{repo.path}</strong> 는 Git 저장소가 아닙니다.
        </div>
      )}

      {repo?.isRepo && (
        <section className="card repo-info">
          <div className="row">
            <span className="label">저장소</span>
            <code>{repo.root}</code>
          </div>
          <div className="row">
            <span className="label">브랜치</span>
            <span className="badge">{repo.branch ?? "(detached HEAD)"}</span>
          </div>
          <div className="row">
            <span className="label">최신 커밋</span>
            {repo.latestCommit ? (
              <span>
                <code title={repo.latestCommit.hash}>{repo.latestCommit.shortHash}</code>{" "}
                {repo.latestCommit.message}
                <span className="muted">
                  {" "}
                  — {repo.latestCommit.author}, {new Date(repo.latestCommit.date).toLocaleString()}
                </span>
              </span>
            ) : (
              <span className="muted">아직 커밋이 없습니다.</span>
            )}
          </div>
        </section>
      )}

      {repo?.isRepo && (
        <main className="workspace">
          <aside className="card changes">
            <h2>변경 파일 ({changes.length})</h2>
            {changes.length === 0 && <p className="muted">변경 사항이 없습니다.</p>}
            <ul>
              {changes.map((c) => (
                <li key={c.path}>
                  <button
                    className={`file ${selected === c.path ? "active" : ""}`}
                    onClick={() => openDiff(c.path)}
                    title={`${KIND_LABEL[c.status]} (git: "${c.xy}")`}
                  >
                    <span className={`kind kind-${c.status === "?" ? "U" : c.status}`}>
                      {c.status === "?" ? "U" : c.status}
                    </span>
                    <span className="file-path">
                      {c.origPath ? `${c.origPath} → ` : ""}
                      {c.path}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>

          <section className="card diff-panel">
            {!selected && <p className="muted">왼쪽에서 파일을 선택하면 diff가 표시됩니다.</p>}
            {selected && (
              <>
                <h2>
                  <span className="file-path">{selected}</span>
                  {diff && !diffLoading && (
                    <span className="stats">
                      <span className="plus">+{diff.additions}</span>{" "}
                      <span className="minus">-{diff.deletions}</span>
                    </span>
                  )}
                </h2>
                {diffLoading ? <p className="muted">diff 불러오는 중…</p> : diff && <DiffView data={diff} />}
              </>
            )}
          </section>
        </main>
      )}
    </div>
  );
}

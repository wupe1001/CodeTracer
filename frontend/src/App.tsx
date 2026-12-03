import { FormEvent, useRef, useState } from "react";
import { api, FileChange, FileDiff, RepoInfo, WorkRecord } from "./api";
import DiffView from "./components/DiffView";
import RecordForm from "./components/RecordForm";
import RecordsTab from "./components/RecordsTab";
import { changeKey, KIND_LABEL, kindClass } from "./kinds";

const LAST_PATH_KEY = "codetracer:lastPath";

type Tab = "changes" | "records";

const TODAY = new Date().toLocaleDateString("ko-KR", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "long",
});

/** 줄 수 통계에 대한 한 줄 논평 */
function verdict(d: FileDiff): string {
  if (d.binary) return "읽을 수 없는 것은 판단할 수도 없습니다.";
  if (d.additions === 0 && d.deletions === 0) return "아무 일도 없었습니다. 공식적으로는.";
  if (d.additions === 0) return "순수한 삭제. 이 프로젝트에서 가장 생산적인 순간입니다.";
  if (d.deletions === 0) return "순수한 증가. 언젠가 누군가 이걸 지울 겁니다.";
  if (d.deletions > d.additions) return "늘린 것보다 지운 게 많습니다. 바람직합니다.";
  return "조금 고치고 더 많이 보탰습니다. 늘 그렇듯.";
}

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
  const [selected, setSelected] = useState<FileChange | null>(null);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [loading, setLoading] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("changes");
  const [recordId, setRecordId] = useState<string | null>(null);
  /** 재조사·기록 저장 때 올려서 기록 목록과 테스트 설정을 다시 읽게 한다 */
  const [reloadToken, setReloadToken] = useState(0);

  // 요청 순번: 응답이 도착했을 때 순번이 최신이 아니면(그사이 새 요청이 나갔으면) 무시한다
  const loadSeq = useRef(0);
  const diffSeq = useRef(0);

  async function load(path: string) {
    const id = ++loadSeq.current;
    diffSeq.current++; // 진행 중인 diff 요청 응답도 무효화
    if (path !== repoPath) setRecordId(null); // 다른 저장소면 열린 기록 닫기
    setReloadToken((n) => n + 1);
    setLoading(true);
    setDiffLoading(false);
    setError(null);
    setSelected(null);
    setDiff(null);
    setChanges([]);
    try {
      const info = await api.repo(path);
      if (id !== loadSeq.current) return;
      setRepo(info);
      setRepoPath(path);
      try {
        localStorage.setItem(LAST_PATH_KEY, path);
      } catch {
        /* 저장 불가 환경은 무시 */
      }
      if (info.isRepo) {
        const res = await api.changes(path);
        if (id !== loadSeq.current) return;
        setChanges(res.changes);
      }
    } catch (e) {
      if (id !== loadSeq.current) return;
      setRepo(null);
      setError((e as Error).message);
    } finally {
      if (id === loadSeq.current) setLoading(false);
    }
  }

  async function openDiff(change: FileChange) {
    const id = ++diffSeq.current;
    setSelected(change);
    setDiffLoading(true);
    setError(null);
    try {
      const d = await api.diff(repoPath, change.path, change.xy);
      if (id !== diffSeq.current) return;
      setDiff(d);
    } catch (e) {
      if (id !== diffSeq.current) return;
      setDiff(null);
      setError((e as Error).message);
    } finally {
      if (id === diffSeq.current) setDiffLoading(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (input.trim()) load(input.trim());
  }

  /** 기록 저장 성공 → "작업 기록" 탭으로 가서 방금 만든 기록 열기 */
  function onRecordSaved(record: WorkRecord) {
    setReloadToken((n) => n + 1);
    setRecordId(record.id);
    setTab("records");
  }

  return (
    <div className="app">
      <header className="masthead">
        <div className="masthead-meta">
          <span>최종판 · AI Agent 작업 기록부</span>
          <span>{TODAY}</span>
        </div>
        <h1>CodeTracer</h1>
        <p className="tagline">누가, 언제, 무엇을 망가뜨렸는가 — 그리고 왜 아무도 기억하지 못하는가</p>
      </header>

      <form onSubmit={onSubmit} className="path-form">
        <label htmlFor="repo-path" className="smallcaps">
          사건 현장
        </label>
        <input
          id="repo-path"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="저장소 경로를 적으십시오. 코드는 스스로 자백하지 않습니다."
          spellCheck={false}
        />
        <button type="submit" disabled={loading || !input.trim()}>
          {loading ? "조사 중…" : "열람"}
        </button>
        {repo?.isRepo && (
          <button type="button" className="secondary" onClick={() => load(repoPath)} disabled={loading}>
            재조사
          </button>
        )}
      </form>

      {error && (
        <div className="notice error">
          <span className="smallcaps">오류</span> {error}
          <em> — 예상했던 일입니다.</em>
        </div>
      )}

      {!repo && !error && (
        <p className="empty-hero">
          아직 아무것도 열람하지 않았습니다.
          <br />
          <em>모르는 게 약일 수도 있습니다.</em>
        </p>
      )}

      {repo && !repo.isRepo && (
        <div className="notice warn">
          <code>{repo.path}</code> 는 Git 저장소가 아닙니다. <em>기록이 없으면 책임도 없죠.</em>
        </div>
      )}

      {repo?.isRepo && (
        <section className="dossier">
          <h2 className="section-title">
            <span>사건 개요</span>
          </h2>
          <dl>
            <dt>저장소</dt>
            <dd>
              <code>{repo.root}</code>
            </dd>
            <dt>브랜치</dt>
            <dd>
              {repo.branch ? (
                <span className="stamp">{repo.branch}</span>
              ) : (
                <span className="stamp stamp-red">detached HEAD — 길을 잃음</span>
              )}
            </dd>
            <dt>최후의 커밋</dt>
            <dd>
              {repo.latestCommit ? (
                <>
                  <q>{repo.latestCommit.message}</q>
                  <span className="byline">
                    <code title={repo.latestCommit.hash}>{repo.latestCommit.shortHash}</code> ·{" "}
                    {repo.latestCommit.author} · {new Date(repo.latestCommit.date).toLocaleString("ko-KR")}
                  </span>
                </>
              ) : (
                <em className="muted">커밋 없음. 순수했던 시절입니다.</em>
              )}
            </dd>
          </dl>
        </section>
      )}

      {repo?.isRepo && (
        <nav className="tabs" role="tablist" aria-label="보기 전환">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "changes"}
            className={`tab ${tab === "changes" ? "active" : ""}`}
            onClick={() => setTab("changes")}
          >
            현재 변경 <span className="tab-count">{changes.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "records"}
            className={`tab ${tab === "records" ? "active" : ""}`}
            onClick={() => setTab("records")}
          >
            작업 기록
          </button>
        </nav>
      )}

      {/* "작업 기록" 탭에 있어도 폼에 쓰던 내용이 사라지지 않게 숨기기만 한다 */}
      {repo?.isRepo && (
        <div hidden={tab !== "changes"}>
          <RecordForm key={repoPath} repoPath={repoPath} reloadToken={reloadToken} onSaved={onRecordSaved} />
        </div>
      )}

      {repo?.isRepo && tab === "records" && (
        <RecordsTab key={repoPath} repoPath={repoPath} reloadToken={reloadToken} selectedId={recordId} onSelect={setRecordId} />
      )}

      {repo?.isRepo && tab === "changes" && (
        <main className="workspace">
          <aside className="changes">
            <h2 className="section-title">
              <span>변경 기록</span>
              <span className="count">{changes.length}건</span>
            </h2>
            {changes.length === 0 && (
              <p className="muted empty">
                변경 사항 없음.
                <br />
                <em>오늘은 아무것도 망가지지 않았습니다. 아직은.</em>
              </p>
            )}
            <ol>
              {changes.map((c) => {
                const key = changeKey(c);
                return (
                  <li key={key}>
                    <button
                      className={`file ${selected && changeKey(selected) === key ? "active" : ""}`}
                      onClick={() => openDiff(c)}
                      title={`${KIND_LABEL[c.status]} (git: "${c.xy}")`}
                    >
                      <span className={`kind ${kindClass(c.status)}`}>{c.status}</span>
                      <span className="file-path">
                        {c.origPath && <span className="orig">{c.origPath} → </span>}
                        {c.path}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {changes.length > 0 && (
              <p className="legend">
                <span className="kind kind-A">A</span> 추가 <span className="kind kind-M">M</span> 수정{" "}
                <span className="kind kind-D">D</span> 삭제 <span className="kind kind-R">R</span> 이름 변경{" "}
                <span className="kind kind-C">C</span> 충돌 <span className="kind kind-untracked">?</span> 미추적
              </p>
            )}
          </aside>

          <section className="diff-panel">
            {!selected && (
              <p className="muted empty">
                왼쪽에서 파일을 고르십시오.
                <br />
                <em>증거는 언제나 diff 에 있습니다.</em>
              </p>
            )}
            {selected && (
              <>
                <h2 className="diff-title">
                  <span className="file-path">{selected.path}</span>
                  {diff && !diffLoading && (
                    <span className="stats">
                      <span className="plus">+{diff.additions}</span>
                      <span className="minus">−{diff.deletions}</span>
                    </span>
                  )}
                </h2>
                {diff && !diffLoading && <p className="verdict">{verdict(diff)}</p>}
                {diffLoading ? <p className="muted empty">증거 수집 중…</p> : diff && <DiffView data={diff} />}
              </>
            )}
          </section>
        </main>
      )}

      <footer className="colophon">
        변경은 기록됩니다. 이유와 함께. <span className="fleuron">❦</span>
      </footer>
    </div>
  );
}

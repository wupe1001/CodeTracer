import { useEffect, useMemo, useRef, useState } from "react";
import { api, FileDiff, RecordChange, RecordSource, RecordSummary, TestResult, WorkRecord } from "../api";
import { changeKey, formatDateTime, KIND_LABEL, kindClass } from "../kinds";
import { splitRecordPatch } from "../patch";
import DiffView from "./DiffView";
import TestResultView from "./TestResultView";

const SOURCE_LABEL: Record<RecordSource, string> = { manual: "직접 작성", "agent-hook": "Agent 자동" };

function SourceBadge({ source }: { source: RecordSource }) {
  return <span className={`badge badge-source-${source}`}>{SOURCE_LABEL[source] ?? source}</span>;
}

function TestBadge({ test }: { test: TestResult | null }) {
  if (!test) return <span className="badge badge-test-none">테스트 미실행</span>;
  if (test.passed) return <span className="badge badge-test-pass">테스트 통과</span>;
  return <span className="badge badge-test-fail">{test.timedOut ? "테스트 시간 초과" : "테스트 실패"}</span>;
}

const sum = (changes: RecordChange[]) =>
  changes.reduce((acc, c) => ({ add: acc.add + c.additions, del: acc.del + c.deletions }), { add: 0, del: 0 });

interface Props {
  repoPath: string;
  /** 값이 바뀌면 목록을 다시 불러온다 (새 기록 저장, 재조사) */
  reloadToken: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** "작업 기록" 탭: 최신순 목록 + 상세 */
export default function RecordsTab({ repoPath, reloadToken, selectedId, onSelect }: Props) {
  const [records, setRecords] = useState<RecordSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null); // 상세에서 고른 파일의 changeKey

  const listSeq = useRef(0);
  const detailSeq = useRef(0);

  useEffect(() => {
    const id = ++listSeq.current;
    setListError(null);
    api.records(repoPath).then(
      (res) => {
        if (id === listSeq.current) setRecords(res.records);
      },
      (e: Error) => {
        if (id !== listSeq.current) return;
        setRecords([]);
        setListError(e.message);
      },
    );
  }, [repoPath, reloadToken]);

  useEffect(() => {
    const id = ++detailSeq.current;
    setFile(null);
    setDetailError(null);
    if (!selectedId) {
      setDetail(null);
      setDetailLoading(false);
      return;
    }
    setDetailLoading(true);
    api.record(repoPath, selectedId).then(
      (rec) => {
        if (id !== detailSeq.current) return;
        setDetail(rec);
        setDetailLoading(false);
      },
      (e: Error) => {
        if (id !== detailSeq.current) return;
        setDetail(null);
        setDetailError(e.message);
        setDetailLoading(false);
      },
    );
  }, [repoPath, selectedId]);

  const patches = useMemo(
    () => (detail ? splitRecordPatch(detail.patch, detail.changes, detail.truncated) : new Map()),
    [detail],
  );

  return (
    <main className="workspace">
      <aside className="changes records-list">
        <h2 className="section-title">
          <span>작업 기록</span>
          <span className="count">{records ? `${records.length}건` : "…"}</span>
        </h2>
        {listError && (
          <div className="notice error">
            <span className="smallcaps">오류</span> {listError}
          </div>
        )}
        {records === null && <p className="muted empty">기록을 꺼내는 중…</p>}
        {records?.length === 0 && !listError && (
          <p className="muted empty">
            아직 남긴 기록이 없습니다.
            <br />
            <em>"현재 변경" 탭에서 이유와 함께 첫 기록을 남겨 보세요.</em>
          </p>
        )}
        <ol>
          {records?.map((r) => {
            const s = sum(r.changes);
            return (
              <li key={r.id}>
                <button className={`file record-item ${selectedId === r.id ? "active" : ""}`} onClick={() => onSelect(r.id)}>
                  <span className="record-title">{r.title}</span>
                  <span className="record-time">{formatDateTime(r.createdAt)}</span>
                  <span className="record-badges">
                    <SourceBadge source={r.source} />
                    <TestBadge test={r.test} />
                  </span>
                  <span className="record-stats">
                    파일 {r.changes.length}개 · <span className="plus">+{s.add}</span>{" "}
                    <span className="minus">−{s.del}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </aside>

      <section className="diff-panel record-detail">
        {!selectedId && (
          <p className="muted empty">
            왼쪽에서 기록을 고르십시오.
            <br />
            <em>무엇을, 왜 고쳤는지 — 그때의 diff 그대로 남아 있습니다.</em>
          </p>
        )}
        {selectedId && detailLoading && <p className="muted empty">기록을 펼치는 중…</p>}
        {selectedId && detailError && (
          <div className="notice error">
            <span className="smallcaps">오류</span> {detailError}
          </div>
        )}
        {detail && !detailLoading && (
          <RecordDetail record={detail} patches={patches} file={file} onFile={setFile} />
        )}
      </section>
    </main>
  );
}

interface DetailProps {
  record: WorkRecord;
  patches: Map<string, { diff: string; cut: boolean } | null>;
  file: string | null;
  onFile: (key: string) => void;
}

function RecordDetail({ record, patches, file, onFile }: DetailProps) {
  const s = sum(record.changes);
  const selected = record.changes.find((c) => changeKey(c) === file) ?? null;
  const piece = selected ? patches.get(changeKey(selected)) : undefined;

  const asDiff = (c: RecordChange, diff: string): FileDiff => ({
    root: "",
    file: c.path,
    status: c.status,
    untracked: c.xy === "??",
    binary: false,
    additions: c.additions,
    deletions: c.deletions,
    diff,
  });

  return (
    <article>
      <h2 className="diff-title">
        <span className="record-detail-title">{record.title}</span>
        <span className="stats">
          <span className="plus">+{s.add}</span>
          <span className="minus">−{s.del}</span>
        </span>
      </h2>
      <p className="record-badges detail-badges">
        <SourceBadge source={record.source} />
        <TestBadge test={record.test} />
        <span className="muted">{formatDateTime(record.createdAt)}</span>
      </p>

      <dl className="record-meta">
        <dt>브랜치</dt>
        <dd>
          {record.repo.branch ? (
            <span className="stamp">{record.repo.branch}</span>
          ) : (
            <span className="stamp stamp-red">detached HEAD</span>
          )}
        </dd>
        <dt>기준 커밋</dt>
        <dd>{record.repo.head ? <code title={record.repo.head}>{record.repo.head.slice(0, 7)}</code> : <em className="muted">커밋 없음</em>}</dd>
        <dt>기록 id</dt>
        <dd>
          <code className="muted">{record.id}</code>
        </dd>
      </dl>

      <h3 className="sub-title">수정 이유</h3>
      <blockquote className="reason">{record.reason}</blockquote>

      <h3 className="sub-title">테스트 결과</h3>
      {record.test ? <TestResultView test={record.test} /> : <p className="muted">이 기록에서는 테스트를 실행하지 않았습니다.</p>}

      <h3 className="sub-title">
        변경 파일 <span className="count">{record.changes.length}개 · 기록 당시 diff</span>
      </h3>
      {record.truncated && (
        <div className="notice warn">
          patch 가 1MB 를 넘어 뒷부분이 잘린 채 저장되었습니다. 일부 파일은 diff 가 없거나 중간에서 끊겨 보일 수 있습니다. (줄 수는 전체 기준)
        </div>
      )}
      {record.changes.length === 0 ? (
        <p className="muted">기록 당시 변경된 파일이 없었습니다.</p>
      ) : (
        <ol className="record-files">
          {record.changes.map((c) => {
            const key = changeKey(c);
            return (
              <li key={key}>
                <button
                  className={`file ${file === key ? "active" : ""}`}
                  onClick={() => onFile(key)}
                  title={`${KIND_LABEL[c.status]} (git: "${c.xy}")`}
                >
                  <span className={`kind ${kindClass(c.status)}`}>{c.status}</span>
                  <span className="file-path">
                    {c.origPath && <span className="orig">{c.origPath} → </span>}
                    {c.path}
                  </span>
                  <span className="file-stats">
                    <span className="plus">+{c.additions}</span> <span className="minus">−{c.deletions}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}

      {selected && (
        <div className="record-diff">
          <h3 className="diff-title">
            <span className="file-path">{selected.path}</span>
            <span className="stats">
              <span className="plus">+{selected.additions}</span>
              <span className="minus">−{selected.deletions}</span>
            </span>
          </h3>
          {piece ? (
            <>
              {piece.cut && <p className="verdict">patch 가 잘린 지점이라 이 파일의 diff 는 중간에서 끝납니다.</p>}
              <DiffView data={asDiff(selected, piece.diff)} />
            </>
          ) : (
            <p className="muted empty">
              {record.truncated
                ? "patch 가 잘려 이 파일의 diff 는 기록에 남아 있지 않습니다."
                : "이 파일은 기록된 diff 내용이 없습니다. (내용 변화 없이 상태만 바뀐 경우 등)"}
            </p>
          )}
        </div>
      )}
    </article>
  );
}

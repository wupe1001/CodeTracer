import { FormEvent, useEffect, useRef, useState } from "react";
import { api, TestConfigStatus, TestResult, WorkRecord } from "../api";
import TestResultView from "./TestResultView";

type Busy = null | "save" | "test";

interface Props {
  repoPath: string;
  /** 값이 바뀌면 테스트 설정을 다시 읽는다 (재조사) */
  reloadToken: number;
  onSaved: (record: WorkRecord) => void;
}

/** "현재 변경" 탭 상단: 작업 기록 남기기 + 테스트만 실행 */
export default function RecordForm({ repoPath, reloadToken, onSaved }: Props) {
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [runTests, setRunTests] = useState(false);
  const [config, setConfig] = useState<TestConfigStatus | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [testOnly, setTestOnly] = useState<{ test: TestResult | null } | null>(null);

  // 요청 순번: 응답이 왔을 때 최신 요청이 아니면 무시
  const configSeq = useRef(0);
  const actionSeq = useRef(0);

  useEffect(() => {
    const id = ++configSeq.current;
    setConfig(null);
    api.testConfig(repoPath).then(
      (c) => {
        if (id !== configSeq.current) return;
        setConfig(c);
        if (!c.configured) setRunTests(false);
      },
      (e: Error) => {
        if (id !== configSeq.current) return;
        setConfig({ root: "", configured: false, testCommand: null, timeoutSec: null, error: e.message });
        setRunTests(false);
      },
    );
  }, [repoPath, reloadToken]);

  // 진행 중 경과 시간 (테스트는 오래 걸릴 수 있음)
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  // 다른 저장소로 바뀌면 진행 중 요청의 응답을 버린다
  useEffect(() => {
    actionSeq.current++;
    setBusy(null);
    setError(null);
    setTestOnly(null);
  }, [repoPath]);

  const configured = !!config?.configured;
  const canSave = !busy && title.trim() !== "" && reason.trim() !== "";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    const id = ++actionSeq.current;
    setBusy("save");
    setError(null);
    try {
      const record = await api.createRecord({
        path: repoPath,
        title: title.trim(),
        reason: reason.trim(),
        runTests: runTests && configured,
      });
      if (id !== actionSeq.current) return;
      setTitle("");
      setReason("");
      setTestOnly(null);
      onSaved(record);
    } catch (err) {
      if (id !== actionSeq.current) return;
      setError((err as Error).message);
    } finally {
      if (id === actionSeq.current) setBusy(null);
    }
  }

  async function onRunTests() {
    const id = ++actionSeq.current;
    setBusy("test");
    setError(null);
    setTestOnly(null);
    try {
      const res = await api.runTests(repoPath);
      if (id !== actionSeq.current) return;
      setTestOnly({ test: res.test });
    } catch (err) {
      if (id !== actionSeq.current) return;
      setError((err as Error).message);
    } finally {
      if (id === actionSeq.current) setBusy(null);
    }
  }

  const progress =
    busy === "save"
      ? runTests && configured
        ? `기록하는 중… 테스트 실행 중 (${elapsed}초)`
        : `기록하는 중… (${elapsed}초)`
      : busy === "test"
        ? `테스트 실행 중… (${elapsed}초${config?.timeoutSec ? ` / 제한 ${config.timeoutSec}초` : ""})`
        : null;

  return (
    <section className="record-form">
      <h2 className="section-title">
        <span>작업 기록 남기기</span>
        <span className="count">지금의 변경을 이유와 함께 보관합니다</span>
      </h2>
      <form onSubmit={onSubmit}>
        <label className="field">
          <span className="smallcaps">제목</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="무엇을 고쳤는지 한 줄로"
            maxLength={200}
            disabled={!!busy}
          />
        </label>
        <label className="field">
          <span className="smallcaps">수정 이유</span>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="왜 고쳤는지, 무엇을 확인했는지. 미래의 당신이 읽습니다."
            rows={4}
            disabled={!!busy}
          />
        </label>

        <div className="form-actions">
          <label className={`check ${configured ? "" : "is-disabled"}`}>
            <input
              type="checkbox"
              checked={runTests && configured}
              onChange={(e) => setRunTests(e.target.checked)}
              disabled={!configured || !!busy}
            />
            테스트 실행
          </label>
          {config === null ? (
            <em className="muted hint">테스트 설정 확인 중…</em>
          ) : configured ? (
            <span className="hint">
              <code>{config.testCommand}</code>
              <em className="muted"> · 제한 {config.timeoutSec}초</em>
            </span>
          ) : (
            <em className="hint warn-text" title={config.error ?? undefined}>
              {config.error ? "테스트 설정 오류" : "테스트 명령 미설정"}
              <span className="muted">
                {" "}
                — 저장소 루트의 <code>.codetracer.json</code>
                {config.error ? " 형식을 확인하세요" : " 에 testCommand 를 적으면 쓸 수 있습니다"}
              </span>
            </em>
          )}

          <span className="spacer" />
          <button type="button" className="secondary" onClick={onRunTests} disabled={!!busy || !configured}>
            {busy === "test" ? "실행 중…" : "테스트만 실행"}
          </button>
          <button type="submit" disabled={!canSave}>
            {busy === "save" ? "기록 중…" : "기록 저장"}
          </button>
        </div>
      </form>

      {progress && (
        <p className="progress" role="status">
          <span className="spinner" aria-hidden="true" /> {progress}
        </p>
      )}
      {config?.error && <p className="muted small">설정 오류: {config.error}</p>}
      {error && (
        <div className="notice error">
          <span className="smallcaps">오류</span> {error}
        </div>
      )}
      {testOnly && (
        <div className="test-only">
          <h3 className="sub-title">테스트만 실행한 결과</h3>
          {testOnly.test ? (
            <TestResultView test={testOnly.test} outputOpen />
          ) : (
            <p className="muted">테스트 명령이 설정되지 않아 실행하지 않았습니다.</p>
          )}
        </div>
      )}
    </section>
  );
}

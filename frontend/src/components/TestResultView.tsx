import type { TestResult } from "../api";
import { formatDuration } from "../kinds";

/** 테스트 결과: 통과 여부 도장, 명령, exit code, 걸린 시간, 출력(접기/펴기) */
export default function TestResultView({ test, outputOpen = false }: { test: TestResult; outputOpen?: boolean }) {
  const verdict = test.passed ? "통과" : test.timedOut ? "시간 초과" : "실패";
  const lines = test.output ? test.output.split("\n").length : 0;

  return (
    <div className={`test-result ${test.passed ? "is-pass" : "is-fail"}`}>
      <div className="test-head">
        <span className={`stamp ${test.passed ? "" : "stamp-red"}`}>{verdict}</span>
        <code className="test-command">{test.command}</code>
      </div>
      <dl className="test-meta">
        <dt>exit code</dt>
        <dd>
          <code>{test.exitCode === null ? "없음" : test.exitCode}</code>
          {test.timedOut && <em className="muted"> — 제한 시간을 넘겨 종료됨</em>}
        </dd>
        <dt>걸린 시간</dt>
        <dd>{formatDuration(test.durationMs)}</dd>
      </dl>
      <details className="test-output" open={outputOpen}>
        <summary>출력 {lines ? `(마지막 ${lines}줄)` : "(없음)"}</summary>
        {lines > 0 && <pre>{test.output}</pre>}
      </details>
    </div>
  );
}

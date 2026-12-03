import type { ChangeKind } from "./api";

/** 변경 유형 배지의 툴팁 문구 */
export const KIND_LABEL: Record<ChangeKind, string> = {
  A: "추가 — 새로운 부채",
  M: "수정 — 고쳤다고 믿는 중",
  D: "삭제 — 드물게 옳은 결정",
  R: "이름 변경 — 본질은 그대로",
  C: "충돌 — 두 진실이 맞섰다",
  "?": "추적되지 않음 — 아직 아무도 모름",
};

/** 배지 CSS 클래스 ("?" 는 클래스 이름에 쓸 수 없으므로 별도 이름) */
export const kindClass = (k: ChangeKind) => (k === "?" ? "kind-untracked" : `kind-${k}`);

/** 같은 경로가 "D " 와 "??" 로 두 번 나올 수 있으므로 항목 식별은 xy + 경로 */
export const changeKey = (c: { xy: string; path: string }) => `${c.xy}\0${c.path}`;

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("ko-KR");
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}초`;
  return `${Math.floor(s / 60)}분 ${Math.round(s % 60)}초`;
}

import type { RecordChange } from "./api";
import { changeKey } from "./kinds";

/**
 * 기록에 저장된 patch(여러 파일의 unified diff 를 이어 붙인 것)를 파일별로 나눈다.
 *
 * 백엔드는 changes 순서대로 파일별 diff 를 이어 붙이므로, 각 변경 항목에 대해 예상되는
 * "diff --git a/<원래경로> b/<경로>" 헤더를 앞에서부터 찾아 짝지운다.
 * 같은 헤더가 두 번 나오는 경우("D " 와 "??" 로 같은 경로가 두 번 나올 때)도 순서대로 짝이 맞는다.
 */

export interface FilePatch {
  diff: string;
  /** 기록의 patch 가 잘렸고 이 파일 조각이 마지막이라 일부가 빠졌을 수 있음 */
  cut: boolean;
}

/** git 이 diff 헤더에서 경로를 따옴표로 감싸는 규칙(core.quotepath=false 기준)을 흉내 낸다 */
function quotePath(p: string): string {
  if (!/["\\\x00-\x1f\x7f]/.test(p)) return p;
  const escaped = p.replace(/[\\"\x00-\x1f\x7f]/g, (ch) => {
    const named: Record<string, string> = { "\\": "\\\\", '"': '\\"', "\t": "\\t", "\n": "\\n", "\r": "\\r", "\b": "\\b", "\f": "\\f", "\v": "\\v", "\x07": "\\a" };
    return named[ch] ?? `\\${ch.charCodeAt(0).toString(8).padStart(3, "0")}`;
  });
  return `"${escaped}"`;
}

function header(a: string, b: string): string {
  const qa = quotePath(`a/${a}`);
  const qb = quotePath(`b/${b}`);
  return `diff --git ${qa} ${qb}`;
}

function splitChunks(patch: string): string[] {
  return patch.split(/(?=^diff --git )/m).filter((c) => c.startsWith("diff --git "));
}

const firstLine = (chunk: string) => chunk.slice(0, chunk.indexOf("\n") === -1 ? undefined : chunk.indexOf("\n")).replace(/\r$/, "");

/** changeKey → 파일 조각. 조각을 찾지 못한 항목은 null (patch 가 잘렸거나 diff 가 비어 있음) */
export function splitRecordPatch(patch: string, changes: RecordChange[], truncated: boolean): Map<string, FilePatch | null> {
  const chunks = splitChunks(patch);
  const used = new Array<boolean>(chunks.length).fill(false);
  const lastIndex = chunks.length - 1;
  const result = new Map<string, FilePatch | null>();

  const take = (wanted: string): number => {
    const i = chunks.findIndex((c, idx) => !used[idx] && firstLine(c) === wanted);
    if (i >= 0) used[i] = true;
    return i;
  };

  for (const change of changes) {
    const picked: number[] = [];
    const main = take(header(change.origPath ?? change.path, change.path));
    if (main >= 0) {
      picked.push(main);
    } else if (change.origPath) {
      // rename 으로 인식되지 않으면 삭제(원래 경로) + 추가(새 경로) 두 조각으로 나온다
      for (const p of [change.origPath, change.path]) {
        const i = take(header(p, p));
        if (i >= 0) picked.push(i);
      }
    }
    result.set(
      changeKey(change),
      picked.length
        ? { diff: picked.map((i) => chunks[i]).join(""), cut: truncated && picked.includes(lastIndex) }
        : null,
    );
  }
  return result;
}

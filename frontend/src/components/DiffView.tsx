import type { FileDiff } from "../api";

type LineKind = "add" | "del" | "hunk" | "meta" | "ctx";

interface Row {
  kind: LineKind;
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** unified diff 텍스트를 줄 단위로 분류하고 hunk 헤더로부터 줄 번호를 계산 */
function parseDiff(diff: string): Row[] {
  const rows: Row[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;

  const lines = diff.replace(/\n$/, "").split("\n");
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      rows.push({ kind: "hunk", text: line });
    } else if (!inHunk || line.startsWith("diff --git")) {
      inHunk = false;
      rows.push({ kind: "meta", text: line });
    } else if (line.startsWith("+")) {
      rows.push({ kind: "add", text: line, newNo: newNo++ });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", text: line, oldNo: oldNo++ });
    } else if (line.startsWith("\\")) {
      rows.push({ kind: "meta", text: line }); // "\ No newline at end of file"
    } else {
      rows.push({ kind: "ctx", text: line, oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return rows;
}

export default function DiffView({ data }: { data: FileDiff }) {
  if (data.binary) return <p className="muted empty">바이너리 파일입니다. 사람이 읽으라고 만든 게 아닙니다.</p>;
  if (!data.diff.trim()) return <p className="muted empty">HEAD 와 동일합니다. 소란 피울 일 없음.</p>;

  const rows = parseDiff(data.diff);
  return (
    <div className="diff">
      <table>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={`line ${r.kind}`}>
              <td className="ln">{r.oldNo ?? ""}</td>
              <td className="ln">{r.newNo ?? ""}</td>
              <td className="code">{r.text || " "}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

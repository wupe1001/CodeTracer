/**
 * Claude Code Stop hook → 작업 기록 자동 생성
 *
 *   node backend/dist/cli.js hook   (stdin: Claude Code hook JSON)
 *
 * - stdin JSON 의 cwd 저장소에서 현재 변경 사항을 스냅샷으로 뜬다.
 * - 변경이 없거나 직전 기록과 changes·patch 가 같으면 기록하지 않는다 (응답마다 중복 기록 방지).
 * - transcript_path(JSONL)에서 마지막 사용자 요청과 Agent 의 마지막 응답을 꺼내 title / reason 을 만든다.
 * - .codetracer.json 의 runTestsOnHook 이 true 면 테스트도 실행한다.
 * - 어떤 경우에도 Claude Code 작업을 막지 않도록 호출 측(cli.ts)은 항상 exit 0. 결과는 <git-dir>/codetracer/hook.log 에 남긴다.
 */
import fs from "fs";
import path from "path";
import { requireRepo } from "./git";
import { codetracerDir, latestRecord, REASON_MAX, sameChanges, saveRecord, takeSnapshot, WorkRecord } from "./records";
import { loadTestConfig, runTestCommand } from "./testRunner";

const TITLE_CHARS = 60;
const SUMMARY_CHARS = 600;
const LOG_MAX_BYTES = 512 * 1024;

export interface HookInput {
  cwd?: string;
  transcript_path?: string;
  session_id?: string;
  hook_event_name?: string;
}

export type HookOutcome =
  | { result: "recorded"; record: WorkRecord }
  | { result: "skipped"; reason: "no-changes" | "duplicate" }
  | { result: "ignored"; reason: string } // 저장소를 알 수 없음 등 (로그도 남길 수 없음)
  | { result: "error"; message: string };

// ---------------------------------------------------------------- transcript

interface TranscriptLine {
  type?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  message?: { role?: string; content?: unknown };
}

/** content(문자열 또는 블록 배열)에서 text 블록만 이어 붙인다. tool_result 등은 무시 */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: string; text: string } => !!b && typeof b === "object" && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text)
    .join("\n");
}

/** 사람이 쓴 요청이 아닌 것(시스템 알림, 슬래시 명령 출력, 중단 표시)을 걸러낸다 */
function cleanUserText(text: string): string {
  const stripped = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<ide_[a-z_]+>[\s\S]*?<\/ide_[a-z_]+>/g, "")
    .replace(/<\/?pasted_content\b[^>]*>/g, "") // 붙여 넣은 글은 감싼 태그만 벗기고 내용은 남긴다
    .trim();
  if (!stripped) return "";
  if (/^<(command-name|command-message|command-args|local-command-stdout|local-command-stderr)>/.test(stripped)) return "";
  if (/^\[Request interrupted by user/.test(stripped)) return "";
  return stripped;
}

export interface TranscriptSummary {
  request: string | null; // 마지막 사용자 요청 전문
  response: string | null; // Agent 의 마지막 텍스트 응답
}

/** Claude Code transcript(JSONL)에서 마지막 사용자 요청과, 그 이후 Agent 의 마지막 텍스트 응답을 꺼낸다 */
export function readTranscript(file: string): TranscriptSummary {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  let request: string | null = null;
  let response: string | null = null;

  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    let entry: TranscriptLine;
    try {
      entry = JSON.parse(lines[i]) as TranscriptLine;
    } catch {
      continue; // 쓰는 중인 마지막 줄 등
    }
    if (entry.isSidechain || entry.isMeta) continue;
    const role = entry.message?.role ?? entry.type;
    const text = textOf(entry.message?.content).trim();

    if (role === "assistant") {
      if (response === null && text) response = text;
    } else if (role === "user") {
      const cleaned = cleanUserText(text);
      if (cleaned) {
        request = cleaned;
        break; // 마지막 사용자 요청을 찾았으면 끝 (그 뒤의 assistant 텍스트가 응답)
      }
    }
  }
  return { request, response };
}

// ---------------------------------------------------------------- title / reason

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

function cutChars(s: string, n: number): string {
  const chars = Array.from(s); // 한글·이모지를 글자 단위로
  return chars.length > n ? chars.slice(0, n).join("") + "…" : s;
}

export function buildTitleReason(t: TranscriptSummary): { title: string; reason: string } {
  const title = t.request ? cutChars(oneLine(t.request), TITLE_CHARS) : "Claude Code 작업 (요청을 찾지 못함)";
  const summary = t.response ? cutChars(oneLine(t.response), SUMMARY_CHARS) : "(Agent 응답 텍스트 없음)";
  const tail = `\n\n[Agent 응답 요약]\n${summary}`;

  let request = t.request ?? "(transcript 에서 사용자 요청을 찾지 못했습니다)";
  const head = "[사용자 요청]\n";
  const room = REASON_MAX - head.length - tail.length - 1;
  if (request.length > room) request = request.slice(0, Math.max(0, room)) + "…";
  return { title, reason: `${head}${request}${tail}` };
}

// ---------------------------------------------------------------- 실행

async function appendLog(root: string, line: string) {
  try {
    const dir = await codetracerDir(root);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "hook.log");
    if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX_BYTES) {
      // 오래된 앞부분을 버리고 뒤쪽 절반만 남긴다
      const text = fs.readFileSync(file, "utf8");
      fs.writeFileSync(file, text.slice(Math.floor(text.length / 2)).replace(/^[^\n]*\n/, ""), "utf8");
    }
    fs.appendFileSync(file, `${new Date().toISOString()}\t${line.replace(/\r?\n/g, " ")}\n`, "utf8");
  } catch {
    /* 로그조차 못 쓰면 조용히 넘어간다 */
  }
}

/** hook 본체. 예외를 밖으로 던지지 않는다 */
export async function runHook(stdin: string): Promise<HookOutcome> {
  let input: HookInput;
  try {
    const parsed: unknown = JSON.parse(stdin);
    if (!parsed || typeof parsed !== "object") throw new Error("JSON 객체가 아님");
    input = parsed as HookInput;
  } catch (e) {
    // 어느 저장소인지 모르므로 로그를 남길 곳도 없다. 현재 디렉터리에 기록을 만들지 않는다
    return { result: "ignored", reason: `stdin 이 hook JSON 이 아닙니다: ${(e as Error).message}` };
  }

  let root: string;
  try {
    root = await requireRepo(typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd());
  } catch (e) {
    return { result: "ignored", reason: (e as Error).message };
  }

  try {
    const snap = await takeSnapshot(root);
    if (snap.changes.length === 0) {
      await appendLog(root, "skip\tno-changes");
      return { result: "skipped", reason: "no-changes" };
    }
    const prev = await latestRecord(root);
    if (prev && sameChanges(snap, prev)) {
      await appendLog(root, `skip\tduplicate of ${prev.id}`);
      return { result: "skipped", reason: "duplicate" };
    }

    let transcript: TranscriptSummary = { request: null, response: null };
    if (typeof input.transcript_path === "string" && input.transcript_path) {
      try {
        transcript = readTranscript(input.transcript_path);
      } catch (e) {
        await appendLog(root, `warn\ttranscript 를 읽지 못함: ${(e as Error).message}`);
      }
    } else {
      await appendLog(root, "warn\ttranscript_path 없음");
    }

    let test = null;
    try {
      const config = loadTestConfig(root);
      if (config?.runTestsOnHook) test = await runTestCommand(root, config);
    } catch (e) {
      await appendLog(root, `warn\t테스트 설정 오류: ${(e as Error).message}`);
    }

    const record = await saveRecord(snap, { ...buildTitleReason(transcript), source: "agent-hook" }, test);
    await appendLog(
      root,
      `record\t${record.id}\tfiles=${record.changes.length}${test ? `\ttest=${test.passed ? "pass" : "fail"}` : ""}\t${record.title}`,
    );
    return { result: "recorded", record };
  } catch (e) {
    const message = (e as Error).stack ?? String(e);
    await appendLog(root, `error\t${message}`);
    return { result: "error", message };
  }
}

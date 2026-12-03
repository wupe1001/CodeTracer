import crypto from "crypto";
import fs from "fs";
import path from "path";
import { ApiError, ChangeKind, gitDirOf, requireRepo, snapshotRepo } from "./git";
import { runTestsIn, TestResult } from "./testRunner";

/** patch 최대 크기 (바이트). 넘으면 잘라내고 truncated: true */
export const PATCH_LIMIT_BYTES = 1024 * 1024;
const TITLE_MAX = 200;
const REASON_MAX = 20_000;

/** id 형식: 20261203T101530123Z-a1b2c3 (UTC 시각 + 임의 6자리 hex). 경로 조작 문자는 들어갈 수 없다 */
const ID_PATTERN = /^\d{8}T\d{9}Z-[0-9a-f]{6}$/;

export type RecordSource = "manual" | "agent-hook";
const SOURCES: RecordSource[] = ["manual", "agent-hook"];

export interface RecordChange {
  path: string;
  origPath?: string; // rename 의 원래 경로
  xy: string;
  status: ChangeKind;
  additions: number;
  deletions: number;
}

export interface WorkRecord {
  id: string;
  createdAt: string; // ISO 8601 (UTC)
  title: string;
  reason: string;
  source: RecordSource;
  repo: { branch: string | null; head: string | null };
  changes: RecordChange[];
  patch: string;
  truncated: boolean;
  test: TestResult | null;
}

/** 목록용 요약: patch 만 뺀다 */
export type RecordSummary = Omit<WorkRecord, "patch">;

export interface CreateRecordInput {
  path: string;
  title: unknown;
  reason: unknown;
  runTests?: unknown;
  source?: unknown;
}

// ---------------------------------------------------------------------------

export function isValidRecordId(id: string): boolean {
  return ID_PATTERN.test(id);
}

function requireRecordId(id: string): string {
  if (!isValidRecordId(id)) throw new ApiError(`잘못된 기록 id 입니다: ${id}`);
  return id;
}

function newRecordId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(".", ""); // 20261203T101530123Z
  return `${stamp}-${crypto.randomBytes(3).toString("hex")}`;
}

async function recordsDir(root: string): Promise<string> {
  return path.join(await gitDirOf(root), "codetracer", "records");
}

function requireText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new ApiError(`${name} 은(는) 비어 있지 않은 문자열이어야 합니다.`);
  if (value.length > max) throw new ApiError(`${name} 은(는) ${max}자 이하여야 합니다.`);
  return value.trim();
}

function parseSource(value: unknown): RecordSource {
  if (value === undefined || value === null || value === "") return "manual";
  if (typeof value === "string" && (SOURCES as string[]).includes(value)) return value as RecordSource;
  throw new ApiError(`source 는 ${SOURCES.map((s) => `"${s}"`).join(" | ")} 중 하나여야 합니다.`);
}

/** UTF-8 바이트 기준으로 자른다. 잘린 멀티바이트 문자는 버린다 */
function truncateUtf8(text: string, limit: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= limit) return { text, truncated: false };
  return { text: buf.subarray(0, limit).toString("utf8").replace(/�+$/, ""), truncated: true };
}

function summarize(record: WorkRecord): RecordSummary {
  const { patch: _patch, ...rest } = record;
  void _patch;
  return rest;
}

// ---------------------------------------------------------------------------

/** 기록 시점의 저장소 상태 (작업 기록의 changes / patch / repo 부분) */
export interface RecordSnapshot {
  root: string;
  repo: { branch: string | null; head: string | null };
  changes: RecordChange[];
  patch: string;
  truncated: boolean;
}

/** /api/changes, /api/diff 와 같은 로직으로 현재 변경 사항을 스냅샷으로 뜬다 */
export async function takeSnapshot(root: string): Promise<RecordSnapshot> {
  const snap = await snapshotRepo(root);
  const changes: RecordChange[] = snap.items.map(({ change, diff }) => ({
    path: change.path,
    ...(change.origPath ? { origPath: change.origPath } : {}),
    xy: change.xy,
    status: change.status,
    additions: diff.additions,
    deletions: diff.deletions,
  }));
  const patch = truncateUtf8(snap.items.map((i) => i.diff.diff).join(""), PATCH_LIMIT_BYTES);
  return { root, repo: { branch: snap.branch, head: snap.head }, changes, patch: patch.text, truncated: patch.truncated };
}

const changeSignature = (c: RecordChange) =>
  JSON.stringify([c.path, c.origPath ?? null, c.xy, c.status, c.additions, c.deletions]);

/** 스냅샷의 changes 와 patch 가 기록과 같은가 (중복 기록 방지용) */
export function sameChanges(snap: RecordSnapshot, record: WorkRecord): boolean {
  if (snap.patch !== record.patch || snap.truncated !== record.truncated) return false;
  if (snap.changes.length !== record.changes.length) return false;
  return snap.changes.every((c, i) => changeSignature(c) === changeSignature(record.changes[i]));
}

/** 스냅샷 + 제목/이유/출처 + 테스트 결과를 <git-dir>/codetracer/records/<id>.json 에 저장 */
export async function saveRecord(
  snap: RecordSnapshot,
  fields: { title: string; reason: string; source: RecordSource },
  test: TestResult | null,
): Promise<WorkRecord> {
  const now = new Date();
  const record: WorkRecord = {
    id: newRecordId(now),
    createdAt: now.toISOString(),
    title: fields.title,
    reason: fields.reason,
    source: fields.source,
    repo: snap.repo,
    changes: snap.changes,
    patch: snap.patch,
    truncated: snap.truncated,
    test,
  };

  const dir = await recordsDir(snap.root);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${record.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), "utf8");
  fs.renameSync(tmp, file); // 쓰는 도중의 파일이 목록에 보이지 않게
  return record;
}

/** 기록 저장 폴더 (hook.log 도 이 옆인 <git-dir>/codetracer/ 에 둔다) */
export async function codetracerDir(root: string): Promise<string> {
  return path.dirname(await recordsDir(root));
}

export { REASON_MAX, TITLE_MAX };

/** 현재 변경 사항을 스냅샷으로 떠서 저장 (POST /api/records, CLI record) */
export async function createRecord(input: CreateRecordInput): Promise<WorkRecord> {
  const title = requireText(input.title, "title", TITLE_MAX);
  const reason = requireText(input.reason, "reason", REASON_MAX);
  const source = parseSource(input.source);
  if (input.runTests !== undefined && typeof input.runTests !== "boolean") {
    throw new ApiError("runTests 는 boolean 이어야 합니다.");
  }
  const root = await requireRepo(input.path);

  // 테스트보다 먼저 스냅샷을 뜬다 (테스트가 파일을 만들거나 바꿔도 기록 대상은 요청 시점의 변경)
  const snap = await takeSnapshot(root);
  const test = input.runTests === true ? await runTestsIn(root) : null;
  return saveRecord(snap, { title, reason, source }, test);
}

/** 가장 최근 기록 (patch 포함). 없으면 null */
export async function latestRecord(root: string): Promise<WorkRecord | null> {
  const [first] = await summariesIn(root);
  if (!first) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(await recordsDir(root), `${first.id}.json`), "utf8")) as WorkRecord;
  } catch {
    return null;
  }
}

/** 최신순 목록 (patch 제외). 읽을 수 없는 파일은 건너뛴다 */
export async function listRecords(inputPath: string): Promise<{ root: string; records: RecordSummary[] }> {
  const root = await requireRepo(inputPath);
  return { root, records: await summariesIn(root) };
}

async function summariesIn(root: string): Promise<RecordSummary[]> {
  const dir = await recordsDir(root);
  if (!fs.existsSync(dir)) return [];

  const records: RecordSummary[] = [];
  for (const name of fs.readdirSync(dir)) {
    const id = name.replace(/\.json$/, "");
    if (!name.endsWith(".json") || !isValidRecordId(id)) continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as WorkRecord;
      records.push(summarize(rec));
    } catch {
      /* 손상된 파일은 무시 */
    }
  }
  // id 는 생성 시각으로 시작하므로 createdAt 이 같아도 id 로 순서를 정할 수 있다
  records.sort((a, b) => (a.createdAt === b.createdAt ? b.id.localeCompare(a.id) : b.createdAt.localeCompare(a.createdAt)));
  return records;
}

export async function getRecord(inputPath: string, id: string): Promise<WorkRecord> {
  requireRecordId(id);
  const root = await requireRepo(inputPath);
  const file = path.join(await recordsDir(root), `${id}.json`);
  if (!fs.existsSync(file)) throw new ApiError(`기록이 없습니다: ${id}`, 404);
  return JSON.parse(fs.readFileSync(file, "utf8")) as WorkRecord;
}

/** 기록 없이 테스트만 실행 */
export async function runTestsOnly(inputPath: string): Promise<{ root: string; test: TestResult | null }> {
  const root = await requireRepo(inputPath);
  return { root, test: await runTestsIn(root) };
}

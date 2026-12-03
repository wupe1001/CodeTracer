import { execFile } from "child_process";
import fs from "fs";
import path from "path";

/** HTTP 상태 코드를 함께 들고 다니는 에러 */
export class ApiError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** HEAD가 없는(커밋이 하나도 없는) 저장소에서 diff 기준으로 쓰는 git의 빈 트리 해시 */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * git 명령 실행. 셸을 거치지 않는 execFile을 사용하므로 사용자 입력이 명령으로 해석되지 않는다.
 * okCodes: 정상으로 간주할 종료 코드 (git diff --no-index 는 차이가 있으면 1을 반환)
 */
function git(cwd: string, args: string[], okCodes: number[] = [0]): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      // --literal-pathspecs: 파일명의 glob 문자([ ] * ?)나 ':' 가 pathspec 패턴으로 해석되지 않게 한다
      ["--literal-pathspecs", "-c", "core.quotepath=false", "-c", "color.ui=never", ...args],
      { cwd, maxBuffer: 64 * 1024 * 1024, windowsHide: true, encoding: "utf8" },
      (err, stdout, stderr) => {
        const rawCode = err ? (err as NodeJS.ErrnoException & { code?: unknown }).code : 0;
        const code = typeof rawCode === "number" ? rawCode : err ? -1 : 0;
        if (!okCodes.includes(code)) {
          reject(new ApiError(`git ${args.join(" ")} 실패: ${(stderr || err?.message || "").trim()}`, 500));
          return;
        }
        resolve({ stdout, stderr, code });
      },
    );
  });
}

// ---------------------------------------------------------------------------
// 저장소 판별
// ---------------------------------------------------------------------------

function requireDirectory(inputPath: string): string {
  if (!inputPath || !inputPath.trim()) throw new ApiError("path 파라미터가 필요합니다.");
  const abs = path.resolve(inputPath.trim());
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new ApiError(`디렉터리가 존재하지 않습니다: ${abs}`, 404);
  }
  return abs;
}

/** 저장소 최상위 경로를 반환. Git 저장소가 아니면 null */
async function findRepoRoot(dir: string): Promise<string | null> {
  try {
    const { stdout } = await git(dir, ["rev-parse", "--show-toplevel"]);
    const top = stdout.trim();
    return top ? path.resolve(top) : null;
  } catch {
    return null;
  }
}

export async function requireRepo(inputPath: string): Promise<string> {
  const dir = requireDirectory(inputPath);
  const root = await findRepoRoot(dir);
  if (!root) throw new ApiError(`Git 저장소가 아닙니다: ${dir}`);
  return root;
}

/** 저장소의 .git 디렉터리 절대 경로 (worktree 이면 그 worktree 의 git 디렉터리) */
export async function gitDirOf(root: string): Promise<string> {
  const { stdout } = await git(root, ["rev-parse", "--absolute-git-dir"]);
  return path.resolve(stdout.trim());
}

async function hasHead(root: string): Promise<boolean> {
  const r = await git(root, ["rev-parse", "--verify", "-q", "HEAD"], [0, 1]);
  return r.code === 0;
}

// ---------------------------------------------------------------------------
// GET /api/repo
// ---------------------------------------------------------------------------

export interface CommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  email: string;
  date: string; // ISO 8601 (git %aI)
}

export interface RepoInfo {
  isRepo: boolean;
  path: string;
  root?: string;
  branch?: string | null; // detached HEAD이면 null
  detached?: boolean;
  latestCommit?: CommitInfo | null; // 커밋이 없으면 null
}

export async function getRepoInfo(inputPath: string): Promise<RepoInfo> {
  const dir = requireDirectory(inputPath);
  const root = await findRepoRoot(dir);
  if (!root) return { isRepo: false, path: dir };

  const branchName = (await git(root, ["branch", "--show-current"])).stdout.trim();
  const headExists = await hasHead(root);

  let latestCommit: CommitInfo | null = null;
  if (headExists) {
    const { stdout } = await git(root, ["log", "-1", "--format=%H%x00%h%x00%s%x00%an%x00%ae%x00%aI"]);
    const [hash, shortHash, message, author, email, date] = stdout.replace(/\r?\n$/, "").split("\0");
    latestCommit = { hash, shortHash, message, author, email, date };
  }

  return {
    isRepo: true,
    path: dir,
    root,
    branch: branchName || null,
    detached: !branchName && headExists,
    latestCommit,
  };
}

// ---------------------------------------------------------------------------
// GET /api/changes
// ---------------------------------------------------------------------------

/** A: 추가, M: 수정, D: 삭제, R: 이름 변경/복사, C: 충돌(unmerged), ?: untracked(새 파일, 아직 add 안 됨) */
export type ChangeKind = "A" | "M" | "D" | "R" | "C" | "?";

/** git status 의 unmerged(충돌) 상태 코드 */
const CONFLICT_XY = new Set(["UU", "AA", "DD", "AU", "UA", "DU", "UD"]);

export interface FileChange {
  path: string; // 저장소 루트 기준, '/' 구분자
  origPath?: string; // rename/copy 의 원래 경로
  xy: string; // git status --porcelain 의 원본 2글자 상태 코드
  status: ChangeKind;
  staged: boolean; // index(스테이징 영역)에 변경 있음
  unstaged: boolean; // 작업 트리에 변경 있음
  untracked: boolean;
}

function classify(xy: string): ChangeKind {
  const [x, y] = xy;
  if (xy === "??") return "?";
  if (CONFLICT_XY.has(xy)) return "C";
  if (x === "D" || y === "D") return "D";
  if (x === "A" || y === "A") return "A"; // y === "A": intent-to-add (git add -N)
  if (x === "R" || x === "C" || y === "R") return "R";
  return "M";
}

async function listChanges(root: string): Promise<FileChange[]> {
  // -z: 경로 인용/이스케이프 없이 NUL 구분 / --untracked-files=all: untracked 디렉터리를 파일 단위로 펼침
  const { stdout } = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const parts = stdout.split("\0");
  const changes: FileChange[] = [];

  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3);
    let origPath: string | undefined;
    // -z 형식에서 rename/copy 는 "XY 새경로\0원래경로\0"
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") origPath = parts[++i];

    const untracked = xy === "??";
    changes.push({
      path: file,
      ...(origPath ? { origPath } : {}),
      xy,
      status: classify(xy),
      staged: !untracked && xy[0] !== " " && xy[0] !== "!",
      unstaged: !untracked && xy[1] !== " ",
      untracked,
    });
  }

  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

export async function getChanges(inputPath: string) {
  const root = await requireRepo(inputPath);
  return { root, changes: await listChanges(root) };
}

// ---------------------------------------------------------------------------
// GET /api/diff
// ---------------------------------------------------------------------------

export interface FileDiff {
  root: string;
  file: string;
  status: ChangeKind | null; // 변경 목록에 없으면 null
  untracked: boolean;
  binary: boolean;
  additions: number;
  deletions: number;
  diff: string;
}

/** 저장소 밖을 가리키는 경로(../ 등)를 차단하고 루트 기준 '/' 경로로 정규화 */
function normalizeFile(root: string, file: string): string {
  if (!file || !file.trim()) throw new ApiError("file 파라미터가 필요합니다.");
  const abs = path.resolve(root, file);
  const rel = path.relative(root, abs);
  // ".." 자체나 "../" 로 시작하는 경우만 저장소 밖. "..foo.txt" 같은 파일명은 허용
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw new ApiError(`저장소 밖의 경로는 조회할 수 없습니다: ${file}`);
  }
  return rel.split(path.sep).join("/");
}

/** git diff --numstat 출력 합산. 바이너리는 "-\t-\tpath" 로 표시됨 */
function parseNumstat(out: string) {
  let additions = 0;
  let deletions = 0;
  let binary = false;
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [a, d] = line.split("\t");
    if (a === "-" || d === "-") {
      binary = true;
      continue;
    }
    additions += Number(a) || 0;
    deletions += Number(d) || 0;
  }
  return { additions, deletions, binary };
}

/**
 * xy: 변경 목록의 상태 코드. 같은 경로가 "D " 와 "??" 처럼 두 항목으로 나올 때 어느 쪽 diff 인지 구분한다.
 *     생략하거나 일치하는 항목이 없으면 경로가 같은 첫 항목을 쓴다.
 */
export async function getFileDiff(inputPath: string, fileParam: string, xy = ""): Promise<FileDiff> {
  const root = await requireRepo(inputPath);
  const file = normalizeFile(root, fileParam);
  const changes = await listChanges(root);
  const matchesPath = (c: FileChange) => c.path === file || c.origPath === file;
  const change = (xy && changes.find((c) => matchesPath(c) && c.xy === xy)) || changes.find(matchesPath);
  const base = (await hasHead(root)) ? "HEAD" : EMPTY_TREE;
  return diffOne(root, base, change, file);
}

/** 변경 항목 하나(또는 목록에 없는 경로 file)의 diff 와 줄 수. base 는 HEAD 또는 빈 트리 */
async function diffOne(root: string, base: string, change: FileChange | undefined, file: string): Promise<FileDiff> {
  let diffOut: string;
  let numstatOut: string;

  if (change?.untracked) {
    // untracked 파일은 HEAD/index 에 없으므로 git diff HEAD 에 나오지 않는다.
    // /dev/null 과 비교해 "새 파일 전체 추가" 형태의 diff 를 만든다. (Git for Windows 도 /dev/null 을 특수 처리)
    const target = change.path;
    diffOut = (await git(root, ["diff", "--no-index", "--", "/dev/null", target], [0, 1])).stdout;
    numstatOut = (await git(root, ["diff", "--no-index", "--numstat", "--", "/dev/null", target], [0, 1])).stdout;
  } else {
    // rename 이면 원래 경로도 pathspec 에 넣어야 rename 으로 인식된다
    const paths = change?.origPath ? [change.origPath, change.path] : [change?.path ?? file];
    diffOut = (await git(root, ["diff", base, "--", ...paths])).stdout;
    numstatOut = (await git(root, ["diff", "--numstat", base, "--", ...paths])).stdout;
  }

  const stats = parseNumstat(numstatOut);
  return {
    root,
    file: change?.path ?? file,
    status: change?.status ?? null,
    untracked: !!change?.untracked,
    binary: stats.binary,
    additions: stats.additions,
    deletions: stats.deletions,
    diff: diffOut,
  };
}

// ---------------------------------------------------------------------------
// 스냅샷: 작업 기록(Record)용으로 현재 저장소 상태 전체를 한 번에 수집
// ---------------------------------------------------------------------------

export interface ChangeSnapshot {
  change: FileChange;
  diff: FileDiff;
}

export interface RepoSnapshot {
  root: string;
  branch: string | null; // detached HEAD 이면 null
  head: string | null; // 커밋이 없으면 null
  items: ChangeSnapshot[]; // listChanges 순서
}

/** listChanges + 항목별 diffOne. /api/changes, /api/diff 와 같은 로직이라 결과가 일치한다 */
export async function snapshotRepo(root: string): Promise<RepoSnapshot> {
  const branch = (await git(root, ["branch", "--show-current"])).stdout.trim() || null;
  const headExists = await hasHead(root);
  const head = headExists ? (await git(root, ["rev-parse", "HEAD"])).stdout.trim() : null;
  const base = headExists ? "HEAD" : EMPTY_TREE;

  const items: ChangeSnapshot[] = [];
  for (const change of await listChanges(root)) {
    items.push({ change, diff: await diffOne(root, base, change, change.path) });
  }
  return { root, branch, head, items };
}

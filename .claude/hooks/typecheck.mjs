// PostToolUse hook: Edit/Write 로 backend/ 또는 frontend/ 의 TS 파일이 바뀌면 그 패키지만 tsc --noEmit 으로 검사한다.
//
// - 입력: stdin 으로 받는 hook JSON ({ tool_input: { file_path }, cwd, ... })
// - 타입 오류가 있으면 exit 2 + stderr 로 오류를 Claude 에게 돌려준다 (수정하도록)
// - 대상이 아니거나 node_modules 가 없으면 조용히 exit 0
//
// Windows(Git Bash)에서도 동작하도록 셸/npx 를 거치지 않고 현재 node 로 로컬 tsc 를 직접 실행한다.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PACKAGES = ["backend", "frontend"];
const TS_FILE = /\.(ts|tsx|mts|cts)$|(^|[\\/])tsconfig[^\\/]*\.json$/i;

let raw = "";
for await (const chunk of process.stdin) raw += chunk;

let input;
try {
  input = JSON.parse(raw);
} catch {
  process.exit(0);
}

const filePath = input?.tool_input?.file_path;
if (!filePath || !TS_FILE.test(filePath)) process.exit(0);

const projectDir = path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
const rel = path.relative(projectDir, path.resolve(projectDir, filePath));
if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) process.exit(0);

const pkg = rel.split(/[\\/]/)[0];
if (!PACKAGES.includes(pkg)) process.exit(0);

const pkgDir = path.join(projectDir, pkg);
const tsc = path.join(pkgDir, "node_modules", "typescript", "bin", "tsc");
if (!fs.existsSync(tsc)) {
  process.stderr.write(`[typecheck] ${pkg}/node_modules 가 없어 타입 검사를 건너뜁니다. (npm --prefix ${pkg} install)\n`);
  process.exit(0);
}

const r = spawnSync(process.execPath, [tsc, "--noEmit", "-p", path.join(pkgDir, "tsconfig.json"), "--pretty", "false"], {
  cwd: pkgDir,
  encoding: "utf8",
  windowsHide: true,
});

if (r.status === 0) process.exit(0);

const out = `${r.stdout || ""}${r.stderr || ""}`.trim();
const lines = out.split(/\r?\n/);
const shown = lines.slice(0, 40).join("\n") + (lines.length > 40 ? `\n… (${lines.length - 40}줄 생략)` : "");
process.stderr.write(`[typecheck] ${pkg}: tsc --noEmit 실패 — 아래 타입 오류를 고치세요.\n${shown}\n`);
process.exit(2);

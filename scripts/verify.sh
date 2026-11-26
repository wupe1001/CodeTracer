#!/usr/bin/env bash
# =============================================================================
# CodeTracer MVP 검증 스크립트
#
# 임시 Git 저장소를 만들고 파일 추가/수정/삭제/untracked 상황을 구성한 뒤,
# git 명령의 결과(기준값)와 CodeTracer API 결과를 비교해 기준별 PASS/FAIL 을 출력한다.
#
#   기준값: git status --porcelain --untracked-files=all
#           git diff --numstat HEAD
#           git diff HEAD -- <file>
#
# 사용법:  bash scripts/verify.sh
#   - 백엔드가 이미 떠 있으면(API_URL, 기본 http://127.0.0.1:4567) 그대로 사용
#   - 아니면 backend 를 빌드 후 임시로 띄우고 끝나면 종료
# 요구사항: bash, git, curl, node (jq 불필요)
# =============================================================================
set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-4567}"
API="${API_URL:-http://127.0.0.1:$PORT}"

PASS=0
FAIL=0
SERVER_PID=""
WORK="$(mktemp -d)"

cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# ----------------------------------------------------------------------------- helpers
pass() { echo "  [PASS] $1"; PASS=$((PASS + 1)); }
fail() {
  echo "  [FAIL] $1"
  if [ $# -ge 3 ]; then
    echo "         --- expected (git) ---"; printf '%s\n' "$2" | sed 's/^/         /'
    echo "         --- actual (API) -----"; printf '%s\n' "$3" | sed 's/^/         /'
  fi
  FAIL=$((FAIL + 1))
}
# check <기준 이름> <기대값> <실제값>
check() { if [ "$2" == "$3" ]; then pass "$1"; else fail "$1" "$2" "$3"; fi; }

# Windows(Git Bash)에서는 Node 서버가 이해할 수 있도록 C:/... 형식으로 변환
native_path() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

# json '<JS 식>'  : stdin 의 JSON 을 o 로 받아 식을 평가해 출력 (jq 대용)
json() {
  node -e '
    let s = "";
    process.stdin.on("data", d => s += d).on("end", () => {
      let o; try { o = JSON.parse(s); } catch { process.stdout.write("<invalid json>"); return; }
      const v = new Function("o", "return (" + process.argv[1] + ")")(o);
      process.stdout.write(v === undefined ? "undefined" : typeof v === "string" ? v : JSON.stringify(v));
    });' "$1"
}

# api <endpoint> <repo-path> [file]
api() {
  local args=(-sS -G "$API$1" --data-urlencode "path=$2")
  [ $# -ge 3 ] && args+=(--data-urlencode "file=$3")
  curl "${args[@]}"
}
api_status() {
  curl -s -o /dev/null -w '%{http_code}' -G "$API$1" --data-urlencode "path=$2" --data-urlencode "file=$3"
}

# ----------------------------------------------------------------------------- server
if curl -sf "$API/api/health" >/dev/null 2>&1; then
  echo "▶ 실행 중인 백엔드 사용: $API"
else
  if [ ! -d "$ROOT_DIR/backend/node_modules" ]; then
    echo "backend/node_modules 가 없습니다. 먼저 'cd backend && npm install' 을 실행하세요." >&2
    exit 2
  fi
  echo "▶ 백엔드 빌드 및 임시 실행 (port $PORT)"
  (cd "$ROOT_DIR/backend" && npm run build --silent) || { echo "backend 빌드 실패" >&2; exit 2; }
  PORT="$PORT" node "$ROOT_DIR/backend/dist/server.js" >"$WORK/server.log" 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 40); do
    curl -sf "$API/api/health" >/dev/null 2>&1 && break
    sleep 0.25
  done
  if ! curl -sf "$API/api/health" >/dev/null 2>&1; then
    echo "백엔드가 시작되지 않았습니다:" >&2; cat "$WORK/server.log" >&2; exit 2
  fi
fi

# ----------------------------------------------------------------------------- 임시 저장소 구성
REPO="$WORK/repo"
NOREPO="$WORK/not-a-repo"
mkdir -p "$REPO" "$NOREPO"
G() { git -C "$REPO" -c core.quotepath=false "$@"; }

G init -q
G config user.name "CodeTracer Verify"
G config user.email "verify@example.com"
G config core.autocrlf false
G checkout -q -b verify-branch

printf 'line1\nline2\nline3\n'          > "$REPO/modify.txt"
printf 'alpha\nbeta\n'                  > "$REPO/staged.txt"
printf 'to be deleted\nbye\n'           > "$REPO/delete.txt"
printf 'keep\n'                          > "$REPO/keep.txt"
G add -A && G commit -q -m "initial commit"
printf 'keep\nmore\n'                    > "$REPO/keep.txt"
G add -A && G commit -q -m "verify: second commit"

# 변경 구성
printf 'line1\nline2 changed\nline3\nline4\n' > "$REPO/modify.txt"     # " M" 수정(unstaged): +2 -1
printf 'alpha\nBETA\ngamma\n' > "$REPO/staged.txt"; G add staged.txt    # "M " 수정(staged)  : +2 -1
rm "$REPO/delete.txt"                                                   # " D" 삭제           : +0 -2
printf 'new\nfile\n' > "$REPO/added.txt"; G add added.txt               # "A " 추가(staged)  : +2 -0
printf 'hello\nuntracked\nworld\n' > "$REPO/untracked.txt"              # "??" untracked      : +3
mkdir -p "$REPO/nested/dir"; printf 'deep\n' > "$REPO/nested/dir/deep.txt"   # "??" 하위 디렉터리 untracked

NREPO="$(native_path "$REPO")"
NNOREPO="$(native_path "$NOREPO")"

echo "▶ 임시 저장소: $NREPO"
echo

# ----------------------------------------------------------------------------- 1. /api/repo
echo "[1] GET /api/repo"
REPO_JSON="$(api /api/repo "$NREPO")"
check "isRepo = true"                              "true"                                  "$(echo "$REPO_JSON" | json 'o.isRepo')"
check "브랜치 = git branch --show-current"          "$(G branch --show-current)"            "$(echo "$REPO_JSON" | json 'o.branch')"
check "커밋 해시 = git rev-parse HEAD"               "$(G rev-parse HEAD)"                   "$(echo "$REPO_JSON" | json 'o.latestCommit && o.latestCommit.hash')"
check "커밋 메시지 = git log -1 %s"                  "$(G log -1 --format=%s)"               "$(echo "$REPO_JSON" | json 'o.latestCommit && o.latestCommit.message')"
check "작성자 = git log -1 %an"                      "$(G log -1 --format=%an)"              "$(echo "$REPO_JSON" | json 'o.latestCommit && o.latestCommit.author')"
check "날짜 = git log -1 %aI"                        "$(G log -1 --format=%aI)"              "$(echo "$REPO_JSON" | json 'o.latestCommit && o.latestCommit.date')"
check "Git 저장소가 아닌 경로 → isRepo = false"      "false"                                 "$(api /api/repo "$NNOREPO" | json 'o.isRepo')"
echo

# ----------------------------------------------------------------------------- 2. /api/changes
echo "[2] GET /api/changes"
CHANGES_JSON="$(api /api/changes "$NREPO")"
EXPECTED_STATUS="$(G status --porcelain --untracked-files=all | LC_ALL=C sort)"
ACTUAL_STATUS="$(echo "$CHANGES_JSON" | json 'o.changes.map(c => c.xy + " " + c.path).join("\n")' | LC_ALL=C sort)"
check "XY+경로 목록 = git status --porcelain -uall" "$EXPECTED_STATUS" "$ACTUAL_STATUS"

kind_of() { echo "$CHANGES_JSON" | json "(o.changes.find(c => c.path === '$1') || {}).status"; }
check "modify.txt  → M (unstaged 수정)"   "M" "$(kind_of modify.txt)"
check "staged.txt  → M (staged 수정)"     "M" "$(kind_of staged.txt)"
check "delete.txt  → D (삭제)"            "D" "$(kind_of delete.txt)"
check "added.txt   → A (추가)"            "A" "$(kind_of added.txt)"
check "untracked.txt → ? (untracked 포함)" "?" "$(kind_of untracked.txt)"
check "nested/dir/deep.txt → ? (하위 디렉터리 untracked 도 파일 단위)" "?" "$(kind_of nested/dir/deep.txt)"
echo

# ----------------------------------------------------------------------------- 3. /api/diff (tracked)
echo "[3] GET /api/diff — tracked 파일 (HEAD 기준)"
EXPECTED_NUMSTAT="$(G diff --numstat HEAD | LC_ALL=C sort)"
ACTUAL_NUMSTAT=""
DIFF_BODY_OK=1
DIFF_BODY_DETAIL=""
TRACKED_FILES="$(echo "$CHANGES_JSON" | json 'o.changes.filter(c => !c.untracked).map(c => c.path).join("\n")')"
while IFS= read -r f; do
  [ -z "$f" ] && continue
  D="$(api /api/diff "$NREPO" "$f")"
  ACTUAL_NUMSTAT+="$(echo "$D" | json 'o.additions + "\t" + o.deletions + "\t" + o.file')"$'\n'
  if [ "$(G diff HEAD -- "$f")" != "$(echo "$D" | json 'o.diff')" ]; then
    DIFF_BODY_OK=0; DIFF_BODY_DETAIL+="$f "
  fi
done <<< "$TRACKED_FILES"
ACTUAL_NUMSTAT="$(printf '%s' "$ACTUAL_NUMSTAT" | sed '/^$/d' | LC_ALL=C sort)"
check "추가/삭제 줄 수 = git diff --numstat HEAD" "$EXPECTED_NUMSTAT" "$ACTUAL_NUMSTAT"
if [ $DIFF_BODY_OK -eq 1 ]; then pass "diff 본문 = git diff HEAD -- <file> (모든 tracked 변경 파일)"
else fail "diff 본문 = git diff HEAD -- <file>  (불일치: $DIFF_BODY_DETAIL)"; fi
echo

# ----------------------------------------------------------------------------- 4. /api/diff (untracked)
echo "[4] GET /api/diff — untracked 새 파일"
for f in untracked.txt nested/dir/deep.txt; do
  D="$(api /api/diff "$NREPO" "$f")"
  LINES="$(wc -l < "$REPO/$f" | tr -d ' ')"
  check "$f: 추가 줄 수 = wc -l ($LINES), 삭제 0" "$LINES 0" "$(echo "$D" | json 'o.additions + " " + o.deletions')"
  EXPECTED_PLUS="$(sed 's/^/+/' "$REPO/$f")"
  ACTUAL_PLUS="$(echo "$D" | json 'o.diff.split("\n").filter(l => l.startsWith("+") && !l.startsWith("+++")).join("\n")')"
  check "$f: diff 에 파일 전체가 '+' 줄로 표시" "$EXPECTED_PLUS" "$ACTUAL_PLUS"
done
echo

# ----------------------------------------------------------------------------- 5. 입력 검증
echo "[5] 입력 검증"
check "저장소 밖 경로(file=../x) → HTTP 400" "400" "$(api_status /api/diff "$NREPO" "../outside.txt")"
check "Git 저장소가 아닌 경로의 /api/changes → HTTP 400" "400" "$(curl -s -o /dev/null -w '%{http_code}' -G "$API/api/changes" --data-urlencode "path=$NNOREPO")"
echo

# ----------------------------------------------------------------------------- 결과
TOTAL=$((PASS + FAIL))
echo "=============================================="
echo " 결과: $PASS / $TOTAL PASS, $FAIL FAIL"
echo "=============================================="
[ $FAIL -eq 0 ]

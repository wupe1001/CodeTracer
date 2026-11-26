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

# api <endpoint> <repo-path> [file] [xy]
api() {
  local args=(-sS -G "$API$1" --data-urlencode "path=$2")
  [ $# -ge 3 ] && args+=(--data-urlencode "file=$3")
  [ $# -ge 4 ] && [ -n "$4" ] && args+=(--data-urlencode "xy=$4")
  curl "${args[@]}"
}

# 파일의 줄 수. wc -l 은 개행 문자 수라 끝 개행이 없는 마지막 줄을 세지 않으므로 awk 로 센다
line_count() { awk 'END { print NR }' "$1"; }

# 임시 폴더가 다른 Git 저장소 안에 있더라도 그 위로 저장소를 찾아 올라가지 않게 한다.
# (임시로 띄우는 백엔드도 이 환경 변수를 물려받는다. 이미 떠 있는 백엔드에는 적용되지 않는다)
export GIT_CEILING_DIRECTORIES="$(native_path "$WORK")"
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
printf 'glob\n'                          > "$REPO/a[1].txt"
printf 'plain\n'                         > "$REPO/a1.txt"
printf 'dots\n'                          > "$REPO/..foo.txt"
printf 'dup-one\ndup-two\n'              > "$REPO/dup.txt"   # added.txt 와 겹치는 줄이 없어야 rename 으로 잡히지 않음
printf 'base\n'                          > "$REPO/conflict.txt"
G add -A && G commit -q -m "initial commit"

# 충돌용 브랜치: conflict.txt 의 같은 줄을 양쪽에서 다르게 수정
G checkout -q -b verify-conflict
printf 'theirs\n' > "$REPO/conflict.txt"
G commit -q -am "verify: conflict side"
G checkout -q verify-branch

printf 'keep\nmore\n'                    > "$REPO/keep.txt"
printf 'ours\n'                          > "$REPO/conflict.txt"
G add -A && G commit -q -m "verify: second commit"

# 병합 충돌을 먼저 만든다 (git merge 는 스테이징된 변경이 있으면 거부하므로)
G merge -q verify-conflict >/dev/null 2>&1                              # "UU" 충돌

# 변경 구성
printf 'line1\nline2 changed\nline3\nline4\n' > "$REPO/modify.txt"     # " M" 수정(unstaged): +2 -1
printf 'alpha\nBETA\ngamma\n' > "$REPO/staged.txt"; G add staged.txt    # "M " 수정(staged)  : +2 -1
rm "$REPO/delete.txt"                                                   # " D" 삭제           : +0 -2
printf 'new\nfile\n' > "$REPO/added.txt"; G add added.txt               # "A " 추가(staged)  : +2 -0
printf 'hello\nuntracked\nworld\n' > "$REPO/untracked.txt"              # "??" untracked      : +3
mkdir -p "$REPO/nested/dir"; printf 'deep\n' > "$REPO/nested/dir/deep.txt"   # "??" 하위 디렉터리 untracked
printf 'x\ny' > "$REPO/noeol.txt"                                       # "??" 끝 개행 없음  : +2
printf 'intent\nto add\n' > "$REPO/ita.txt"; G add -N ita.txt           # " A" intent-to-add : +2
printf 'more\n' >> "$REPO/a[1].txt"                                     # " M" glob 문자 파일명: +1
printf 'x\ny\n' >> "$REPO/a1.txt"                                       # " M" (a[1].txt 와 합산되면 안 됨): +2
printf 'more\n' >> "$REPO/..foo.txt"                                    # " M" '..' 로 시작하는 파일명: +1
G rm -q --cached dup.txt                                                # "D " + "??" 같은 경로 두 항목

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

# kind_of <path> [xy] : xy 를 주면 경로와 xy 가 모두 같은 항목의 유형
kind_of() { echo "$CHANGES_JSON" | json "(o.changes.find(c => c.path === '$1' && ('${2-}' === '' || c.xy === '${2-}')) || {}).status"; }
check "modify.txt  → M (unstaged 수정)"   "M" "$(kind_of modify.txt)"
check "staged.txt  → M (staged 수정)"     "M" "$(kind_of staged.txt)"
check "delete.txt  → D (삭제)"            "D" "$(kind_of delete.txt)"
check "added.txt   → A (추가)"            "A" "$(kind_of added.txt)"
check "untracked.txt → ? (untracked 포함)" "?" "$(kind_of untracked.txt)"
check "nested/dir/deep.txt → ? (하위 디렉터리 untracked 도 파일 단위)" "?" "$(kind_of nested/dir/deep.txt)"
check "ita.txt (\" A\" intent-to-add) → A"  "A" "$(kind_of ita.txt)"
check "conflict.txt (\"UU\" 충돌) → C"      "C" "$(kind_of conflict.txt)"
check "dup.txt \"D \" 항목 → D"             "D" "$(kind_of dup.txt 'D ')"
check "dup.txt \"??\" 항목 → ?"             "?" "$(kind_of dup.txt '??')"
echo

# ----------------------------------------------------------------------------- 3. /api/diff (tracked)
echo "[3] GET /api/diff — tracked 파일 (HEAD 기준)"
EXPECTED_NUMSTAT="$(G diff --numstat HEAD | LC_ALL=C sort)"
ACTUAL_NUMSTAT=""
DIFF_BODY_OK=1
DIFF_BODY_DETAIL=""
# "xy<TAB>path" 목록 (xy 는 앞 공백을 포함하므로 IFS 를 탭으로만 둔다)
TRACKED_FILES="$(echo "$CHANGES_JSON" | json 'o.changes.filter(c => !c.untracked).map(c => c.xy + "\t" + c.path).join("\n")')"
while IFS=$'\t' read -r xy f; do
  [ -z "$f" ] && continue
  D="$(api /api/diff "$NREPO" "$f" "$xy")"
  ACTUAL_NUMSTAT+="$(echo "$D" | json 'o.additions + "\t" + o.deletions + "\t" + o.file')"$'\n'
  # 기준값도 --literal-pathspecs 로 해당 파일 하나만 (a[1].txt 가 a1.txt 를 glob 매칭하지 않도록)
  if [ "$(G --literal-pathspecs diff HEAD -- "$f")" != "$(echo "$D" | json 'o.diff')" ]; then
    DIFF_BODY_OK=0; DIFF_BODY_DETAIL+="$f "
  fi
done <<< "$TRACKED_FILES"
ACTUAL_NUMSTAT="$(printf '%s' "$ACTUAL_NUMSTAT" | sed '/^$/d' | LC_ALL=C sort)"
check "추가/삭제 줄 수 = git diff --numstat HEAD" "$EXPECTED_NUMSTAT" "$ACTUAL_NUMSTAT"
if [ $DIFF_BODY_OK -eq 1 ]; then pass "diff 본문 = git diff HEAD -- <file> (모든 tracked 변경 파일)"
else fail "diff 본문 = git diff HEAD -- <file>  (불일치: $DIFF_BODY_DETAIL)"; fi

check "a[1].txt: 줄 수가 a1.txt 와 합산되지 않음 (+1 -0)" \
  "1 0" "$(api /api/diff "$NREPO" 'a[1].txt' | json 'o.additions + " " + o.deletions')"
check "a[1].txt: diff 에 a1.txt 가 섞이지 않음" \
  "false" "$(api /api/diff "$NREPO" 'a[1].txt' | json 'o.diff.includes("a/a1.txt")')"
check "..foo.txt: 정상 조회 (+1 -0)" \
  "1 0" "$(api /api/diff "$NREPO" '..foo.txt' | json 'o.additions + " " + o.deletions')"
DUP_D="$(api /api/diff "$NREPO" dup.txt 'D ')"
check "dup.txt \"D \" 항목: 삭제 diff (+0 -2)"  "0 2 D" "$(echo "$DUP_D" | json 'o.additions + " " + o.deletions + " " + o.status')"
check "dup.txt \"D \" 항목: diff 본문 = git diff HEAD -- dup.txt" \
  "$(G --literal-pathspecs diff HEAD -- dup.txt)" "$(echo "$DUP_D" | json 'o.diff')"
echo

# ----------------------------------------------------------------------------- 4. /api/diff (untracked)
echo "[4] GET /api/diff — untracked 새 파일"
# dup.txt 는 같은 경로의 "D " 항목과 별개인 "??" 항목으로 조회한다
for f in untracked.txt nested/dir/deep.txt noeol.txt dup.txt; do
  D="$(api /api/diff "$NREPO" "$f" '??')"
  LINES="$(line_count "$REPO/$f")"
  check "$f: 추가 줄 수 = 파일 줄 수 ($LINES), 삭제 0" "$LINES 0" "$(echo "$D" | json 'o.additions + " " + o.deletions')"
  EXPECTED_PLUS="$(sed 's/^/+/' "$REPO/$f")"
  ACTUAL_PLUS="$(echo "$D" | json 'o.diff.split("\n").filter(l => l.startsWith("+") && !l.startsWith("+++")).join("\n")')"
  check "$f: diff 에 파일 전체가 '+' 줄로 표시" "$EXPECTED_PLUS" "$ACTUAL_PLUS"
done
echo

# ----------------------------------------------------------------------------- 5. 입력 검증
echo "[5] 입력 검증"
check "저장소 밖 경로(file=../x) → HTTP 400" "400" "$(api_status /api/diff "$NREPO" "../outside.txt")"
check "저장소 밖 경로(file=..) → HTTP 400"   "400" "$(api_status /api/diff "$NREPO" "..")"
check "'..' 로 시작하는 파일명(file=..foo.txt) → HTTP 200" "200" "$(api_status /api/diff "$NREPO" "..foo.txt")"
check "Git 저장소가 아닌 경로의 /api/changes → HTTP 400" "400" "$(curl -s -o /dev/null -w '%{http_code}' -G "$API/api/changes" --data-urlencode "path=$NNOREPO")"
echo

# ----------------------------------------------------------------------------- 결과
TOTAL=$((PASS + FAIL))
echo "=============================================="
echo " 결과: $PASS / $TOTAL PASS, $FAIL FAIL"
echo "=============================================="
[ $FAIL -eq 0 ]

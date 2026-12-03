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

# post <endpoint> <json> [추가 curl 인자...] : JSON 본문 POST, 응답 본문 출력
post() { local ep="$1" body="$2"; shift 2; curl -sS -X POST -H 'Content-Type: application/json' --data-binary "$body" "$@" "$API$ep"; }
# post_status <endpoint> <json> [추가 curl 인자...] : HTTP 상태 코드만
post_status() { local ep="$1" body="$2"; shift 2; curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data-binary "$body" "$@" "$API$ep"; }
# get_status <url-path> : GET 의 HTTP 상태 코드만
get_status() { curl -s -o /dev/null -w '%{http_code}' "$API$1"; }

# jobj key value [key value ...] : JSON 객체 생성. 값 "true"/"false" 는 boolean, 나머지는 문자열 (이스케이프는 node 가 처리)
jobj() {
  node -e '
    const a = process.argv.slice(1), o = {};
    for (let i = 0; i < a.length; i += 2) o[a[i]] = a[i + 1] === "true" ? true : a[i + 1] === "false" ? false : a[i + 1];
    process.stdout.write(JSON.stringify(o));' "$@"
}

# set_test_config <repo> <testCommand> <timeoutSec> : 대상 저장소 루트에 .codetracer.json 작성
set_test_config() {
  node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ testCommand: process.argv[2], timeoutSec: Number(process.argv[3]) }))' \
    "$(native_path "$1")/.codetracer.json" "$2" "$3"
}

# expected_exit <dir> <command> : 같은 명령을 셸에서 직접 실행했을 때의 종료 코드 (테스트 결과 기대값)
expected_exit() { (cd "$1" && bash -c "$2" >/dev/null 2>&1; echo $?); }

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
  # 프로덕션 정적 서빙 검사용: 서버는 시작할 때 frontend/dist 유무를 보므로 먼저 빌드해 둔다
  if [ ! -f "$ROOT_DIR/frontend/dist/index.html" ] && [ -d "$ROOT_DIR/frontend/node_modules" ]; then
    echo "▶ 프론트엔드 빌드 (frontend/dist 없음)"
    (cd "$ROOT_DIR/frontend" && npm run build --silent >/dev/null) || { echo "frontend 빌드 실패" >&2; exit 2; }
  fi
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

# ----------------------------------------------------------------------------- 6. 작업 기록
echo "[6] 작업 기록 — POST/GET /api/records, CLI"
CLI="$ROOT_DIR/backend/dist/cli.js"
if [ ! -f "$CLI" ]; then (cd "$ROOT_DIR/backend" && npm run build --silent) || { echo "backend 빌드 실패" >&2; exit 2; }; fi

STATUS_BEFORE="$(G status --porcelain --untracked-files=all)"
R1="$(post /api/records "$(jobj path "$NREPO" title "첫 기록" reason "verify: 스냅샷 검사")")"
R1_ID="$(echo "$R1" | json 'o.id')"
STATUS_AFTER="$(G status --porcelain --untracked-files=all)"
GITDIR="$(G rev-parse --absolute-git-dir)"

check "기록 생성 후 git status 가 바뀌지 않음" "$STATUS_BEFORE" "$STATUS_AFTER"
check "기록 파일 = <git-dir>/codetracer/records/<id>.json" "yes" \
  "$([ -n "$R1_ID" ] && [ -f "$GITDIR/codetracer/records/$R1_ID.json" ] && echo yes || echo "no ($R1)")"
check "기록 changes (XY+경로) = git status --porcelain -uall" \
  "$(printf '%s\n' "$STATUS_BEFORE" | LC_ALL=C sort)" \
  "$(echo "$R1" | json 'o.changes.map(c => c.xy + " " + c.path).join("\n")' | LC_ALL=C sort)"

EXPECTED_TRACKED_NUMSTAT="$(G --literal-pathspecs diff --numstat HEAD | LC_ALL=C sort)"
check "기록 tracked 줄 수 = git diff --numstat HEAD" "$EXPECTED_TRACKED_NUMSTAT" \
  "$(echo "$R1" | json 'o.changes.filter(c => c.xy !== "??").map(c => c.additions + "\t" + c.deletions + "\t" + c.path).join("\n")' | LC_ALL=C sort)"

EXPECTED_UNTRACKED_NUMSTAT="$(G status --porcelain --untracked-files=all | sed -n 's/^?? //p' | while IFS= read -r f; do
  printf '%s\t0\t%s\n' "$(line_count "$REPO/$f")" "$f"; done | LC_ALL=C sort)"
check "기록 untracked 줄 수 = 파일 줄 수, 삭제 0" "$EXPECTED_UNTRACKED_NUMSTAT" \
  "$(echo "$R1" | json 'o.changes.filter(c => c.xy === "??").map(c => c.additions + "\t" + c.deletions + "\t" + c.path).join("\n")' | LC_ALL=C sort)"

# patch 의 +/- 줄 수 합계 = (git numstat + untracked 줄 수) 합계
EXPECTED_PATCH_SUM="$(printf '%s\n%s\n' "$EXPECTED_TRACKED_NUMSTAT" "$EXPECTED_UNTRACKED_NUMSTAT" | awk -F'\t' 'NF >= 3 { a += $1; d += $2 } END { print a + 0, d + 0 }')"
check "기록 patch 의 +/- 줄 합계 = git 기준 합계, truncated=false" "$EXPECTED_PATCH_SUM false" \
  "$(echo "$R1" | json '(() => { const ls = o.patch.split("\n"); const a = ls.filter(l => l.startsWith("+") && !l.startsWith("+++")).length; const d = ls.filter(l => l.startsWith("-") && !l.startsWith("---")).length; return a + " " + d + " " + o.truncated; })()')"
check "기록 repo = git branch --show-current, git rev-parse HEAD" "$(G branch --show-current) $(G rev-parse HEAD)" \
  "$(echo "$R1" | json 'o.repo.branch + " " + o.repo.head')"
check "설정 파일 없는 저장소에서 runTests=false → test = null, source = manual" "null manual" \
  "$(echo "$R1" | json 'JSON.stringify(o.test) + " " + o.source')"
check "GET /api/records/:id = 저장된 기록 (patch 포함)" "$(echo "$R1" | json 'o.id + "|" + o.patch.length')" \
  "$(curl -sS -G "$API/api/records/$R1_ID" --data-urlencode "path=$NREPO" | json 'o.id + "|" + o.patch.length')"

R2_ID="$(post /api/records "$(jobj path "$NREPO" title "두 번째 기록" reason "verify: 목록 순서" runTests true)" | json 'o.id')"
CLI_OUT="$(node "$CLI" record --path "$NREPO" --title "CLI 기록" --reason "verify: CLI 로 생성" --source agent-hook)"
CLI_EXIT=$?
R3_ID="$(echo "$CLI_OUT" | json 'o.id')"
check "CLI record → 종료 코드 0, source = agent-hook" "0 agent-hook" "$CLI_EXIT $(echo "$CLI_OUT" | json 'o.source')"

LIST="$(curl -sS -G "$API/api/records" --data-urlencode "path=$NREPO")"
check "목록 최신순: 맨 앞 3개 = CLI 기록, 두 번째, 첫 번째" "$R3_ID $R2_ID $R1_ID" \
  "$(echo "$LIST" | json 'o.records.slice(0, 3).map(r => r.id).join(" ")')"
check "목록 전체가 createdAt 내림차순" "true" \
  "$(echo "$LIST" | json 'o.records.every((r, i, a) => i === 0 || a[i - 1].createdAt >= r.createdAt)')"
check "CLI 로 만든 기록이 API 목록에 source=agent-hook 으로 나옴" "agent-hook" \
  "$(echo "$LIST" | json "(o.records.find(r => r.id === '$R3_ID') || {}).source")"
check "목록 항목에 patch 없음 (요약)" "true" "$(echo "$LIST" | json 'o.records.length >= 3 && o.records.every(r => !("patch" in r))')"
check "목록 생성 후에도 git status 불변" "$STATUS_BEFORE" "$(G status --porcelain --untracked-files=all)"

BAD_ID_URL="/api/records/not-a-valid-id?path=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$NREPO")"
TRAVERSAL_URL="/api/records/..%2F..%2Fconfig?path=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$NREPO")"
MISSING_URL="/api/records/20000101T000000000Z-abcdef?path=$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$NREPO")"
check "잘못된 id 형식 → HTTP 400"              "400" "$(get_status "$BAD_ID_URL")"
check "경로 조작 id (..%2F..%2Fconfig) → HTTP 400" "400" "$(get_status "$TRAVERSAL_URL")"
check "형식은 맞지만 없는 id → HTTP 404"        "404" "$(get_status "$MISSING_URL")"
check "title 없이 POST → HTTP 400"             "400" "$(post_status /api/records "$(jobj path "$NREPO" reason "r")")"
check "잘못된 source → HTTP 400"               "400" "$(post_status /api/records "$(jobj path "$NREPO" title t reason r source evil)")"
check "다른 사이트 Origin 의 POST → HTTP 403"   "403" "$(post_status /api/records "$(jobj path "$NREPO" title t reason r)" -H 'Origin: https://evil.example')"
check "Git 저장소가 아닌 경로로 POST → HTTP 400" "400" "$(post_status /api/records "$(jobj path "$NNOREPO" title t reason r)")"
echo

# ----------------------------------------------------------------------------- 7. 테스트 실행
echo "[7] 테스트 실행 — POST /api/tests/run, 기록의 test"
TREPO="$WORK/test-repo"
mkdir -p "$TREPO"
T() { git -C "$TREPO" -c core.quotepath=false "$@"; }
T init -q
T config user.name "CodeTracer Verify"
T config user.email "verify@example.com"
T config core.autocrlf false
printf 'base\n' > "$TREPO/base.txt"
T add -A && T commit -q -m "test repo"
NTREPO="$(native_path "$TREPO")"
run_tests() { post /api/tests/run "$(jobj path "$NTREPO")"; }

test_config() { curl -sS -G "$API/api/tests/config" --data-urlencode "path=$NTREPO"; }

check "설정 파일 없음 → test = null (생략)" "null" "$(run_tests | json 'JSON.stringify(o.test)')"
check "설정 파일 없음 → GET /api/tests/config configured=false" "false null" \
  "$(test_config | json 'o.configured + " " + o.error')"
printf '{ not json' > "$TREPO/.codetracer.json"
check "설정 파일 형식 오류 → configured=false, error 있음" "false true" \
  "$(test_config | json 'o.configured + " " + (typeof o.error === "string" && o.error.length > 0)')"

CMD_PASS="node -e \"for(let i=1;i<=300;i++)console.log('line'+i)\""
set_test_config "$TREPO" "$CMD_PASS" 60
check "설정 파일 있음 → configured=true, testCommand·timeoutSec 일치" "true|$CMD_PASS|60" \
  "$(test_config | json 'o.configured + "|" + o.testCommand + "|" + o.timeoutSec')"
EXP="$(expected_exit "$TREPO" "$CMD_PASS")"
RES="$(run_tests)"
check "성공 명령 → exitCode = 셸 실행 결과($EXP), passed=true, timedOut=false" "$EXP true false" \
  "$(echo "$RES" | json 'o.test.exitCode + " " + o.test.passed + " " + o.test.timedOut')"
check "output = 마지막 200줄 (line101 … line300)" "200 line101 line300" \
  "$(echo "$RES" | json '(() => { const l = o.test.output.split("\n"); return l.length + " " + l[0] + " " + l[l.length - 1]; })()')"
check "command 가 설정 값과 같음" "$CMD_PASS" "$(echo "$RES" | json 'o.test.command')"

CMD_FAIL='node -e "process.exit(3)"'
set_test_config "$TREPO" "$CMD_FAIL" 60
EXP="$(expected_exit "$TREPO" "$CMD_FAIL")"
check "실패 명령 → exitCode = 셸 실행 결과($EXP), passed=false" "$EXP false" \
  "$(run_tests | json 'o.test.exitCode + " " + o.test.passed')"

CMD_SLOW='node -e "setTimeout(()=>{},30000)"'
set_test_config "$TREPO" "$CMD_SLOW" 1
RES="$(run_tests)"
check "timeout 1초 → timedOut=true, passed=false, exitCode=null" "true false null" \
  "$(echo "$RES" | json 'o.test.timedOut + " " + o.test.passed + " " + o.test.exitCode')"
check "timeout 후 바로 종료 (durationMs < 10000)" "true" "$(echo "$RES" | json 'o.test.durationMs >= 1000 && o.test.durationMs < 10000')"

set_test_config "$TREPO" 'node -e "process.exit(0)"' 60
check "기록 + runTests (성공 명령) → test.passed=true, exitCode=0" "true 0" \
  "$(post /api/records "$(jobj path "$NTREPO" title "테스트 포함 기록" reason "verify" runTests true)" | json 'o.test.passed + " " + o.test.exitCode')"
set_test_config "$TREPO" "$CMD_FAIL" 60
check "기록 + runTests (실패 명령) → test.passed=false, exitCode=$EXP" "false $EXP" \
  "$(post /api/records "$(jobj path "$NTREPO" title "실패 기록" reason "verify" runTests true)" | json 'o.test.passed + " " + o.test.exitCode')"
check "CLI --run-tests (실패 명령) → 기록 test.passed=false" "false" \
  "$(node "$CLI" record --path "$NTREPO" --title "CLI 테스트" --reason "verify" --run-tests | json 'o.test.passed')"

# patch 1MB 제한: 1MB 가 넘는 untracked 파일
awk 'BEGIN { for (i = 0; i < 40000; i++) print "0123456789012345678901234567890123456789 " i }' > "$TREPO/big.txt"
BIG="$(post /api/records "$(jobj path "$NTREPO" title "큰 변경" reason "verify: patch 제한")")"
check "patch 1MB 초과 → truncated=true, patch ≤ 1MB" "true true" \
  "$(echo "$BIG" | json 'o.truncated + " " + (Buffer.byteLength(o.patch, "utf8") <= 1048576)')"
check "잘려도 changes 줄 수는 전체 (big.txt = $(line_count "$TREPO/big.txt"))" "$(line_count "$TREPO/big.txt")" \
  "$(echo "$BIG" | json "(o.changes.find(c => c.path === 'big.txt') || {}).additions")"
echo

# ----------------------------------------------------------------------------- 8. Claude Code Hook
echo "[8] Claude Code Stop hook 자동 기록 — cli.js hook"
HREPO="$WORK/hook-repo"
mkdir -p "$HREPO"
H() { git -C "$HREPO" -c core.quotepath=false "$@"; }
H init -q
H config user.name "CodeTracer Verify"
H config user.email "verify@example.com"
H config core.autocrlf false
printf 'base\n' > "$HREPO/app.txt"
H add -A && H commit -q -m "hook repo"
NHREPO="$(native_path "$HREPO")"
HOOK_LOG="$(H rev-parse --absolute-git-dir)/codetracer/hook.log"

# 가짜 transcript (Claude Code JSONL 형식). 마지막 사용자 요청 뒤에 tool_result·메타 줄이 섞여 있다
TRANSCRIPT="$WORK/transcript.jsonl"
REQ="로그인 실패 시 에러 메시지가 화면에 안 보이는 문제를 고쳐줘. 원인을 확인하고 테스트도 추가해 줘. 이 문장은 제목 60자 자르기를 확인하려고 일부러 길게 씁니다."
node -e '
  const [file, req] = process.argv.slice(1);
  const L = (o) => JSON.stringify(o);
  const lines = [
    L({ type: "user", message: { role: "user", content: "이전 요청: README 고쳐줘" } }),
    L({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "이전 응답" }] } }),
    L({ type: "user", message: { role: "user", content: [{ type: "text", text: req }] } }),
    L({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "원인을 찾는 중입니다." }, { type: "tool_use", id: "t1", name: "Edit", input: {} }] } }),
    L({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } }),
    L({ type: "user", isMeta: true, message: { role: "user", content: "<system-reminder>메타</system-reminder>" } }),
    L({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "FINAL_RESPONSE 에러 메시지 렌더링을 고치고 테스트를 추가했습니다." }] } }),
  ];
  require("fs").writeFileSync(file, lines.join("\n") + "\n");' "$(native_path "$TRANSCRIPT")" "$REQ"

HOOK_JSON="$(jobj session_id verify transcript_path "$(native_path "$TRANSCRIPT")" cwd "$NHREPO" hook_event_name Stop stop_hook_active false)"
# run_hook <stdin> : 종료 코드 출력 (다른 디렉터리에서 실행해 cwd 폴백으로 엉뚱한 저장소에 기록되지 않는지도 함께 확인)
run_hook() { (cd "$WORK" && printf '%s' "$1" | node "$CLI" hook >/dev/null 2>&1; echo $?); }
hook_count() { curl -sS -G "$API/api/records" --data-urlencode "path=$NHREPO" | json 'o.records.length'; }
hook_latest() { curl -sS -G "$API/api/records" --data-urlencode "path=$NHREPO" | json "$1"; }

check "변경 없음 → exit 0, 기록 안 만듦" "0 0" "$(run_hook "$HOOK_JSON") $(hook_count)"
check "hook.log 에 no-changes 기록" "yes" "$(grep -q 'no-changes' "$HOOK_LOG" 2>/dev/null && echo yes || echo no)"

printf 'base\nfix 1\n' > "$HREPO/app.txt"
check "변경 있음 → exit 0, agent-hook 기록 1건" "0 1 agent-hook" "$(run_hook "$HOOK_JSON") $(hook_count) $(hook_latest 'o.records[0].source')"
EXPECTED_TITLE="$(node -e 'const c = Array.from(process.argv[1].replace(/\s+/g, " ").trim()); process.stdout.write(c.length > 60 ? c.slice(0, 60).join("") + "…" : c.join(""))' "$REQ")"
check "title = 마지막 사용자 요청 앞 60자" "$EXPECTED_TITLE" "$(hook_latest 'o.records[0].title')"
check "reason = 요청 전문 + Agent 마지막 응답 (이전 요청·tool_result 제외)" "true true false" \
  "$(hook_latest "[o.records[0].reason.includes($(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$REQ")), o.records[0].reason.includes('FINAL_RESPONSE'), o.records[0].reason.includes('이전 요청')].join(' ')")"
check "hook 기록 changes = git status --porcelain -uall" "$(H status --porcelain --untracked-files=all | LC_ALL=C sort)" \
  "$(hook_latest 'o.records[0].changes.map(c => c.xy + " " + c.path).join("\n")' | LC_ALL=C sort)"
check "같은 변경으로 다시 → exit 0, 기록 그대로 1건 (중복 방지)" "0 1" "$(run_hook "$HOOK_JSON") $(hook_count)"
check "hook.log 에 duplicate 기록" "yes" "$(grep -q 'duplicate' "$HOOK_LOG" 2>/dev/null && echo yes || echo no)"
printf 'base\nfix 2\n' > "$HREPO/app.txt"
check "변경이 달라지면 → 기록 2건" "0 2" "$(run_hook "$HOOK_JSON") $(hook_count)"

check "잘못된 입력: JSON 아님 → exit 0, 기록 그대로" "0 2" "$(run_hook 'not json {') $(hook_count)"
check "잘못된 입력: 빈 stdin → exit 0" "0" "$(run_hook '')"
check "잘못된 입력: 없는 cwd → exit 0" "0" "$(run_hook "$(jobj cwd "$NHREPO/does-not-exist" transcript_path x)")"
check "잘못된 입력: 저장소가 아닌 cwd → exit 0" "0" "$(run_hook "$(jobj cwd "$NNOREPO")")"
printf 'base\nfix 3\n' > "$HREPO/app.txt"
check "transcript 파일 없음 → exit 0, 대체 제목으로 기록 + hook.log 경고" "0 3 Claude Code 작업 (요청을 찾지 못함) yes" \
  "$(run_hook "$(jobj cwd "$NHREPO" transcript_path "$NHREPO/no-such-transcript.jsonl")") $(hook_count) $(hook_latest 'o.records[0].title') $(grep -q 'warn' "$HOOK_LOG" && echo yes || echo no)"

# runTestsOnHook
CMD_HOOK_FAIL='node -e "process.exit(4)"'
set_test_config "$HREPO" "$CMD_HOOK_FAIL" 60
check "runTestsOnHook 없음 → 테스트 안 함 (test = null)" "null" \
  "$(printf 'base\nfix 4\n' > "$HREPO/app.txt"; run_hook "$HOOK_JSON" >/dev/null; hook_latest 'JSON.stringify(o.records[0].test)')"
node -e 'const f = process.argv[1], c = JSON.parse(require("fs").readFileSync(f, "utf8")); c.runTestsOnHook = true; require("fs").writeFileSync(f, JSON.stringify(c))' "$NHREPO/.codetracer.json"
printf 'base\nfix 5\n' > "$HREPO/app.txt"
EXP="$(expected_exit "$HREPO" "$CMD_HOOK_FAIL")"
check "runTestsOnHook=true → 테스트 실행, exitCode = 셸 실행 결과($EXP)" "0 $EXP false" \
  "$(run_hook "$HOOK_JSON") $(hook_latest 'o.records[0].test && (o.records[0].test.exitCode + " " + o.records[0].test.passed)')"
echo

# ----------------------------------------------------------------------------- 9. install-hook
echo "[9] install-hook / uninstall-hook"
IREPO="$WORK/install-repo"
mkdir -p "$IREPO/.claude"
git -C "$IREPO" init -q
NIREPO="$(native_path "$IREPO")"
ORIGINAL_SETTINGS='{"permissions":{"allow":["Bash(ls)"]},"model":"keep-me","hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo other-stop-hook"}]}],"PostToolUse":[{"matcher":"Edit","hooks":[{"type":"command","command":"echo post"}]}]}}'
printf '%s' "$ORIGINAL_SETTINGS" > "$IREPO/.claude/settings.local.json"
SETTINGS="$NIREPO/.claude/settings.local.json"
settings_eval() { node -e 'const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const ours = (s.hooks?.Stop ?? []).flatMap(g => g.hooks ?? []).filter(h => /cli\.js"?\s+hook\s*$/.test(h.command ?? "")); process.stdout.write(String(new Function("s", "ours", "return (" + process.argv[2] + ")")(s, ours)))' "$SETTINGS" "$1"; }

node "$CLI" install-hook --path "$NIREPO" >/dev/null; INSTALL_EXIT=$?
check "install-hook → exit 0, CodeTracer Stop hook 1개" "0 1" "$INSTALL_EXIT $(settings_eval 'ours.length')"
check "기존 설정 보존 (permissions, model, 다른 Stop hook, PostToolUse)" "true" \
  "$(settings_eval 's.permissions.allow[0] === "Bash(ls)" && s.model === "keep-me" && s.hooks.PostToolUse[0].hooks[0].command === "echo post" && s.hooks.Stop.some(g => g.hooks.some(h => h.command === "echo other-stop-hook"))')"
HOOK_SCRIPT="$(settings_eval 'ours[0].command.match(/"([^"]+cli\.js)"/)[1]')"
check "hook 명령의 cli.js 경로 = 절대 경로이고 실제로 존재" "true" \
  "$(node -e 'const p = require("path"), f = process.argv[1]; process.stdout.write(String(p.isAbsolute(f) && require("fs").existsSync(f)))' "$HOOK_SCRIPT")"
node "$CLI" install-hook --path "$NIREPO" >/dev/null
check "두 번 설치해도 CodeTracer hook 은 1개" "1" "$(settings_eval 'ours.length')"
check "settings.local.json 이 git status 에 안 나옴 (.git/info/exclude)" "" \
  "$(git -C "$IREPO" status --porcelain --untracked-files=all | grep 'settings.local.json')"

# 설치된 명령을 Claude Code 처럼 bash 로 실행 → 기록 생성
HOOK_CMD="$(settings_eval 'ours[0].command')"
printf 'x\n' > "$IREPO/new.txt"
(cd "$IREPO" && printf '%s' "$(jobj cwd "$NIREPO" transcript_path "$(native_path "$TRANSCRIPT")")" | bash -c "$HOOK_CMD"); BASH_HOOK_EXIT=$?
check "설치된 hook 명령을 bash 로 실행 → exit 0, agent-hook 기록 생성" "0 agent-hook" \
  "$BASH_HOOK_EXIT $(curl -sS -G "$API/api/records" --data-urlencode "path=$NIREPO" | json '(o.records[0] || {}).source')"

node "$CLI" uninstall-hook --path "$NIREPO" >/dev/null
check "uninstall-hook → 설치 전 설정과 동일" "$(node -e 'process.stdout.write(JSON.stringify(JSON.parse(process.argv[1])))' "$ORIGINAL_SETTINGS")" \
  "$(settings_eval 'JSON.stringify(s)')"

printf '{ broken json' > "$IREPO/.claude/settings.local.json"
node "$CLI" install-hook --path "$NIREPO" >/dev/null 2>&1; BROKEN_EXIT=$?
check "설정 파일이 깨져 있으면 install-hook 실패(exit 1)하고 파일을 건드리지 않음" "1 { broken json" \
  "$BROKEN_EXIT $(cat "$IREPO/.claude/settings.local.json")"
echo

# ----------------------------------------------------------------------------- 10. 프로덕션 정적 서빙
echo "[10] 프로덕션 실행 — backend 가 frontend/dist 서빙"
INDEX_FILE="$ROOT_DIR/frontend/dist/index.html"
if [ -f "$INDEX_FILE" ]; then
  check "GET / = frontend/dist/index.html" "$(cat "$INDEX_FILE")" "$(curl -sS "$API/")"
  check "GET /records (클라이언트 경로) = index.html" "$(cat "$INDEX_FILE")" "$(curl -sS "$API/records")"
  ASSET="$(grep -o 'assets/[^"]*\.js' "$INDEX_FILE" | head -1)"
  check "번들 JS 정적 파일 → HTTP 200" "200" "$(get_status "/$ASSET")"
else
  fail "frontend/dist/index.html 없음 — 'npm --prefix frontend install' 후 다시 실행하세요"
fi
check "없는 API → HTTP 404 (JSON)" "404 true" \
  "$(curl -s -o "$WORK/nf.json" -w '%{http_code}' "$API/api/no-such-endpoint") $(json 'typeof o.error === "string"' < "$WORK/nf.json")"
echo

# ----------------------------------------------------------------------------- 결과
TOTAL=$((PASS + FAIL))
echo "=============================================="
echo " 결과: $PASS / $TOTAL PASS, $FAIL FAIL"
echo "=============================================="
[ $FAIL -eq 0 ]

# CodeTracer — Milestone 1 (MVP)

로컬 Git 저장소 하나를 지정하면 **저장소 정보 → 변경 파일 목록 → 파일별 diff** 를 보여 주는 웹 도구입니다.

| 구성 | 기술 |
| --- | --- |
| backend | Node.js + Express + TypeScript (`git` CLI 호출) |
| frontend | React + TypeScript + Vite |
| 검증 | `scripts/verify.sh` (bash + git + curl + node) |

**MVP 범위**: 로컬 저장소 1개만 다룹니다. 수정 이유 기록과 테스트 실행은 이번 범위에 포함하지 않았습니다.

---

## 요구 사항

- Node.js 18 이상 (Node 22에서 개발/검증)
- Git 2.22 이상 (`git branch --show-current` 사용)
- `verify.sh` 실행 시: bash, curl (Windows는 Git Bash에서 실행)

## 설치

```bash
npm run install:all
# 또는
cd backend && npm install
cd ../frontend && npm install
```

## 실행 (개발 모드)

터미널 두 개를 엽니다.

```bash
# 터미널 1 — 백엔드 (http://127.0.0.1:4000)
npm run dev:backend

# 터미널 2 — 프론트엔드 (http://localhost:5173)
npm run dev:frontend
```

브라우저에서 http://localhost:5173 을 열고 저장소 경로(예: `C:\projects\my-repo`, `/home/me/repo`)를 입력한 뒤 **열기** 를 누릅니다.
Vite 개발 서버는 `/api` 요청을 백엔드로 프록시합니다. 백엔드 주소가 다르면 `BACKEND_URL=http://127.0.0.1:5000 npm run dev:frontend` 처럼 지정합니다.

- 백엔드 포트 변경: `PORT=5000 npm run dev:backend`
- 백엔드는 기본적으로 `127.0.0.1` 에만 바인딩됩니다. 로컬 파일 시스템을 읽는 API라서 외부에 노출하지 않습니다.

## 프로덕션 빌드

```bash
npm run build                # backend/dist, frontend/dist 생성
cd backend && npm start      # node dist/server.js
```

## 검증

```bash
npm run verify               # = bash scripts/verify.sh
```

스크립트가 하는 일:

1. 백엔드가 `http://127.0.0.1:4567` 에 떠 있지 않으면 빌드해서 임시로 띄웁니다. 끝나면 서버를 종료합니다. 이미 떠 있는 서버를 쓰려면 `API_URL=http://127.0.0.1:4000 bash scripts/verify.sh` 로 실행합니다.
2. 임시 디렉터리에 Git 저장소를 만들고 커밋 2개를 쌓은 뒤 아래 변경을 만듭니다.
   - `modify.txt` 작업 트리에서 수정 (` M`)
   - `staged.txt` 수정 후 스테이징 (`M `)
   - `delete.txt` 삭제 (` D`)
   - `added.txt` 새로 만들고 `git add` (`A `)
   - `untracked.txt`, `nested/dir/deep.txt` untracked (`??`)
3. git 명령 결과를 기준값으로 두고 API 응답과 비교해 기준마다 PASS/FAIL 을 출력합니다.

| # | 기준 | 비교 대상 |
| --- | --- | --- |
| 1 | 저장소 여부, 브랜치, 커밋 해시/메시지/작성자/날짜, 저장소가 아닌 경로 | `git branch --show-current`, `git rev-parse HEAD`, `git log -1` |
| 2 | 변경 파일 목록(XY 코드 + 경로), A/M/D/untracked 분류 | `git status --porcelain --untracked-files=all` |
| 3 | tracked 파일의 추가/삭제 줄 수, diff 본문 | `git diff --numstat HEAD`, `git diff HEAD -- <file>` |
| 4 | untracked 파일의 추가 줄 수, diff 내용 | `wc -l`, 파일 내용 |
| 5 | 입력 검증 (저장소 밖 경로, 저장소가 아닌 경로) | HTTP 400 |

모든 기준이 PASS 면 종료 코드 0, 하나라도 FAIL 이면 1 로 끝납니다.

---

## API

모든 응답은 JSON입니다. 오류는 `{ "error": "메시지" }` 형태로 오고 HTTP 400(잘못된 입력), 404(경로 없음), 500(git 실행 실패) 중 하나입니다.

### `GET /api/repo?path=<dir>`

```json
{
  "isRepo": true,
  "path": "C:\\projects\\my-repo",
  "root": "C:\\projects\\my-repo",
  "branch": "main",
  "detached": false,
  "latestCommit": {
    "hash": "3f2a…", "shortHash": "3f2a1b0",
    "message": "fix: …", "author": "Kim", "email": "kim@example.com",
    "date": "2026-11-27T10:00:00+09:00"
  }
}
```

- Git 저장소가 아니면 `{ "isRepo": false, "path": … }` 를 돌려줍니다.
- detached HEAD 이면 `branch: null`, `detached: true` 입니다.
- 커밋이 하나도 없으면 `latestCommit: null` 입니다.

### `GET /api/changes?path=<dir>`

`git status --porcelain=v1 -z --untracked-files=all` 출력을 파싱합니다.

```json
{
  "root": "…",
  "changes": [
    { "path": "src/a.ts", "xy": " M", "status": "M", "staged": false, "unstaged": true, "untracked": false },
    { "path": "new.ts",   "xy": "??", "status": "?", "staged": false, "unstaged": false, "untracked": true }
  ]
}
```

`status` 값: `A` 추가(intent-to-add ` A` 포함) · `M` 수정 · `D` 삭제 · `R` 이름 변경(`origPath` 포함) · `C` 충돌(`UU`/`AA`/`DD`/`AU`/`UA`/`DU`/`UD`) · `?` untracked. `xy` 는 git이 출력한 2글자 상태 코드 그대로입니다.

### `GET /api/diff?path=<dir>&file=<repo-relative-path>[&xy=<상태 코드>]`

- `xy` (선택): 같은 경로가 `D ` 와 `??` 처럼 두 항목으로 나올 때 어느 항목의 diff 인지 지정합니다. 생략하면 경로가 같은 첫 항목을 씁니다.
- git 은 `--literal-pathspecs` 로 실행하므로 `a[1].txt` 같은 파일명이 glob 패턴으로 해석되지 않습니다.

```json
{ "file": "src/a.ts", "status": "M", "untracked": false, "binary": false,
  "additions": 3, "deletions": 1, "diff": "diff --git a/src/a.ts b/src/a.ts\n…" }
```

- tracked 파일: `git diff HEAD -- <file>` (staged와 unstaged 변경을 모두 포함)
- **untracked 파일**: `git diff HEAD` 에는 나오지 않기 때문에 `git diff --no-index /dev/null <file>` 로 "파일 전체 추가" diff를 만듭니다.
- 줄 수는 `--numstat` 결과에서 가져옵니다. 바이너리 파일은 `binary: true` 이고 줄 수는 0입니다.
- 커밋이 없는 저장소에서는 HEAD 대신 빈 트리를 기준으로 비교합니다.
- `../` 처럼 저장소 밖을 가리키는 `file` 은 400으로 거부합니다.

## 디렉터리 구조

```
backend/
  src/git.ts          git 명령 실행과 출력 파싱 (repo / changes / diff)
  src/server.ts       Express 라우트
frontend/
  src/App.tsx         경로 입력, 저장소 정보, 변경 목록, diff 패널
  src/components/DiffView.tsx   unified diff 렌더링 (추가 초록 / 삭제 빨강, 줄 번호)
  src/api.ts          API 클라이언트와 타입
scripts/verify.sh     API 검증 스크립트
```

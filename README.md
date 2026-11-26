<div align="center">

# CodeTracer

**로컬 Git 저장소의 변경 사항을 한눈에 보여 주는 웹 대시보드**

저장소 정보 → 변경 파일 목록 → 파일별 diff

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![Milestone](https://img.shields.io/badge/milestone-1%20(MVP)-lightgrey)

</div>

![변경 목록과 diff](docs/screenshots/02-diff-modified.png)

## 주요 기능

- **저장소 정보**: 현재 브랜치, 최신 커밋(해시 · 메시지 · 작성자 · 날짜). detached HEAD와 커밋이 없는 저장소도 처리합니다.
- **변경 파일 목록**: `git status` 기준으로 추가(A) · 수정(M) · 삭제(D) · 이름 변경(R) · 충돌(C) · 미추적(?) 파일을 유형과 함께 표시합니다.
- **파일별 diff**: 추가 줄은 초록, 삭제 줄은 빨강으로 구분하고 줄 번호를 붙입니다. untracked 파일은 파일 전체를 추가 줄로 보여 줍니다.
- **라이트 / 다크 모드**: 시스템 설정을 따라갑니다.

> MVP 범위: 로컬 저장소 1개만 다룹니다. 수정 이유 기록과 테스트 실행은 다음 마일스톤에서 다룹니다.

## 실행 화면

| untracked 파일 — 전체가 추가 줄로 표시 | 다크 모드 |
| :---: | :---: |
| ![untracked 파일 diff](docs/screenshots/03-diff-untracked.png) | ![다크 모드](docs/screenshots/04-dark.png) |

| Git 저장소가 아닌 경로 |
| :---: |
| ![저장소가 아닌 경로](docs/screenshots/05-not-a-repo.png) |

## 시작하기

**요구 사항**: Node.js 18 이상, Git 2.22 이상

```bash
# 1. 설치
npm run install:all

# 2. 실행 (터미널 두 개)
npm run dev:backend      # http://127.0.0.1:4000
npm run dev:frontend     # http://localhost:5173
```

브라우저에서 http://localhost:5173 을 열고 저장소 경로(예: `C:\projects\my-repo`, `/home/me/repo`)를 입력한 뒤 **열람** 을 누릅니다.

<details>
<summary>포트 · 주소 바꾸기</summary>

- 백엔드 포트: `PORT=5000 npm run dev:backend`
- 프론트엔드가 바라볼 백엔드: `BACKEND_URL=http://127.0.0.1:5000 npm run dev:frontend`
- 백엔드는 로컬 파일 시스템을 읽으므로 기본적으로 `127.0.0.1` 에만 바인딩됩니다.

</details>

## 검증

```bash
npm run verify           # = bash scripts/verify.sh  (Windows는 Git Bash에서 실행)
```

임시 Git 저장소에 여러 변경 상황을 만든 뒤, **git 명령 결과를 기준값으로 API 응답과 비교**해 항목마다 PASS/FAIL 을 출력합니다. 모두 PASS 면 종료 코드 0입니다.

| 확인 항목 | 기준값 |
| --- | --- |
| 저장소 여부, 브랜치, 최신 커밋 | `git branch --show-current`, `git rev-parse HEAD`, `git log -1` |
| 변경 파일 목록과 유형 | `git status --porcelain --untracked-files=all` |
| tracked 파일 줄 수와 diff | `git diff --numstat HEAD`, `git diff HEAD -- <file>` |
| untracked 파일 줄 수와 diff | 파일 줄 수(끝 개행 없는 파일 포함), 파일 내용 |
| 입력 검증 | 저장소 밖 경로 · 저장소가 아닌 경로 → HTTP 400 |

테스트 저장소에는 일반적인 수정 · 스테이징 · 삭제 · 추가 · untracked 외에 아래 경계 상황도 들어 있습니다.

- intent-to-add(` A`), 병합 충돌(`UU`)
- glob 문자가 든 파일명(`a[1].txt`), `..` 로 시작하는 파일명(`..foo.txt`)
- 같은 경로가 `D ` 와 `??` 로 두 번 나오는 경우
- 끝 개행이 없는 untracked 파일

백엔드가 `http://127.0.0.1:4567` 에 없으면 빌드해서 임시로 띄우고, 끝나면 종료합니다. 이미 떠 있는 서버를 쓰려면 `API_URL=http://127.0.0.1:4000 bash scripts/verify.sh` 로 실행합니다.

## API

모든 응답은 JSON입니다. 오류는 `{ "error": "메시지" }` 와 HTTP 400(잘못된 입력) · 404(경로 없음) · 500(git 실행 실패) 중 하나로 옵니다.

| 엔드포인트 | 설명 |
| --- | --- |
| `GET /api/repo?path=<dir>` | 저장소 여부, 브랜치, 최신 커밋 |
| `GET /api/changes?path=<dir>` | 변경 파일 목록 |
| `GET /api/diff?path=<dir>&file=<path>[&xy=<code>]` | 파일 하나의 diff와 추가/삭제 줄 수 |

<details>
<summary><code>GET /api/repo</code></summary>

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

- Git 저장소가 아니면 `{ "isRepo": false, "path": … }`
- detached HEAD 이면 `branch: null`, `detached: true`
- 커밋이 하나도 없으면 `latestCommit: null`

</details>

<details>
<summary><code>GET /api/changes</code></summary>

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

| `status` | 의미 |
| :---: | --- |
| `A` | 추가 (intent-to-add ` A` 포함) |
| `M` | 수정 |
| `D` | 삭제 |
| `R` | 이름 변경 (`origPath` 포함) |
| `C` | 충돌 (`UU` `AA` `DD` `AU` `UA` `DU` `UD`) |
| `?` | untracked |

`xy` 는 git이 출력한 2글자 상태 코드 그대로입니다.

</details>

<details>
<summary><code>GET /api/diff</code></summary>

```json
{ "file": "src/a.ts", "status": "M", "untracked": false, "binary": false,
  "additions": 3, "deletions": 1, "diff": "diff --git a/src/a.ts b/src/a.ts\n…" }
```

- tracked 파일: `git diff HEAD -- <file>` (staged와 unstaged 변경을 모두 포함)
- untracked 파일: `git diff --no-index /dev/null <file>` 로 "파일 전체 추가" diff를 만듭니다.
- `xy` (선택): 같은 경로가 `D ` 와 `??` 처럼 두 항목으로 나올 때 어느 쪽 diff 인지 지정합니다. 생략하면 경로가 같은 첫 항목을 씁니다.
- 줄 수는 `--numstat` 결과입니다. 바이너리 파일은 `binary: true`, 줄 수 0.
- git 은 `--literal-pathspecs` 로 실행하므로 `a[1].txt` 같은 파일명이 glob 패턴으로 해석되지 않습니다.
- 커밋이 없는 저장소에서는 빈 트리를 기준으로 비교합니다.
- `..`, `../x` 처럼 저장소 밖을 가리키는 `file` 은 400으로 거부합니다.

</details>

## 프로젝트 구조

```
backend/
  src/git.ts                    git 명령 실행과 출력 파싱 (repo / changes / diff)
  src/server.ts                 Express 라우트
frontend/
  src/App.tsx                   경로 입력, 저장소 정보, 변경 목록, diff 패널
  src/components/DiffView.tsx   unified diff 렌더링 (추가 초록 / 삭제 빨강, 줄 번호)
  src/api.ts                    API 클라이언트와 타입
scripts/verify.sh               API 검증 스크립트
docs/screenshots/               README 실행 화면
```

<details>
<summary>프로덕션 빌드</summary>

```bash
npm run build                # backend/dist, frontend/dist 생성
cd backend && npm start      # node dist/server.js
```

</details>

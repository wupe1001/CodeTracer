<div align="center">

# CodeTracer

**AI Agent 가 고친 코드를 "무엇을 · 왜 · 검증했는가" 와 함께 남기는 로컬 작업 기록 도구**

변경 수집 → diff → 작업 기록(이유) → 테스트 결과 → 대시보드 → Claude Code 자동 기록

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=nodedotjs&logoColor=white)
![Git](https://img.shields.io/badge/Git-2.22%2B-F05032?logo=git&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![verify](https://img.shields.io/badge/verify.sh-102%20checks-2f5233)

</div>

![작업 기록 상세 — Agent 자동 기록](docs/screenshots/04-agent-record.png)

## 목차

1. [Why — 왜 만들었나](#why--왜-만들었나)
2. [What — 핵심 기능](#what--핵심-기능)
3. [How — 구조와 동작 원리](#how--구조와-동작-원리)
4. [설치](#설치)
5. [실행](#실행)
6. [검증](#검증)
7. [Agent / Harness 설정](#agent--harness-설정)
8. [API](#api)
9. [프로젝트 구조](#프로젝트-구조)

---

## Why — 왜 만들었나

과거 개발을 했을 때 DB Lock Wait Timeout 같은 오류가 생겨 Codex에게 수정을 맡기면, Codex는 코드를 고치고 간단한 변경 이유와 함께 결과를 돌려주었습니다.

하지만 그렇게 수정된 코드에서 또 다른 오류가 생기거나, 문제가 아예 해결되지 않는 경우도 있었습니다.
무엇보다 다음을 확인하기가 어려웠습니다.

- 이 코드가 **어떤 문제를 해결하려고** 바뀌었는지
- 기존 요구사항이 **제대로 반영되었는지**
- 바뀐 코드가 **실제로 검증(테스트)되었는지**

AI가 작성한 코드를 그대로 받아들이지 않고, **변경 이유와 검증 근거를 확인한 뒤 수용**할 수 있게 해주는 도구가 있으면 좋겠다고 생각했습니다.
그래서 AI Agent가 수행한 코드 변경의 **목적(이유) · 실제 변경 내용(diff) · 검증 결과(테스트)를** 하나의 작업 기록으로 묶어 추적하는 CodeTracer를 만들었습니다.

## What — 핵심 기능

| 기능 | 설명 |
| --- | --- |
| **변경 수집** | 로컬 Git 저장소의 브랜치·최신 커밋과 변경 파일 목록을 `git status` 와 **정확히 같게** 보여 줍니다. 추가(A)·수정(M)·삭제(D)·이름 변경(R)·충돌(C)·미추적(?) |
| **diff** | 파일별 diff 를 추가(초록)/삭제(빨강)와 줄 번호로 표시. untracked 파일은 파일 전체를 추가 줄로 보여 줍니다. |
| **작업 기록(이유)** | 제목과 수정 이유를 적으면, 그 순간의 변경 목록·줄 수·전체 patch 를 **스냅샷**으로 저장합니다. 나중에 코드가 바뀌어도 기록 당시 diff 그대로 남습니다. |
| **테스트 실행** | 저장소의 `.codetracer.json` 에 적은 테스트 명령을 실행해 통과 여부·exit code·걸린 시간·출력(마지막 200줄)을 기록에 붙입니다. 시간 제한을 넘기면 하위 프로세스까지 종료합니다. |
| **기록 대시보드** | 기록을 최신순으로 보고, 출처(직접 작성 / Agent 자동)·테스트 결과(통과 / 실패 / 미실행) 배지로 구분합니다. |
| **Claude Code 자동 기록** | Claude Code 의 Stop hook 이 응답마다 기록을 만듭니다. 마지막 사용자 요청이 제목·이유가 되고 Agent 의 마지막 응답이 요약으로 붙습니다. 같은 변경은 한 번만 기록합니다. |

### 실행 화면

**① 현재 변경 + 작업 기록 남기기** — 변경 파일 목록과 diff, 그 위에 이유를 적는 폼

![현재 변경과 기록 작성 폼](docs/screenshots/01-changes-form.png)

**② 작업 기록 목록** — 출처(직접 작성 / Agent 자동)와 테스트 결과 배지, 파일 수와 줄 수 합계

![작업 기록 목록](docs/screenshots/02-records-list.png)

**③ 기록 상세** — 수정 이유, 테스트 결과(실패 출력), 기록 당시의 파일별 diff

![기록 상세 — diff 와 테스트 결과](docs/screenshots/03-record-detail.png)

**④ Agent 자동 기록** — Claude Code Stop hook 이 남긴 기록 (사용자 요청 + Agent 응답 요약 + 테스트)

![Agent 자동 기록](docs/screenshots/04-agent-record.png)

<details>
<summary>다크 모드 (시스템 설정을 따름)</summary>

![다크 모드](docs/screenshots/05-dark.png)

</details>

## How — 구조와 동작 원리

```mermaid
flowchart LR
  subgraph repo["대상 Git 저장소"]
    WT["작업 트리"]
    REC[".git/codetracer/<br/>records/*.json<br/>hook.log"]
    CFG[".codetracer.json<br/>(테스트 명령)"]
  end
  GIT["git CLI<br/>status · diff"]
  API["Express API<br/>(backend)"]
  UI["React 대시보드<br/>(frontend)"]
  CC["Claude Code<br/>Stop hook"]
  CLI["cli.js hook"]

  WT --> GIT --> API --> UI
  UI -- "기록 저장 / 테스트 실행" --> API
  API -- "스냅샷 저장" --> REC
  API -- "테스트 실행" --> CFG
  CC -- "응답 종료 시 hook JSON" --> CLI
  CLI -- "변경 있으면 자동 기록" --> REC
```

- **git CLI → Express API → React**: 백엔드는 git 을 셸 없이 `execFile` 로 실행하고(`--literal-pathspecs`, `core.quotepath=false`), 출력을 파싱해 JSON 으로 줍니다. 프론트엔드는 그 결과를 그대로 그립니다. 기준은 언제나 **git 명령 결과와의 일치**입니다.
- **기록 저장 위치**: 대상 저장소의 `.git/codetracer/records/<id>.json`. `.git` 안이라 `git status` 에 나오지 않고 커밋되지도 않습니다. 별도 DB 가 없습니다.
- **스냅샷**: 기록할 때 `/api/changes`·`/api/diff` 와 같은 로직으로 변경 목록과 patch 를 떠서 저장합니다. 테스트보다 먼저 떠 두므로, 테스트가 파일을 바꿔도 기록 대상은 요청 시점의 변경입니다. patch 가 1MB 를 넘으면 잘라내고 표시합니다.
- **Hook 흐름**:
  1. Claude Code 가 응답을 마치면 Stop hook 이 `node backend/dist/cli.js hook` 을 실행하고 stdin 으로 `{ cwd, transcript_path, ... }` 를 넘깁니다.
  2. `cwd` 저장소의 변경을 스냅샷으로 뜹니다. **변경이 없거나 직전 기록과 changes·patch 가 같으면 기록하지 않습니다.**
  3. transcript(JSONL)에서 마지막 사용자 요청과 Agent 의 마지막 응답을 꺼냅니다 (tool 결과·시스템 메시지는 제외).
     제목 = 요청 앞 60자, 이유 = 요청 전문 + Agent 응답 앞부분(요약).
  4. `.codetracer.json` 의 `runTestsOnHook` 이 `true` 면 테스트를 실행합니다.
  5. 출처 `agent-hook` 으로 저장합니다. **어떤 경우에도 exit 0** 이라 Claude Code 작업을 막지 않으며, 결과와 오류는 `.git/codetracer/hook.log` 에 남습니다.
- **보안**: 서버는 `127.0.0.1` 에만 바인딩합니다. 파일을 쓰거나 명령을 실행하는 `POST` 는 JSON 본문 + localhost Origin 만 허용해, 다른 웹사이트가 브라우저를 통해 테스트 명령을 실행시키지 못하게 합니다.

## 설치

### 요구 환경

| 항목 | 버전 / 비고 |
| --- | --- |
| Node.js | **18 이상** (22 에서 개발·검증) |
| Git | **2.22 이상** (`git branch --show-current` 사용) |
| Windows | **Git Bash** 필요 (Git for Windows 에 포함). `verify.sh` 실행과 Claude Code hook 이 Git Bash 로 동작합니다. |
| Claude Code | 자동 기록을 쓸 때만 필요 |

> Windows 에서 `bash` 가 WSL(`C:\Windows\System32\bash.exe`)로 잡히면 `node` 를 찾지 못합니다. `verify.sh` 는 **Git Bash 창**에서 실행하세요.

### 설치 명령

```bash
git clone https://github.com/wupe1001/CodeTracer.git
cd CodeTracer
npm run install:all          # backend, frontend 의존성 설치
npm run build                # backend/dist, frontend/dist 생성
```

## 실행

### 프로덕션 모드 (권장 — 서버 하나로 대시보드 + API)

**Git Bash**

```bash
npm run build && npm start               # http://127.0.0.1:4000
PORT=4001 npm start                      # 4000 포트를 이미 쓰고 있다면
```

**PowerShell** (Windows PowerShell 5.1 은 `&&` 를 지원하지 않으므로 `;` 로 잇습니다)

```powershell
npm run build; if ($?) { npm start }     # http://127.0.0.1:4000
$env:PORT = "4001"; npm start            # 4000 포트를 이미 쓰고 있다면
```

브라우저에서 http://127.0.0.1:4000 을 열고, 저장소 경로(예: `C:\projects\my-repo`, `/home/me/repo`)를 입력한 뒤 **열람** 을 누릅니다.

### 개발 모드 (코드 수정 시 자동 반영)

터미널 두 개에서 실행합니다. Vite 가 `/api` 요청을 백엔드로 프록시합니다.

```bash
npm run dev:backend          # http://127.0.0.1:4000 (tsx watch)
npm run dev:frontend         # http://localhost:5173  ← 이 주소로 접속
```

<details>
<summary>포트 · 주소 바꾸기</summary>

| 목적 | Git Bash | PowerShell |
| --- | --- | --- |
| 백엔드 포트 | `PORT=5000 npm run dev:backend` | `$env:PORT="5000"; npm run dev:backend` |
| 프론트엔드가 바라볼 백엔드 | `BACKEND_URL=http://127.0.0.1:5000 npm run dev:frontend` | `$env:BACKEND_URL="http://127.0.0.1:5000"; npm run dev:frontend` |

</details>

### 테스트 명령 설정 — `.codetracer.json`

기록할 **대상 저장소의 루트**에 둡니다. 없으면 테스트 기능만 꺼지고 나머지는 그대로 동작합니다.

```json
{
  "testCommand": "npm test",
  "timeoutSec": 300,
  "runTestsOnHook": true
}
```

| 키 | 기본값 | 설명 |
| --- | --- | --- |
| `testCommand` | (없음) | 저장소 루트에서 셸로 실행할 명령. Windows 는 `cmd.exe`, 그 외는 `/bin/sh` |
| `timeoutSec` | `300` | 이 시간을 넘기면 하위 프로세스까지 종료하고 "시간 초과" 로 기록 |
| `runTestsOnHook` | `false` | Claude Code 자동 기록 때도 테스트를 실행할지 |

`.codetracer.json` 자체도 다른 파일처럼 변경 목록과 기록에 포함됩니다 (테스트 명령이 바뀌면 결과의 의미도 바뀌기 때문). 빼고 싶다면 대상 저장소의 `.gitignore` 에 넣으세요.

### Claude Code 자동 기록 — `install-hook`

```bash
npm run build                                               # hook 은 backend/dist/cli.js 를 실행
node backend/dist/cli.js install-hook --path <대상 저장소>
node backend/dist/cli.js uninstall-hook --path <대상 저장소>   # 제거
```

- 대상 저장소의 `.claude/settings.local.json` 에 Stop hook 을 **추가**합니다. 기존 권한·hook 설정은 보존하고, 여러 번 설치해도 하나만 남습니다. 설정 파일이 깨진 JSON 이면 건드리지 않고 실패합니다.
- hook 명령은 `cli.js` 의 **절대 경로**를 씁니다 (`node "C:/…/backend/dist/cli.js" hook`). CodeTracer 폴더를 옮기면 다시 설치하세요.
- `settings.local.json` 이 대상 저장소의 변경 목록에 섞이지 않도록 `.git/info/exclude` 에 추가합니다.
- 설치 후 **새 Claude Code 세션**부터 적용됩니다 (실행 중인 세션은 `/hooks` 메뉴에서 확인).
- 문제가 있으면 대상 저장소의 `.git/codetracer/hook.log` 를 보세요. `record` / `skip no-changes` / `skip duplicate` / `warn` / `error` 가 한 줄씩 남습니다.

수동 기록은 CLI 로도 할 수 있습니다.

```bash
node backend/dist/cli.js record --path <repo> --title "제목" --reason "이유" [--run-tests] [--source manual|agent-hook]
```

## 검증

```bash
npm run verify               # = bash scripts/verify.sh   (Windows 는 Git Bash 에서)
```

`verify.sh` 는 임시 폴더에 Git 저장소를 여러 개 만들어 다양한 변경 상황을 구성한 뒤, **git 명령 결과(또는 셸에서 직접 실행한 결과)를 기대값으로 두고** API·CLI 결과와 비교합니다. 항목마다 PASS/FAIL을 출력하고, 모두 PASS 면 종료 코드 0 입니다 (현재 102개 검사).

| # | 검사 영역 | 기대값의 출처 |
| --- | --- | --- |
| 1 | 저장소 정보: 브랜치, 커밋 해시·메시지·작성자·날짜, 저장소가 아닌 경로 | `git branch --show-current`, `git rev-parse HEAD`, `git log -1` |
| 2 | 변경 목록과 유형: ` M` `M ` ` D` `A ` `??` ` A`(intent-to-add) `UU`(충돌), 같은 경로 `D `+`??` | `git status --porcelain --untracked-files=all` |
| 3 | tracked 파일 줄 수와 diff: glob 문자 파일명 `a[1].txt`, `..foo.txt` | `git diff --numstat HEAD`, `git diff HEAD -- <file>` |
| 4 | untracked 파일: 전체가 추가 줄, 끝 개행 없는 파일 | 파일 줄 수와 내용 |
| 5 | 입력 검증: 저장소 밖 경로, 저장소가 아닌 경로 | HTTP 400 |
| 6 | 작업 기록: 스냅샷 = git 결과, 기록 후 `git status` 불변, 최신순, 잘못된 id 400, CLI 기록, Origin 검사 | git 명령, 파일 위치 |
| 7 | 테스트 실행: 통과/실패 exit code, 시간 초과, 출력 200줄, 설정 파일 오류, patch 1MB 제한 | 같은 명령을 셸에서 직접 실행한 결과 |
| 8 | Stop hook: 가짜 transcript 로 자동 기록, 변경 없음·중복 시 미기록, 잘못된 입력에도 exit 0, `runTestsOnHook` | git 결과, 요청 원문 |
| 9 | install-hook: 기존 설정 보존, 중복 설치 방지, 절대 경로, bash 로 실제 실행, uninstall 시 원상 복구 | 설치 전 설정 파일 |
| 10 | 프로덕션: `/` 와 클라이언트 경로가 `index.html`, 정적 파일 200, 없는 API 404 | `frontend/dist/index.html` |

- 백엔드가 `http://127.0.0.1:4567` 에 없으면 빌드해서 임시로 띄우고 끝나면 종료합니다. 이미 떠 있는 서버를 쓰려면 `API_URL=http://127.0.0.1:4000 bash scripts/verify.sh`.
- 임시 폴더가 다른 저장소 안에 있어도 영향받지 않도록 `GIT_CEILING_DIRECTORIES` 를 설정합니다.
- 프론트엔드는 자동 테스트가 없으므로 `npx tsc --noEmit -p frontend/tsconfig.json` 과 `npm --prefix frontend run build` 로 확인합니다.

## Agent / Harness 설정

이 저장소는 AI Agent(Claude Code)로 개발했고, Agent 가 지켜야 할 규칙과 자동 검사를 저장소 안에 함께 둡니다.

| 파일 | 역할 |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | Agent 작업 지침 본문. 프로젝트 목적, 구조, 개발 환경, 코딩 규칙(TypeScript strict, git 은 `execFile` 래퍼로만), 커밋 규칙(**커밋 전 verify 전부 PASS**, `feat`/`fix`/`docs`, API Key·`.env`·개인정보 커밋 금지) |
| [`CLAUDE.md`](CLAUDE.md) | Claude Code 가 자동으로 읽는 파일. 내용은 `@AGENTS.md` 한 줄로, 지침 본문을 가져옵니다 (다른 Agent 도 같은 `AGENTS.md` 를 쓰도록) |
| [`.claude/settings.json`](.claude/settings.json) — `permissions` | **허용**: `npm`, `git status/diff/log/add/commit`, `bash scripts/verify.sh` 는 묻지 않고 실행. **거부**: `git push`, `rm -rf`, `.env` 읽기 |
| [`.claude/settings.json`](.claude/settings.json) — `PostToolUse` hook | Agent 가 파일을 수정(Edit/Write)할 때마다 [`.claude/hooks/typecheck.mjs`](.claude/hooks/typecheck.mjs) 가 해당 패키지(backend/frontend)만 `tsc --noEmit` 으로 검사. 타입 오류가 있으면 exit 2 로 Agent 에게 돌려줘 바로 고치게 함 |
| [`.claude/skills/verify/SKILL.md`](.claude/skills/verify/SKILL.md) | `/verify` 스킬. `verify.sh` 를 실행하고 FAIL 이 나오면 섹션별 관련 코드, 원인 분류(구현 버그 / 테스트 픽스처 / 환경), 재현 방법, 보고 형식을 안내. "기대값을 바꿔 FAIL 을 없애지 말 것" 같은 금지 사항 포함 |
| `.claude/settings.local.json` — **Stop hook** | `install-hook` 으로 설치되는 개인 설정 (`.gitignore` 로 커밋 제외). Agent 가 응답을 마칠 때마다 `cli.js hook` 이 작업 기록을 자동으로 남김. 이 저장소에도 설치해 CodeTracer 자신의 개발 과정을 기록했습니다 (dogfooding) |

> 권한 규칙은 명령의 앞부분만 비교하므로 완전한 차단은 아닙니다 (예: `cat .env`). 안전망으로 이해해 주세요.

## API

모든 응답은 JSON입니다. 오류는 `{ "error": "메시지" }` 와 HTTP 400(잘못된 입력) · 403(허용되지 않은 Origin) · 404(없음) · 415(JSON 아님) · 500(git 실행 실패)으로 옵니다.

| 엔드포인트 | 설명 |
| --- | --- |
| `GET /api/repo?path=<dir>` | 저장소 여부, 브랜치, 최신 커밋 |
| `GET /api/changes?path=<dir>` | 변경 파일 목록 (`xy` = git 2글자 상태 코드, `status` = A/M/D/R/C/?) |
| `GET /api/diff?path=<dir>&file=<path>[&xy=<code>]` | 파일 하나의 diff와 추가/삭제 줄 수 |
| `POST /api/records` | 현재 변경을 작업 기록으로 저장 `{ path, title, reason, runTests?, source? }` → 201 |
| `GET /api/records?path=<dir>` | 작업 기록 목록 (최신순, `patch` 제외) |
| `GET /api/records/:id?path=<dir>` | 작업 기록 하나 (`patch` 포함). 잘못된 id 400, 없으면 404 |
| `GET /api/tests/config?path=<dir>` | 테스트 명령 설정 여부 `{ configured, testCommand, timeoutSec, error }` |
| `POST /api/tests/run` | 기록 없이 테스트만 실행 `{ path }` → `{ test }` |

<details>
<summary>작업 기록 응답 예시</summary>

```json
{
  "id": "20261203T101530123Z-a1b2c3",
  "createdAt": "2026-12-03T10:15:30.123Z",
  "title": "로그인 오류 수정",
  "reason": "세션 만료 시 …",
  "source": "manual",
  "repo": { "branch": "main", "head": "3f2a…" },
  "changes": [{ "path": "src/a.ts", "xy": " M", "status": "M", "additions": 3, "deletions": 1 }],
  "patch": "diff --git a/src/a.ts b/src/a.ts\n…",
  "truncated": false,
  "test": { "command": "npm test", "exitCode": 0, "passed": true, "timedOut": false, "durationMs": 4210, "output": "…" }
}
```

- `source`: `"manual"`(직접 작성) | `"agent-hook"`(Claude Code 자동)
- `test`: 테스트를 실행하지 않았으면 `null`. 시간 초과면 `exitCode: null`, `timedOut: true`
- `truncated`: `patch` 가 1MB 를 넘어 잘렸는지 (줄 수는 항상 전체 기준)

</details>

## 프로젝트 구조

```
backend/                 Node.js + Express + TypeScript
  src/git.ts             git 실행·파싱 (저장소 정보 / 변경 목록 / diff / 스냅샷)
  src/records.ts         작업 기록 스냅샷·저장·목록·조회, 중복 판정
  src/testRunner.ts      .codetracer.json 읽기, 테스트 실행 (시간 제한, 출력 200줄)
  src/hook.ts            Claude Code Stop hook: transcript 해석, 중복 방지, hook.log
  src/hookInstall.ts     install-hook / uninstall-hook
  src/cli.ts             CLI: record | hook | install-hook | uninstall-hook
  src/server.ts          API 라우트 + frontend/dist 정적 서빙
frontend/                React + TypeScript + Vite
  src/App.tsx            경로 입력, 저장소 정보, 탭(현재 변경 / 작업 기록)
  src/components/        RecordForm, RecordsTab, TestResultView, DiffView
  src/patch.ts           기록 patch 를 파일별 조각으로 나누기
  src/api.ts             API 클라이언트와 타입 (backend 와 맞춤)
scripts/verify.sh        git 결과와 비교하는 검증 스크립트
docs/screenshots/        README 실행 화면 (데모 저장소: C:\Users\Public\ct-demo)
.claude/                 Agent 하네스 (settings.json, hooks/, skills/verify)
AGENTS.md, CLAUDE.md     Agent 작업 지침
inspection.md            마일스톤 1 검사 보고서 (당시 기준 C1~C4)
```

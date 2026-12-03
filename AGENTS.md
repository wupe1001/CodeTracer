# CodeTracer — 에이전트 작업 지침

## 프로젝트 목적

**AI(또는 사람)가 바꾼 코드 + 바꾼 이유 + 테스트 결과를 하나의 작업 기록(Record)으로** 남기고 보여 주는 도구.

1. 변경 조회: 로컬 Git 저장소의 **저장소 정보 → 변경 파일 목록 → 파일별 diff** (웹 대시보드)
2. 작업 기록: 기록 시점의 변경 목록·줄 수·전체 patch 를 스냅샷으로 떠서, 제목·이유·출처(manual / agent-hook)와 함께 저장
3. 테스트 실행: 대상 저장소의 `.codetracer.json` `{ "testCommand": "...", "timeoutSec": 300, "runTestsOnHook": false }` 명령을 실행해 결과를 기록에 붙임
4. AI Agent 연동: Claude Code **Stop hook** 이 응답마다 `cli.js hook` 을 불러 자동 기록 (source `agent-hook`)
   - 제목 = 마지막 사용자 요청 앞 60자, 이유 = 요청 전문 + Agent 마지막 응답 앞부분 (transcript JSONL 에서 추출)
   - 변경이 없거나 직전 기록과 changes·patch 가 같으면 기록하지 않음. 항상 exit 0, 결과·오류는 `<git-dir>/codetracer/hook.log`
   - 설치/제거: `node backend/dist/cli.js install-hook|uninstall-hook --path <repo>` → 대상 저장소 `.claude/settings.local.json`
   - **이 저장소에도 설치되어 있다 (dogfooding).** 이 저장소에서의 작업도 응답이 끝날 때마다 자동 기록된다.
5. 프로덕션: `npm run build && npm start` → backend 가 `frontend/dist` 를 같은 포트(4000)에서 서빙

`.codetracer.json` 도 다른 파일처럼 변경 목록·기록에 **포함한다** (제외하지 않음). 기준이 "git status 와 정확히 일치"이고,
테스트 명령이 바뀌면 테스트 결과의 의미도 바뀌므로 기록에 남는 편이 맞다. 빼고 싶으면 대상 저장소의 `.gitignore` 에 넣으면 git status 와 함께 빠진다.
반면 install-hook 이 만드는 `.claude/settings.local.json` 은 개인 설정이므로 `.git/info/exclude` 에 넣어 git status 에서 뺀다.

변경 조회와 기록의 스냅샷은 git 명령 결과와 **정확히 일치**해야 한다. 기준값은 다음 명령이다.

- 저장소 정보: `git branch --show-current`, `git log -1 --format=%H`
- 변경 목록: `git status --porcelain --untracked-files=all`
- 줄 수와 diff: `git diff --numstat HEAD`, `git diff HEAD -- <file>`. untracked 파일은 파일 전체를 추가 줄로 본다.

기록은 대상 저장소의 `<git-dir>/codetracer/records/<id>.json` 에 저장한다. `.git` 안이라 `git status` 에 나오지 않고 커밋되지도 않는다.

## 구조

```
backend/    Node.js + Express + TypeScript. git CLI 를 execFile 로 호출
  src/git.ts          git 실행, 출력 파싱 (getRepoInfo / listChanges·classify / getFileDiff / snapshotRepo)
  src/records.ts      작업 기록 스냅샷(takeSnapshot)·저장·목록·조회, 중복 판정(sameChanges). id 형식 검증, patch 1MB 제한
  src/testRunner.ts   .codetracer.json 읽기, 테스트 명령 실행 (timeout 시 프로세스 트리 종료, 출력 마지막 200줄)
  src/hook.ts         Claude Code Stop hook: transcript 에서 요청/응답 추출, 중복 방지, hook.log
  src/hookInstall.ts  install-hook / uninstall-hook (settings.local.json 병합, .git/info/exclude)
  src/cli.ts          CLI: record | hook | install-hook | uninstall-hook
  src/server.ts       라우트
                        GET  /api/health, /api/repo, /api/changes, /api/diff
                        POST /api/records, GET /api/records, GET /api/records/:id
                        GET  /api/tests/config, POST /api/tests/run
                      POST 는 localhost Origin + JSON 본문만 허용 (다른 사이트에서 명령 실행 방지)
                      frontend/dist 가 있으면 정적 서빙 (/api 외 GET 은 index.html)
frontend/   React + TypeScript + Vite (/api 는 Vite 프록시로 백엔드에 전달)
  src/App.tsx                         경로 입력, 저장소 정보, 탭("현재 변경" / "작업 기록"), 변경 목록, diff 패널
  src/components/RecordForm.tsx       작업 기록 남기기 폼, 테스트만 실행
  src/components/RecordsTab.tsx       작업 기록 목록(최신순)과 상세 (기록 당시 patch 로 파일별 diff)
  src/components/TestResultView.tsx   테스트 결과 표시 (출력 접기/펴기)
  src/components/DiffView.tsx         unified diff 렌더링
  src/patch.ts                        기록 patch 를 파일별 조각으로 나누기
  src/kinds.ts                        변경 유형 배지, 날짜·시간 형식 등 공용 함수
  src/api.ts                          API 클라이언트와 타입 (backend 타입과 맞춰 둘 것)
  요청마다 순번(useRef)을 매겨 마지막 요청의 응답만 화면에 반영한다
scripts/verify.sh   임시 저장소를 만들어 API 결과를 git 결과와 비교하는 검증 스크립트
docs/screenshots/   README 실행 화면
```

## 개발 환경 (Windows + Git Bash)

- 셸 명령은 **Git Bash** 기준으로 작성한다. `bash` 가 WSL(`C:\Windows\System32\bash.exe`)로 잡히면 `node` 를 못 찾아 verify 가 실패한다.
- 설치: `npm run install:all`
- 실행: `npm run dev:backend` (127.0.0.1:4000), `npm run dev:frontend` (localhost:5173)
- 프로덕션: `npm run build && npm start` → http://127.0.0.1:4000 (대시보드 + API)
- Stop hook 은 `backend/dist/cli.js` 를 실행하므로, backend 소스를 고친 뒤에는 `npm --prefix backend run build` 를 해야 hook 에 반영된다.
  hook 이 이상하면 `.git/codetracer/hook.log` 를 먼저 본다.
- 타입 검사: `npx tsc --noEmit -p backend/tsconfig.json`, `npx tsc --noEmit -p frontend/tsconfig.json`
  - `.claude/settings.json` 의 PostToolUse hook 이 backend/frontend 파일 수정 후 자동으로 실행한다.

## 코딩 규칙

- TypeScript `strict` 를 유지한다. `any`, `@ts-ignore`, `as unknown as` 로 오류를 덮지 않는다.
- git 은 셸을 거치지 않는 `execFile` 로만 호출한다 (사용자 입력이 명령으로 해석되지 않게).
- git 호출에는 `--literal-pathspecs`, `core.quotepath=false` 가 붙는다 (`git()` 래퍼). 새 git 호출도 이 래퍼를 쓴다.
- API 응답 타입을 바꾸면 `backend/src/git.ts` 와 `frontend/src/api.ts` 를 함께 고친다.
- 새 동작이나 버그 수정에는 `scripts/verify.sh` 에 git 결과와 비교하는 검사를 추가한다.
- 검증 기대값을 바꿔서 FAIL 을 통과시키지 않는다. 기대값은 항상 git 명령 결과에서 나와야 한다.

## 커밋 규칙

- **커밋 전 `bash scripts/verify.sh` 가 전부 PASS 여야 한다** (종료 코드 0). FAIL 이면 `/verify` 스킬 절차로 원인을 찾는다.
- 커밋 메시지: `<type>: <한국어 요약>` 한 줄. type 은 다음 중 하나.
  - `feat`: 기능 추가
  - `fix`: 버그 수정
  - `docs`: 문서·README·주석만 변경
- **API Key, 토큰, `.env` 파일, 개인정보(실명, 이메일, 개인 PC 경로가 찍힌 스크린샷 등)는 커밋하지 않는다.**
  - 스크린샷이나 예시에는 `C:\Users\Public\...` 같은 중립 경로와 `Demo User` 같은 가명을 쓴다.
- `git push` 는 사용자가 직접 요청할 때만 한다 (settings.json 에서 deny).

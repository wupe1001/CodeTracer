# CodeTracer 마일스톤 1 MVP 검사 보고서

- 검사 대상: `main` @ `e8317a4` (코드 수정 없음)
- 검사일: 2026-11-27
- 환경: Windows 11, Git 2.51.0.windows.1, Node v22.16.0, Git Bash
- 방법
  1. 소스 정독: `backend/src/git.ts`, `backend/src/server.ts`, `frontend/src/App.tsx`, `frontend/src/components/DiffView.tsx`, `frontend/src/api.ts`, `scripts/verify.sh`
  2. `bash scripts/verify.sh` 실행 (Git Bash에서 실행): **22 / 22 PASS**
  3. 백엔드(`backend/dist/server.js`)를 임시 포트로 띄우고, 임시 저장소에 경계 상황을 만들어 API 응답과 git 명령 결과를 직접 비교 (아래 "재현" 항목은 모두 실측 결과다. 프런트엔드 결함은 브라우저로 확인하지 않았고 코드로 추론했다)
  4. `tsc --noEmit` (backend, frontend): 둘 다 오류 없음

## 요약

| 기준 | 판정 | 한 줄 요약 |
| --- | --- | --- |
| C1 | **충족** | 일반·detached·커밋 없음·하위 디렉터리 경로 모두 git 결과와 같다. 다만 git 오류가 나면 무엇이든 "저장소 아님"으로 보고한다. |
| C2 | **미충족** | 기본 시나리오는 일치한다. 그러나 ` A`, `UU`의 유형이 `M`으로 바뀌고, 같은 경로가 두 번 나오는 경우 UI와 diff가 깨진다. "`git status --porcelain`과 정확히 일치"를 글자 그대로 읽으면 디렉터리 접기와 경로 인용도 다르다. |
| C3 | **미충족** | 파일명의 glob 문자, `..`로 시작하는 파일명, untracked 중첩 저장소, rename, 비 UTF-8 내용에서 줄 수나 diff가 git과 다르다. |
| C4 | **불확실** | 유형 표시와 추가/삭제 색 구분은 구현되어 있다. 하지만 브라우저로 실측하지 않았고, 응답 경쟁(race) 때문에 다른 파일의 diff가 표시될 수 있으며, 프로덕션 빌드에서는 대시보드를 서빙하지 않는다. |

---

## C1. 저장소 정보 / 비저장소 오류

**판정: 충족**

### 근거
- `backend/src/git.ts` `getRepoInfo()` (102–125행)
  - 브랜치: `git branch --show-current` 결과를 그대로 쓴다. 빈 문자열이면 `null`과 `detached: true`.
  - 커밋: `git log -1 --format=%H%x00…`의 `%H`를 쓴다. 기준 명령과 같은 포맷이다.
  - 비저장소: `findRepoRoot()`(58–66행)가 `rev-parse --show-toplevel`에 실패하면 `{ isRepo: false }`를 반환한다.
- `frontend/src/App.tsx` 141–145행: `isRepo === false`이면 "… 는 Git 저장소가 아닙니다" 경고를 표시한다. 경로가 없으면 404 오류 메시지를 표시한다(126–131행).

### 실측
| 상황 | 결과 |
| --- | --- |
| 일반 저장소 (verify.sh) | branch, hash, message, author, date 모두 PASS |
| detached HEAD | `branch: null, detached: true`, hash 일치 (`git branch --show-current`는 빈 출력) |
| 커밋 없는 저장소 | `branch: "master", latestCommit: null` (`git log -1`도 실패하므로 타당) |
| 저장소의 하위 디렉터리 | `isRepo: true`, root가 상위 저장소 |
| 존재하지 않는 경로 | HTTP 404, "디렉터리가 존재하지 않습니다" |

### 결함
1. **git 실행 오류가 모두 "Git 저장소가 아닙니다"로 바뀐다** (`findRepoRoot`의 `catch { return null; }`).
   - 재현: 백엔드를 `GIT_TEST_ASSUME_DIFFERENT_OWNER=1`로 실행한다(소유자가 다른 저장소, 즉 `safe.directory` 상황을 흉내 낸다). 그다음 정상 저장소를 `/api/repo`로 조회한다.
   - 결과: `{"isRepo":false}`. git 자체는 `fatal: detected dubious ownership`이라는 다른 원인을 보고한다. git이 설치되지 않은 경우(ENOENT)도 같은 경로로 빠진다고 코드에서 추론된다.
   - 영향: 실제 저장소인데 사용자에게 틀린 원인을 보여 준다.
2. **`.git` 디렉터리 자체를 경로로 주면 `isRepo: false`**: `rev-parse --show-toplevel`은 작업 트리 밖에서 실패한다. 반면 `git -C .git branch --show-current`는 동작한다. 경미하다.
3. **파일 경로를 주면 "디렉터리가 존재하지 않습니다"(404)라고 나온다**: 파일은 존재하므로 메시지가 부정확하다. 경미하다.
4. 상대 경로는 백엔드 프로세스의 cwd 기준으로 해석된다(`path.resolve`). 사용자가 예상하지 못할 수 있다. 경미하다.

---

## C2. 변경 파일 목록과 유형

**판정: 미충족**

### 근거
- `backend/src/git.ts` `listChanges()` (153–181행): `git status --porcelain=v1 -z --untracked-files=all`을 파싱한다. `xy`에는 원본 2글자를 보존한다. 경로는 `-z`이므로 인용되지 않는다. rename은 다음 토큰을 `origPath`로 읽는다.
- `classify()` (144–151행): `??`→`?`, X/Y 중 하나가 `D`이면 `D`, X가 `A`이면 `A`, R/C는 `R`, **나머지는 모두 `M`**.

### 실측
- verify.sh 시나리오(` M`, `M `, ` D`, `A `, `??`, 하위 디렉터리 untracked)는 `git status --porcelain -uall`과 정확히 일치한다.
- 파일명의 공백과 한글: 경로 값 자체는 일치한다(인용 차이는 아래 4번).

### 결함
1. **intent-to-add(` A`)가 `M`으로 분류된다**
   - 재현: `echo n > n && git add -N n`을 실행한 뒤 `/api/changes`를 조회한다.
   - 결과: `{"xy":" A","status":"M"}`. 추가 파일인데 UI에 `M`(수정)으로 표시된다.
2. **충돌(unmerged) 상태가 `M`, `A`, `D`로 뭉개진다**: `ChangeKind`에 충돌 유형이 없다.
   - 재현: 두 브랜치에서 같은 줄을 고친 뒤 `git merge`를 실행하면 `UU a`가 된다.
   - 결과: `{"xy":"UU","status":"M","staged":true,"unstaged":true}`. 코드상 `AA`는 `A`, `DD`/`UD`/`DU`는 `D`가 된다. typechange(`T`)도 `M`이 된다.
3. **같은 경로가 두 항목(`D ` + `??`)으로 나오면 목록과 diff가 깨진다**
   - 재현: `git rm --cached a`를 실행한다(파일은 남는다). `/api/changes` 결과는 `[{"xy":"D ","path":"a"},{"xy":"??","path":"a"}]`이다. 목록 자체는 git과 일치한다.
   - 이어지는 문제:
     - `App.tsx` 201행 `key={c.path}`가 중복되고, `selected === c.path`로 두 행이 함께 선택 표시된다.
     - `getFileDiff()` 235행의 `.find()`는 항상 첫 항목(`D `)을 고른다. 그래서 `??` 항목을 눌러도 untracked 전체 추가 diff가 아니라 `git diff HEAD -- a`의 **삭제 diff(−1)** 가 나온다(C3에도 해당).
4. **(해석에 따라) "`git status --porcelain`과 정확히 일치"를 글자 그대로 읽으면 불일치**
   - 기본 `git status --porcelain`은 untracked 디렉터리를 `?? d/`로 접지만, API는 `-uall`이라 `d/e/f`로 펼친다(실측).
   - 기본 출력은 공백이나 비 ASCII 경로를 `"sp ace.txt"`, `"\355\225\234…"`처럼 인용하지만 API는 원문 경로를 준다(실측).
   - 사용자 설정 `status.showUntrackedFiles=no`이면 `git status --porcelain`에는 untracked가 없지만 API는 보여 준다(실측).
   - 기준의 "untracked 포함, 누락 없음"이라는 취지에는 `-uall` 쪽이 맞을 수 있다. 기준 문구를 어떤 명령으로 볼지 확정해야 한다.
5. 정렬에 `localeCompare`를 쓴다. git 출력 순서와 다를 수 있다. 기준이 순서를 요구하지 않으면 무관하다.

---

## C3. 줄 수와 diff 내용

**판정: 미충족**

### 근거
- `backend/src/git.ts` `getFileDiff()` (232–265행)
  - tracked: `git diff HEAD -- <paths>`, `git diff --numstat HEAD -- <paths>`. 커밋이 없으면 빈 트리 해시를 기준으로 쓴다.
  - untracked: `git diff --no-index -- /dev/null <file>`
  - `parseNumstat()` (215–230행): 여러 줄을 **합산**한다. 바이너리이면 `binary: true`.
  - `normalizeFile()` (204–212행): 저장소 밖 경로를 차단한다.
- execFile `encoding: "utf8"` (30행)

### 실측
- verify.sh 시나리오: numstat과 diff 본문 모두 일치, untracked 파일 전체가 `+` 줄로 나온다.
- 끝 개행이 없는 untracked 파일(`x\ny`): `additions: 2`, 두 줄 모두 `+`로 나온다(정상).

### 결함
1. **파일명에 glob 문자가 있으면 다른 파일의 diff까지 합산된다** (pathspec이 리터럴로 처리되지 않는다)
   - 재현: `a[1].txt`(+1)와 `a1.txt`(+2)를 커밋한 뒤 둘 다 수정하고 `/api/diff?file=a[1].txt`를 조회한다.
   - 기대(`git diff --numstat HEAD`): `1 0 a[1].txt`
   - 실제: `additions: 3`. diff 본문에 `a1.txt`의 diff도 들어 있다. `--literal-pathspecs`나 `:(literal)`을 쓰지 않아서 생긴다. Linux/macOS에서는 `:`로 시작하는 파일명이 pathspec magic으로 해석될 수도 있다(Windows에서는 해당 파일명을 만들 수 없어 실측하지 못했다).
2. **`..`로 시작하는 정상 파일명을 거부한다**
   - 재현: `..foo.txt`를 커밋하고 수정한 뒤 `/api/diff?file=..foo.txt`를 조회한다.
   - 결과: HTTP 400 "저장소 밖의 경로는 조회할 수 없습니다". 원인은 `rel.startsWith("..")` 검사다. `git diff --numstat HEAD`에는 `1 0 ..foo.txt`가 나온다.
3. **untracked 중첩 저장소(`?? sub/`)의 diff가 비어 있다**
   - 재현: 저장소 안에서 `mkdir sub && cd sub && git init && echo z > z`를 실행한다. `-uall`이어도 git은 `?? sub/`를 보고한다.
   - 결과: `/api/diff?file=sub/`가 `normalizeFile`에서 `sub`로 바뀐다. `c.path === "sub/"`와 맞지 않아 change가 없고 tracked 경로로 처리된다. 그 결과 `status: null, diff: ""`가 되고, UI는 "HEAD 와 동일합니다"를 표시한다.
4. **rename의 diff와 줄 수가 기준 명령과 다르다**
   - 재현: `git mv old.txt new.txt`를 실행한다(상태 `R `).
   - API는 `git diff HEAD -- old.txt new.txt`를 쓰므로 "rename from/to"만 있고 `0 0 new.txt`가 나온다.
   - 기준 `git diff HEAD -- new.txt`는 new file이고 +3이다. `git diff --numstat HEAD`의 줄은 `0 0 old.txt => new.txt`로 파일 키가 다르다.
   - 어느 쪽을 정답으로 볼지 기준에 명시가 필요하다. 현재는 두 기준 명령 중 어느 것과도 글자 그대로 일치하지 않는다.
5. **비 UTF-8 파일(CP949 등) 내용이 깨진다**
   - 재현: `printf '\xc7\xd1\xb1\xdb\n' > k.txt`를 커밋하고 한 줄을 더 추가한다.
   - 결과: git의 원본 바이트(`307 321 261 333`) 대신 API의 `diff`에는 U+FFFD(`�`)가 들어간다. 줄 수는 맞지만 diff 내용이 일치하지 않는다. 한국어 환경의 레거시 파일에서 흔히 생길 수 있다.
6. **같은 경로 `D ` + `??`** (C2 결함 3): untracked 항목인데 전체 추가 대신 삭제 diff가 나온다.
7. 바이너리 untracked 파일은 `binary: true, additions: 0`이 된다. "전체가 추가 줄로 표시"는 적용할 수 없는 경우라 기준에서 예외로 둘지 정해야 한다.
8. 출력이 64MB를 넘으면 `maxBuffer` 초과로 500이 난다(코드 추론).

---

## C4. 웹 대시보드

**판정: 불확실** (구현은 있다. 브라우저 실측을 하지 않았고 결함이 있다)

### 근거
- `frontend/src/App.tsx` 197–222행: 변경 파일마다 유형 배지(A/M/D/R/U)와 경로를 표시하고, rename이면 `orig → path`를 함께 보여 준다. 범례도 있다. 클릭하면 `openDiff()`로 `/api/diff`를 호출한다.
- `frontend/src/components/DiffView.tsx`: hunk 헤더로 줄을 `add`/`del`/`ctx`/`meta`/`hunk`로 분류한다. `styles.css` 434–439행: 추가는 초록 배경(`--add-bg`), 삭제는 빨강 배경(`--del-bg`)에 취소선. 다크 모드 색도 정의되어 있다.
- 두 패키지 모두 `tsc --noEmit`을 통과한다.

### 결함
1. **응답 경쟁으로 다른 파일의 diff가 표시될 수 있다** (`openDiff`, 75–87행)
   - 재현(코드 추론): 큰 파일 A를 클릭하고, 응답이 오기 전에 작은 파일 B를 클릭한다. B 응답이 먼저 오고 A 응답이 나중에 오면 `diff`가 A로 덮인다. 제목(`selected`)은 B, 본문과 `+/−` 통계는 A가 된다. 요청 취소나 응답 파일 확인이 없다. `load()`도 저장소를 빠르게 바꾸면 같은 문제가 생긴다.
2. **같은 경로 두 항목**(C2 결함 3): React key 중복, 두 행 동시 활성 표시, 잘못된 diff.
3. **유형 표기 혼동**
   - untracked를 `U`로 표기한다(199행). git에서 `U`는 unmerged(충돌)를 뜻하므로 오해할 수 있다.
   - 범례에 `R`(이름 변경)이 없다(218–221행).
   - ` A`와 `UU`가 `M`으로 표시된다(C2 결함 1, 2).
4. **untracked 중첩 저장소 `sub/` 선택 시 "HEAD 와 동일합니다"** 로 나온다. 변경이 있는데 없다고 표시한다(C3 결함 3).
5. **프로덕션 빌드에서는 대시보드를 볼 수 없다**
   - README의 "프로덕션 빌드"는 `cd backend && npm start`만 안내한다. 그런데 `server.ts`는 `frontend/dist`를 정적 서빙하지 않고, 프록시는 Vite 개발 서버에만 있다. 대시보드는 `npm run dev:frontend`로만 동작한다.
6. `load()`에서 `/api/repo`는 성공하고 `/api/changes`가 실패하면, 오류와 함께 "변경 사항 없음"도 표시되어 모순된 화면이 된다(코드 추론).
7. 삭제 줄의 취소선과 색 대비 등 시각 품질은 실측하지 않았다.

---

## verify 실행 기록 관련 (`verify_result.txt`)

- 저장소의 `verify_result.txt`(UTF-16, PowerShell 리다이렉트로 저장된 것으로 보인다)에는 `npm run verify` 실행 중 `scripts/verify.sh: line 81: node: command not found`와 "백엔드가 시작되지 않았습니다"가 기록되어 있다. 검증이 **실행조차 되지 않은 상태**다.
- 같은 스크립트를 Git Bash에서 직접 실행하면 22/22 PASS였다. 이 PC에는 `bash`가 Git Bash, `C:\WINDOWS\system32\bash.exe`(WSL), WindowsApps의 bash로 셋 있다. npm이 Git Bash가 아닌 bash(WSL 등)를 잡아 Windows용 `node`를 찾지 못했을 가능성이 크다(원인은 **불확실**).
- 스크립트는 시작할 때 `node`, `curl`이 있는지 확인하지 않는다. 그래서 실제 원인과 다른 "백엔드가 시작되지 않았습니다" 메시지로 끝난다.

---

## 현재 `scripts/verify.sh`로 확인되지 않는 경우

### 실행 환경과 스크립트 자체
1. Windows에서 `npm run verify`로 실행할 때 `bash`가 WSL 등으로 잡히는 경우. 위 기록처럼 실패하고, `node`/`curl` 사전 점검도 없다.
2. 전역/시스템 git 설정의 영향을 격리하지 않는다(`GIT_CONFIG_GLOBAL` 등 미설정). `status.showUntrackedFiles`, `diff.renames`, `diff.noprefix`, `diff.external`, textconv 등이 결과를 바꿀 수 있다.
3. 임시 저장소에 `core.autocrlf false`를 강제한다. Git for Windows의 일반 설정(`core.autocrlf=true`)과 CRLF 파일 상황을 검사하지 않는다.
4. `mktemp -d`가 다른 git 저장소 안에 생기면 "비저장소" 검사가 의도와 다르게 동작한다(`GIT_CEILING_DIRECTORIES` 미설정).
5. `$API/api/health`에 응답하는 다른 서버가 이미 떠 있으면 그 서버를 검증 대상으로 쓴다.
6. `$( … )` 비교는 끝 개행을 잘라 내므로 diff 본문의 끝 개행 차이를 놓친다.
7. untracked 줄 수의 기대값으로 `wc -l`을 쓴다. 끝 개행이 없는 파일에서는 기대값이 틀린다(`x\ny` → wc 1, 정답 2). 지금 테스트 파일은 모두 끝 개행이 있어서 드러나지 않는다.
8. `kind_of`가 파일명을 JS 문자열 리터럴(`'$1'`)에 그대로 넣는다. 따옴표가 든 파일명은 검사 자체가 깨진다.

### C1
9. detached HEAD (`branch: null` 처리)
10. 커밋이 하나도 없는 저장소 (`latestCommit: null`, 빈 트리 기준 diff)
11. 저장소의 하위 디렉터리 경로, `.git` 디렉터리 경로, 파일 경로, 존재하지 않는 경로(404), 상대 경로
12. git 오류(`safe.directory`/dubious ownership, git 미설치)가 "저장소 아님"으로 잘못 보고되는 경우
13. `git log -1 --format=%H`와의 직접 비교 (스크립트는 `rev-parse HEAD`를 쓴다. 값은 같다)
14. 비저장소일 때 UI에 오류 메시지가 표시되는지 (API 값만 확인한다)

### C2
15. 기준 문구 그대로의 `git status --porcelain`(기본 `-unormal`, 경로 인용)과의 비교. 스크립트는 `-uall`과 `core.quotepath=false`로 비교하므로 디렉터리 접기와 인용 차이가 가려진다.
16. rename/copy (`R `, `RM`, `C`), intent-to-add (` A`), 충돌 (`UU`, `AA`, `DD`, `AU`, `UA`, `DU`, `UD`), typechange (`T`), `AM`, `AD`, `MM`, `MD`
17. 같은 경로가 두 번 나오는 경우 (`D ` + `??`)
18. 서브모듈, untracked 중첩 저장소 (`?? sub/`), `.gitignore` 대상 파일(포함되지 않아야 함)
19. 특수 파일명: 공백, 한글(비 ASCII), 따옴표, 개행, glob 문자(`[ ] * ?`), `..`로 시작하는 이름, `-`로 시작하는 이름
20. `status.showUntrackedFiles=no` 같은 사용자 설정
21. 유형 검사는 `xy`가 일치하는 6개 파일만 확인한다. `classify()`의 나머지 분기는 검사하지 않는다.

### C3
22. glob 문자가 든 파일명. 스크립트도 `git diff HEAD -- "$f"`를 pathspec으로 쓰므로 본문 비교에서는 같은 오류가 나서 가려진다. numstat 비교에서만 드러난다.
23. rename 파일의 numstat 키(`old => new`)와 diff 본문
24. 바이너리 파일 (tracked/untracked), 빈 파일, 모드 변경(chmod)만 있는 경우, 심볼릭 링크
25. 비 UTF-8 인코딩 파일, CRLF 파일, 끝 개행이 없는 파일
26. staged와 unstaged가 함께 있는 `MM` 파일 (HEAD 기준 합산 여부)
27. `..`로 시작하는 정상 파일명 (스크립트는 `../outside.txt` 거부만 확인한다)
28. untracked diff는 `+` 줄만 비교하고, 헤더와 hunk 범위(`@@ -0,0 +1,N @@`)는 확인하지 않는다
29. untracked 대상 파일을 git 결과(`git ls-files --others`)에서 뽑지 않고 하드코딩한다. tracked 목록은 API 응답에서 뽑으므로, API가 tracked 파일을 untracked로 잘못 분류하면 그 파일은 tracked 검사에서 빠진다.
30. 대용량 diff (`maxBuffer` 64MB 초과)

### C4
31. 프런트엔드 전체. 스크립트는 API만 호출하므로 다음이 하나도 확인되지 않는다: 목록 렌더링, 유형 배지와 범례, 파일 선택 동작, diff 색 구분, 줄 번호, 바이너리/빈 diff 메시지, 다크 모드
32. 빠른 연속 클릭 시 응답 경쟁, React key 중복
33. 프로덕션 빌드(`npm run build` → `npm start`)에서 대시보드 접근 가능 여부

---
name: verify
description: CodeTracer 의 scripts/verify.sh 를 실행하고, FAIL 이 나오면 원인(구현 버그 / 테스트 픽스처 / 실행 환경)을 분석해 보고한다. 커밋 전 검증이나 "verify 돌려줘", "검증 실패 원인 찾아줘" 요청에 사용한다.
---

# verify: 검증 실행과 FAIL 원인 분석

## 1. 실행

Git Bash 에서 저장소 루트 기준으로 실행한다.

```bash
bash scripts/verify.sh 2>&1 | tee "$TMP/verify.log"; echo "exit=${PIPESTATUS[0]}"
```

- 이미 떠 있는 백엔드를 쓰려면 `API_URL=http://127.0.0.1:4000 bash scripts/verify.sh`
- 4567 포트를 다른 프로세스가 쓰고 있으면 `PORT=4599 bash scripts/verify.sh`

종료 코드:

| exit | 의미 | 다음 단계 |
| --- | --- | --- |
| 0 | 전부 PASS | 결과 줄(`결과: N / N PASS`)만 보고하고 끝낸다 |
| 1 | FAIL 있음 | 2단계로 |
| 2 | 실행 환경 문제 (빌드 실패, 서버 미기동, node_modules 없음) | 3단계 "환경" 항목으로 |

## 2. FAIL 분류

로그에서 `[FAIL]` 블록의 `expected (git)` / `actual (API)` 를 읽고, 섹션 번호로 관련 코드를 찾는다.

| 섹션 | 확인 대상 | 먼저 볼 코드 |
| --- | --- | --- |
| [1] /api/repo | 브랜치, 커밋, 비저장소 | `backend/src/git.ts` `getRepoInfo`, `findRepoRoot` |
| [2] /api/changes | XY+경로 목록, 유형 | `listChanges` (`-z` 파싱, rename 의 origPath), `classify` |
| [3] /api/diff tracked | numstat, diff 본문 | `getFileDiff` 의 tracked 분기, `parseNumstat`, `git()` 의 `--literal-pathspecs` |
| [4] /api/diff untracked | 전체 추가 줄 | `getFileDiff` 의 `--no-index /dev/null` 분기, `xy` 로 항목 고르기 |
| [5] 입력 검증 | HTTP 상태 코드 | `normalizeFile`, `requireRepo`, `server.ts` 의 `handle` |

## 3. 원인 판단

각 FAIL 마다 아래 셋 중 무엇인지 근거와 함께 정한다.

1. **구현 버그**: git 기준값이 맞고 API 가 다르다.
   - 임시 폴더에 최소 저장소를 만들어 재현한다. 같은 상황을 git 명령과 `curl -sG http://127.0.0.1:<port>/api/... --data-urlencode path=... --data-urlencode file=...` 로 각각 확인해 비교한다.
2. **테스트 픽스처 문제**: verify.sh 가 만든 상황이 의도와 다르다.
   - 예: 내용이 비슷한 삭제 파일과 추가 파일을 git 이 rename(`R  a -> b`)으로 감지해 `D `/`A ` 검사가 깨진다. → 겹치는 줄이 없는 내용으로 바꾼다.
   - `git -C <임시저장소> status --porcelain` 으로 실제 상태를 확인한다. 임시 저장소는 스크립트가 끝나면 지워지므로, 필요하면 같은 명령으로 재구성한다.
3. **환경 문제**
   - `node: command not found`: `bash` 가 WSL 로 잡힌 경우. Git Bash(`C:\Program Files\Git\bin\bash.exe`)로 다시 실행한다.
   - `backend/node_modules 가 없습니다`: `npm --prefix backend install`
   - 백엔드가 시작되지 않음: 로그의 서버 출력과 포트 충돌(`netstat -ano | grep LISTEN`)을 확인한다.
   - 사용자 전역 git 설정(`status.showUntrackedFiles`, `diff.external` 등)이 결과를 바꿨는지 확인한다.

## 4. 보고

다음 형식으로 정리한다. 고치라는 요청이 없으면 코드는 수정하지 않는다.

```
결과: N / M PASS (exit=E)

FAIL 1. <검사 이름>
  - 분류: 구현 버그 | 픽스처 | 환경
  - 근거: expected / actual 요약, 재현 명령과 결과
  - 원인 위치: <파일:줄> <함수>
  - 수정 방향: <한두 줄>
```

## 하지 말 것

- 기대값(`expected`)을 API 결과에 맞춰 바꿔 FAIL 을 없애지 않는다. 기대값은 항상 git 명령에서 나와야 한다.
- 검사를 지우거나 건너뛰게 만들지 않는다.
- 사용자 PC 의 다른 프로세스(예: 이미 4000 포트를 쓰는 서버)를 종료하지 않는다.

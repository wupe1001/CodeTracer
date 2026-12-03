#!/usr/bin/env node
/**
 * CodeTracer CLI
 *
 *   node backend/dist/cli.js record --path <repo> --title <t> --reason <r> [--run-tests] [--source agent-hook]
 *
 * 현재 변경 사항을 작업 기록으로 저장하고, 저장된 기록 요약(patch 제외)을 JSON 으로 stdout 에 출력한다.
 * --path 를 생략하면 현재 디렉터리. 성공 0, 입력/실행 오류 1, 사용법 오류 2.
 * (테스트가 실패해도 기록 자체는 성공이므로 종료 코드는 0 이다. 결과는 출력의 test.passed 로 확인)
 */
import { ApiError } from "./git";
import { createRecord } from "./records";

const USAGE = `사용법:
  node backend/dist/cli.js record --path <repo> --title <제목> --reason <이유> [--run-tests] [--source manual|agent-hook]`;

type Flags = Record<string, string | boolean>;

function parseFlags(args: string[]): Flags {
  const flags: Flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) throw new UsageError(`알 수 없는 인자: ${arg}`);
    const eq = arg.indexOf("=");
    if (eq > 0) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1); // --title=값
    } else if (arg === "--run-tests") {
      flags["run-tests"] = true;
    } else {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} 에 값이 필요합니다.`);
      flags[arg.slice(2)] = value;
      i++;
    }
  }
  return flags;
}

class UsageError extends Error {}

const KNOWN = new Set(["path", "title", "reason", "run-tests", "source"]);

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "-h" || command === "--help") {
    console.log(USAGE);
    return command ? 0 : 2;
  }
  if (command !== "record") throw new UsageError(`알 수 없는 명령: ${command}`);

  const flags = parseFlags(rest);
  for (const key of Object.keys(flags)) if (!KNOWN.has(key)) throw new UsageError(`알 수 없는 옵션: --${key}`);
  if (flags["run-tests"] !== undefined && flags["run-tests"] !== true) throw new UsageError("--run-tests 는 값을 받지 않습니다.");

  const record = await createRecord({
    path: typeof flags.path === "string" ? flags.path : process.cwd(),
    title: flags.title,
    reason: flags.reason,
    runTests: flags["run-tests"] === true,
    source: flags.source,
  });
  const { patch: _patch, ...summary } = record;
  void _patch;
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    if (err instanceof UsageError) {
      process.stderr.write(`오류: ${err.message}\n\n${USAGE}\n`);
      process.exit(2);
    }
    const message = err instanceof ApiError || err instanceof Error ? err.message : String(err);
    process.stderr.write(`오류: ${message}\n`);
    process.exit(1);
  },
);

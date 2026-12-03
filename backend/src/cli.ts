#!/usr/bin/env node
/**
 * CodeTracer CLI
 *
 *   node backend/dist/cli.js record --path <repo> --title <t> --reason <r> [--run-tests] [--source agent-hook]
 *   node backend/dist/cli.js hook                       (Claude Code Stop hook. stdin: hook JSON)
 *   node backend/dist/cli.js install-hook   [--path <repo>]
 *   node backend/dist/cli.js uninstall-hook [--path <repo>]
 *
 * --path 를 생략하면 현재 디렉터리.
 * record / install-hook / uninstall-hook: 결과를 JSON 으로 stdout 에 출력. 성공 0, 입력·실행 오류 1, 사용법 오류 2.
 *   (record 는 테스트가 실패해도 기록 자체는 성공이므로 0. 결과는 출력의 test.passed 로 확인)
 * hook: Claude Code 작업을 막지 않도록 어떤 경우에도 0. 결과·오류는 <git-dir>/codetracer/hook.log
 */
import { ApiError } from "./git";
import { runHook } from "./hook";
import { installHook, uninstallHook } from "./hookInstall";
import { createRecord } from "./records";

const USAGE = `사용법:
  node backend/dist/cli.js record --path <repo> --title <제목> --reason <이유> [--run-tests] [--source manual|agent-hook]
  node backend/dist/cli.js hook                          (Claude Code Stop hook 용, stdin 으로 hook JSON)
  node backend/dist/cli.js install-hook   [--path <repo>]
  node backend/dist/cli.js uninstall-hook [--path <repo>]`;

class UsageError extends Error {}

type Flags = Record<string, string | boolean>;
const BOOLEAN_FLAGS = new Set(["run-tests"]);

function parseFlags(args: string[], known: string[]): Flags {
  const flags: Flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--")) throw new UsageError(`알 수 없는 인자: ${arg}`);
    const eq = arg.indexOf("=");
    const name = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    if (!known.includes(name)) throw new UsageError(`알 수 없는 옵션: --${name}`);
    if (BOOLEAN_FLAGS.has(name)) {
      if (eq > 0) throw new UsageError(`--${name} 는 값을 받지 않습니다.`);
      flags[name] = true;
    } else if (eq > 0) {
      flags[name] = arg.slice(eq + 1); // --title=값
    } else {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) throw new UsageError(`${arg} 에 값이 필요합니다.`);
      flags[name] = value;
      i++;
    }
  }
  return flags;
}

const pathFlag = (flags: Flags) => (typeof flags.path === "string" ? flags.path : process.cwd());
const print = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + "\n");

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
  });
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case undefined:
      console.log(USAGE);
      return 2;
    case "-h":
    case "--help":
      console.log(USAGE);
      return 0;

    case "record": {
      const flags = parseFlags(rest, ["path", "title", "reason", "run-tests", "source"]);
      const record = await createRecord({
        path: pathFlag(flags),
        title: flags.title,
        reason: flags.reason,
        runTests: flags["run-tests"] === true,
        source: flags.source,
      });
      const { patch: _patch, ...summary } = record;
      void _patch;
      print(summary);
      return 0;
    }

    case "hook": {
      // 어떤 경우에도 0 (Claude Code 를 막지 않음). stdout 에는 아무것도 쓰지 않는다
      try {
        const outcome = await runHook(await readStdin());
        if (process.env.CODETRACER_HOOK_DEBUG) {
          process.stderr.write(JSON.stringify(outcome.result === "recorded" ? { result: outcome.result, id: outcome.record.id } : outcome) + "\n");
        }
      } catch {
        /* runHook 은 던지지 않지만 만약을 위해 */
      }
      return 0;
    }

    case "install-hook": {
      print(await installHook(pathFlag(parseFlags(rest, ["path"]))));
      return 0;
    }

    case "uninstall-hook": {
      print(await uninstallHook(pathFlag(parseFlags(rest, ["path"]))));
      return 0;
    }

    default:
      throw new UsageError(`알 수 없는 명령: ${command}`);
  }
}

const isHook = process.argv[2] === "hook";

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    if (isHook) process.exit(0);
    if (err instanceof UsageError) {
      process.stderr.write(`오류: ${err.message}\n\n${USAGE}\n`);
      process.exit(2);
    }
    const message = err instanceof ApiError || err instanceof Error ? err.message : String(err);
    process.stderr.write(`오류: ${message}\n`);
    process.exit(1);
  },
);

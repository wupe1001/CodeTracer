import { spawn, spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import { ApiError, requireRepo } from "./git";

/** 대상 저장소 루트의 설정 파일 */
export const CONFIG_FILE = ".codetracer.json";
const DEFAULT_TIMEOUT_SEC = 300;
const OUTPUT_TAIL_LINES = 200;
/** 출력은 마지막 200줄만 남기므로 메모리에는 이 정도만 유지 */
const OUTPUT_BUFFER_CHARS = 1024 * 1024;

export interface TestConfig {
  testCommand: string;
  timeoutSec: number;
  /** Claude Code Stop hook 으로 자동 기록할 때도 테스트를 실행할지 (기본 false) */
  runTestsOnHook: boolean;
}

export interface TestResult {
  command: string;
  exitCode: number | null; // 시간 초과 등으로 종료 코드가 없으면 null
  passed: boolean; // exitCode === 0 (시간 초과면 false)
  timedOut: boolean;
  durationMs: number;
  output: string; // stdout+stderr 를 도착 순서대로 합친 것의 마지막 200줄
}

/** .codetracer.json 을 읽는다. 파일이 없거나 testCommand 가 없으면 null (테스트 생략) */
export function loadTestConfig(root: string): TestConfig | null {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch (e) {
    throw new ApiError(`${CONFIG_FILE} 을 JSON 으로 읽을 수 없습니다: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object") throw new ApiError(`${CONFIG_FILE} 은 JSON 객체여야 합니다.`);

  const { testCommand, timeoutSec, runTestsOnHook } = parsed as Record<string, unknown>;
  if (runTestsOnHook !== undefined && typeof runTestsOnHook !== "boolean") {
    throw new ApiError(`${CONFIG_FILE} 의 runTestsOnHook 은 true / false 여야 합니다.`);
  }
  if (testCommand === undefined || testCommand === null || testCommand === "") return null;
  if (typeof testCommand !== "string") throw new ApiError(`${CONFIG_FILE} 의 testCommand 는 문자열이어야 합니다.`);

  let timeout = DEFAULT_TIMEOUT_SEC;
  if (timeoutSec !== undefined) {
    if (typeof timeoutSec !== "number" || !Number.isFinite(timeoutSec) || timeoutSec <= 0) {
      throw new ApiError(`${CONFIG_FILE} 의 timeoutSec 는 0보다 큰 숫자여야 합니다.`);
    }
    timeout = timeoutSec;
  }
  return { testCommand, timeoutSec: timeout, runTestsOnHook: runTestsOnHook === true };
}

/** 셸이 띄운 하위 프로세스까지 함께 종료 */
function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL"); // detached 로 만든 프로세스 그룹 전체
    } catch {
      /* 이미 종료됨 */
    }
  }
}

function tailLines(text: string, n: number): string {
  const lines = text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  return lines.slice(-n).join("\n");
}

/** 저장소 루트에서 테스트 명령을 셸로 실행 (Windows 는 cmd.exe, 그 외는 /bin/sh) */
export function runTestCommand(root: string, config: TestConfig): Promise<TestResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = "";
    let timedOut = false;
    let settled = false;

    const append = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > OUTPUT_BUFFER_CHARS) output = output.slice(-OUTPUT_BUFFER_CHARS);
    };

    const child = spawn(config.testCommand, {
      cwd: root,
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, config.timeoutSec * 1000);

    const finish = (exitCode: number | null, extra = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (extra) output += (output && !output.endsWith("\n") ? "\n" : "") + extra;
      const code = timedOut ? null : exitCode;
      resolve({
        command: config.testCommand,
        exitCode: code,
        passed: !timedOut && code === 0,
        timedOut,
        durationMs: Date.now() - started,
        output: tailLines(output, OUTPUT_TAIL_LINES),
      });
    };

    child.on("error", (err) => finish(null, `[codetracer] 테스트 명령을 실행하지 못했습니다: ${err.message}`));
    child.on("close", (code) =>
      finish(code, timedOut ? `[codetracer] ${config.timeoutSec}초 제한 시간을 넘겨 종료했습니다.` : ""),
    );
  });
}

export interface TestConfigStatus {
  root: string;
  configured: boolean; // 실행할 testCommand 가 있음
  testCommand: string | null;
  timeoutSec: number | null;
  error: string | null; // .codetracer.json 이 있지만 형식이 잘못됨
}

/** GET /api/tests/config: 테스트 명령 설정 여부 (실행하지 않음) */
export async function getTestConfigStatus(inputPath: string): Promise<TestConfigStatus> {
  const root = await requireRepo(inputPath);
  try {
    const config = loadTestConfig(root);
    return {
      root,
      configured: !!config,
      testCommand: config?.testCommand ?? null,
      timeoutSec: config?.timeoutSec ?? null,
      error: null,
    };
  } catch (e) {
    return { root, configured: false, testCommand: null, timeoutSec: null, error: (e as Error).message };
  }
}

/** 설정을 읽어 테스트 실행. 설정이 없으면 null */
export async function runTestsIn(root: string): Promise<TestResult | null> {
  const config = loadTestConfig(root);
  return config ? runTestCommand(root, config) : null;
}

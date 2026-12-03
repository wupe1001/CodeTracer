/**
 * install-hook / uninstall-hook
 *
 * 대상 저장소의 .claude/settings.local.json 에 CodeTracer Stop hook 을 넣고 뺀다.
 * - 기존 설정(permissions, 다른 hook 등)은 그대로 두고 CodeTracer 항목만 추가·제거한다.
 * - 명령은 cli.js 의 절대 경로를 쓴다. Windows 에서도 Claude Code 가 Git Bash 로 실행하므로 '/' 구분자 경로를 쓴다.
 * - settings.local.json 이 git status 에 잡히지 않도록 .git/info/exclude 에 추가한다 (이미 무시되면 건드리지 않음).
 */
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { ApiError, gitDirOf, requireRepo } from "./git";

export const SETTINGS_REL = ".claude/settings.local.json";
const HOOK_TIMEOUT_SEC = 600; // runTestsOnHook 으로 테스트까지 돌 수 있으므로 넉넉히

type Json = Record<string, unknown>;
interface HookCommand {
  type?: string;
  command?: string;
  [k: string]: unknown;
}
interface HookGroup {
  matcher?: string;
  hooks?: HookCommand[];
  [k: string]: unknown;
}

/** bash 큰따옴표 안에 넣을 수 있게 이스케이프 */
const bashQuote = (s: string) => `"${s.replace(/(["\\$`])/g, "\\$1")}"`;

/** 이 CodeTracer 의 cli.js 절대 경로 ('/' 구분자) */
export function cliPath(): string {
  return path.resolve(__dirname, "cli.js").split(path.sep).join("/");
}

export function hookCommand(): string {
  return `node ${bashQuote(cliPath())} hook`;
}

/** CodeTracer 가 넣은 hook 명령인가 (경로가 바뀌어도 알아보도록 'cli.js" hook' 형태로 판별) */
export function isCodeTracerHook(h: HookCommand): boolean {
  return typeof h.command === "string" && /cli\.js"?\s+hook\s*$/.test(h.command);
}

function readSettings(file: string): Json {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new ApiError(`${file} 을 JSON 으로 읽을 수 없어 건드리지 않았습니다: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError(`${file} 의 최상위가 JSON 객체가 아니어서 건드리지 않았습니다.`);
  }
  return parsed as Json;
}

function writeSettings(file: string, settings: Json) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

/** settings.hooks.Stop 에서 CodeTracer hook 을 모두 뺀다. 비게 된 그룹·키는 지운다. 제거한 개수 반환 */
function removeOurHooks(settings: Json): number {
  const hooks = settings.hooks as Record<string, unknown> | undefined;
  if (!hooks || typeof hooks !== "object" || !Array.isArray(hooks.Stop)) return 0;
  let removed = 0;
  const groups: HookGroup[] = [];
  for (const group of hooks.Stop as HookGroup[]) {
    if (!group || typeof group !== "object" || !Array.isArray(group.hooks)) {
      groups.push(group);
      continue;
    }
    const kept = group.hooks.filter((h) => !isCodeTracerHook(h));
    removed += group.hooks.length - kept.length;
    if (kept.length > 0) groups.push({ ...group, hooks: kept });
    else if (kept.length === group.hooks.length) groups.push(group);
  }
  if (groups.length > 0) hooks.Stop = groups;
  else delete hooks.Stop;
  if (Object.keys(hooks).length === 0) delete settings.hooks;
  return removed;
}

/** .claude/settings.local.json 이 git 에서 무시되지 않으면 .git/info/exclude 에 추가 */
async function ensureIgnored(root: string): Promise<boolean> {
  try {
    execFileSync("git", ["check-ignore", "-q", "--no-index", SETTINGS_REL], { cwd: root, stdio: "ignore", windowsHide: true });
    return false; // 이미 무시됨
  } catch {
    /* exit 1 = 무시되지 않음 */
  }
  const exclude = path.join(await gitDirOf(root), "info", "exclude");
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8") : "";
  const sep = current && !current.endsWith("\n") ? "\n" : "";
  fs.appendFileSync(exclude, `${sep}# CodeTracer install-hook\n/${SETTINGS_REL}\n`, "utf8");
  return true;
}

export interface InstallResult {
  root: string;
  settingsFile: string;
  command: string;
  replaced: number; // 이전에 있던 CodeTracer hook 을 교체한 개수
  addedToExclude: boolean;
}

export async function installHook(inputPath: string): Promise<InstallResult> {
  const root = await requireRepo(inputPath);
  const file = path.join(root, SETTINGS_REL);
  const settings = readSettings(file);

  if (settings.hooks !== undefined && (typeof settings.hooks !== "object" || Array.isArray(settings.hooks) || settings.hooks === null)) {
    throw new ApiError(`${file} 의 hooks 가 객체가 아니어서 건드리지 않았습니다.`);
  }
  const replaced = removeOurHooks(settings);
  const hooks = (settings.hooks ?? {}) as Record<string, unknown>;
  if (hooks.Stop !== undefined && !Array.isArray(hooks.Stop)) {
    throw new ApiError(`${file} 의 hooks.Stop 이 배열이 아니어서 건드리지 않았습니다.`);
  }
  const command = hookCommand();
  hooks.Stop = [...((hooks.Stop as HookGroup[] | undefined) ?? []), { hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_SEC }] }];
  settings.hooks = hooks;

  writeSettings(file, settings);
  const addedToExclude = await ensureIgnored(root);
  return { root, settingsFile: file, command, replaced, addedToExclude };
}

export interface UninstallResult {
  root: string;
  settingsFile: string;
  removed: number;
}

export async function uninstallHook(inputPath: string): Promise<UninstallResult> {
  const root = await requireRepo(inputPath);
  const file = path.join(root, SETTINGS_REL);
  if (!fs.existsSync(file)) return { root, settingsFile: file, removed: 0 };
  const settings = readSettings(file);
  const removed = removeOurHooks(settings);
  if (removed > 0) writeSettings(file, settings);
  return { root, settingsFile: file, removed };
}

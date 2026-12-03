import cors from "cors";
import express, { NextFunction, Request, Response } from "express";
import fs from "fs";
import path from "path";
import { ApiError, getChanges, getFileDiff, getRepoInfo } from "./git";
import { createRecord, getRecord, listRecords, runTestsOnly } from "./records";
import { getTestConfigStatus } from "./testRunner";

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const q = (req: Request, key: string) => (typeof req.query[key] === "string" ? (req.query[key] as string) : "");
const body = (req: Request): Record<string, unknown> =>
  req.body && typeof req.body === "object" && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {};
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** async 핸들러 래퍼: 결과는 JSON, 에러는 { error } 로 응답 */
const handle =
  (fn: (req: Request) => Promise<unknown>, okStatus = 200) =>
  async (req: Request, res: Response) => {
    try {
      res.status(okStatus).json(await fn(req));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 500;
      res.status(status).json({ error: e instanceof Error ? e.message : String(e) });
    }
  };

/**
 * 파일을 쓰거나 명령을 실행하는 POST 는 다른 사이트(브라우저)에서 호출하지 못하게 한다.
 * Origin 이 없거나(curl, CLI, 같은 출처 요청) localhost 계열일 때만 허용하고, JSON 본문만 받는다.
 */
function localOnly(req: Request, res: Response, next: NextFunction) {
  const origin = req.get("origin");
  if (origin) {
    let host = "";
    try {
      host = new URL(origin).hostname;
    } catch {
      /* 잘못된 Origin */
    }
    if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) {
      res.status(403).json({ error: `허용되지 않은 Origin 입니다: ${origin}` });
      return;
    }
  }
  if (!req.is("application/json")) {
    res.status(415).json({ error: "Content-Type: application/json 본문이 필요합니다." });
    return;
  }
  next();
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/repo", handle((req) => getRepoInfo(q(req, "path"))));
app.get("/api/changes", handle((req) => getChanges(q(req, "path"))));
app.get("/api/diff", handle((req) => getFileDiff(q(req, "path"), q(req, "file"), q(req, "xy"))));

// 작업 기록
app.post(
  "/api/records",
  localOnly,
  handle((req) => {
    const b = body(req);
    return createRecord({ path: str(b.path), title: b.title, reason: b.reason, runTests: b.runTests, source: b.source });
  }, 201),
);
app.get("/api/records", handle((req) => listRecords(q(req, "path"))));
app.get("/api/records/:id", handle((req) => getRecord(q(req, "path"), req.params.id)));

// 테스트 설정 확인 / 테스트만 실행
app.get("/api/tests/config", handle((req) => getTestConfigStatus(q(req, "path"))));
app.post(
  "/api/tests/run",
  localOnly,
  handle((req) => runTestsOnly(str(body(req).path))),
);

// 없는 API 는 HTML 이 아니라 JSON 404
app.use("/api", (req, res) => {
  res.status(404).json({ error: `없는 API 입니다: ${req.method} ${req.originalUrl}` });
});

// 프로덕션: 빌드된 대시보드(frontend/dist)를 같은 서버에서 정적 서빙. 없으면(개발 모드) API 만 제공
const FRONTEND_DIST = path.resolve(process.env.CODETRACER_FRONTEND_DIST ?? path.join(__dirname, "..", "..", "frontend", "dist"));
const INDEX_HTML = path.join(FRONTEND_DIST, "index.html");
const hasDashboard = fs.existsSync(INDEX_HTML);
if (hasDashboard) {
  app.use(express.static(FRONTEND_DIST, { index: "index.html" }));
  // 클라이언트 라우팅 대비: /api 가 아닌 GET 은 모두 index.html
  app.get("*", (_req, res) => res.sendFile(INDEX_HTML));
}

// 잘못된 JSON 본문 등 express 단계의 오류도 { error } 형식으로
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  void _next;
  const e = err as { status?: number; message?: string };
  res.status(typeof e.status === "number" ? e.status : 500).json({ error: e.message ?? String(err) });
});

const PORT = Number(process.env.PORT ?? 4000);
const HOST = process.env.HOST ?? "127.0.0.1"; // 로컬 파일 시스템을 읽는 API 이므로 기본은 localhost 에만 바인딩

app.listen(PORT, HOST, () => {
  console.log(`[CodeTracer] backend listening on http://${HOST}:${PORT}`);
  console.log(
    hasDashboard
      ? `[CodeTracer] dashboard: http://${HOST}:${PORT}/  (${FRONTEND_DIST})`
      : `[CodeTracer] frontend/dist 가 없어 API 만 제공합니다. 대시보드: npm run build 후 다시 시작하거나 npm run dev:frontend`,
  );
});

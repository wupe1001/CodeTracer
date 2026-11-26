import cors from "cors";
import express, { Request, Response } from "express";
import { ApiError, getChanges, getFileDiff, getRepoInfo } from "./git";

const app = express();
app.use(cors());

const q = (req: Request, key: string) => (typeof req.query[key] === "string" ? (req.query[key] as string) : "");

/** async 핸들러 래퍼: 결과는 JSON, 에러는 { error } 로 응답 */
const handle =
  (fn: (req: Request) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 500;
      res.status(status).json({ error: e instanceof Error ? e.message : String(e) });
    }
  };

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/repo", handle((req) => getRepoInfo(q(req, "path"))));
app.get("/api/changes", handle((req) => getChanges(q(req, "path"))));
app.get("/api/diff", handle((req) => getFileDiff(q(req, "path"), q(req, "file"), q(req, "xy"))));

const PORT = Number(process.env.PORT ?? 4000);
const HOST = process.env.HOST ?? "127.0.0.1"; // 로컬 파일 시스템을 읽는 API 이므로 기본은 localhost 에만 바인딩

app.listen(PORT, HOST, () => {
  console.log(`[CodeTracer] backend listening on http://${HOST}:${PORT}`);
});

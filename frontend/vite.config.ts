import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// /api 요청은 백엔드(기본 4000 포트)로 프록시
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": process.env.BACKEND_URL ?? "http://127.0.0.1:4000",
    },
  },
});

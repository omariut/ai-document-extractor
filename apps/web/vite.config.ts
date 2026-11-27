import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The browser always calls /api/*; here (dev) and nginx (prod) strip the prefix
// and forward to the API, so it is same-origin and needs no CORS.
export default defineConfig({
  plugins: [react()],
  preview: { port: 3000, strictPort: true },
  server: {
    port: 3000,
    strictPort: true,
    proxy: {
      "/api": {
        target: process.env.API_URL ?? "http://localhost:8000",
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
});

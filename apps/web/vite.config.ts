import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: { manifest: true },
  server: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: true,
    proxy: { "/api": { target: `http://127.0.0.1:${process.env.ATLAS_API_PORT ?? process.env.PORT ?? "4318"}`, changeOrigin: false } }
  }
});

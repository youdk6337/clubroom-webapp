import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate", // 새 배포가 있으면 자동으로 최신 버전으로 갱신
      includeAssets: ["favicon.ico", "apple-touch-icon.png"],
      manifest: {
        name: "관현악단 동아리방 예약",
        short_name: "동방예약",
        description: "관현악단 동아리방을 예약하고 캘린더·회원을 관리하는 앱",
        theme_color: "#6366f1",
        background_color: "#eef2ff",
        display: "standalone",
        orientation: "portrait",
        start_url: "/",
        scope: "/",
        icons: [
          {
            src: "pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "pwa-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // Firebase 실시간 데이터는 캐싱하지 않고, 정적 자산(JS/CSS/이미지)만 캐싱
        globPatterns: ["**/*.{js,css,html,ico,png,svg}"],
      },
    }),
  ],
});

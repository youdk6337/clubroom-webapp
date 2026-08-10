import React from "react";
import ReactDOM from "react-dom/client";
import ClubRoomScheduler from "./ClubRoomScheduler.jsx";
import "./index.css";
import { registerSW } from "virtual:pwa-register";

// 새 버전이 배포되면 감지 즉시 새로고침 → 다시 로그인하지 않아도 최신 버전으로 갱신됨
registerSW({
  immediate: true,
  onNeedRefresh() {
    window.location.reload();
  },
  onOfflineReady() {
    console.log("오프라인에서도 기본 화면을 쓸 수 있어요.");
  },
});

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ClubRoomScheduler />
  </React.StrictMode>
);

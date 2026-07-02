import React from "react";
import { createRoot } from "react-dom/client";
import ClubRoomScheduler from "./ClubRoomScheduler.jsx";
import "./index.css";

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <ClubRoomScheduler />
  </React.StrictMode>
);
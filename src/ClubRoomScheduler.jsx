import React, { useState, useMemo, useCallback, useEffect } from "react";
import { auth, db } from "./firebase";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut,
} from "firebase/auth";
import { ref, onValue, runTransaction, remove, push, set, update } from "firebase/database";
import {
  Calendar,
  Clock,
  User,
  Users,
  Bell,
  Home,
  ChevronLeft,
  ChevronRight,
  Plus,
  X,
  Check,
  Trash2,
  LogOut,
  Lock,
  Loader2,
  DoorOpen,
  CalendarDays,
  ClipboardList,
  Pencil,
} from "lucide-react";

// ============================================================
// 동아리방 예약 (ClubRoom Scheduler) — 웹앱 뼈대
// ------------------------------------------------------------
// 화면 흐름: 스플래시 → 로그인(닉네임+PIN) → 홈(하단 탭)
// 핵심 화면: [예약] 방 선택 + 날짜 이동 + 시간 슬롯 그리드
// ------------------------------------------------------------
// ※ 현재는 모두 React 상태(메모리)로 동작하는 목업입니다.
//   실제 연동 시 아래 [FIREBASE] 주석 위치를 Realtime Database
//   REST 호출(cloudGet / cloudPut / 트랜잭션)로 교체하면 됩니다.
// ============================================================

// ---------- 설정값 ----------
const APP_NAME = "동아리방 예약";
const APP_NAME_EN = "CLUBROOM";

// 예약 가능한 방 목록
const ROOMS = [
  { id: "room-a", name: "관현악단", short: "관", capacity: 8 },
  { id: "room-b", name: "파르벤", short: "파", capacity: 12 },
];

// 하루 시간 슬롯 (09:00 ~ 22:00, 1시간 단위)
const SLOTS = Array.from({ length: 13 }, (_, i) => {
  const start = 9 + i;
  return {
    id: `s-${start}`,
    label: `${String(start).padStart(2, "0")}:00 – ${String(start + 1).padStart(2, "0")}:00`,
    start,
  };
});

const PIN_MIN = 4;
const PIN_MAX = 12;
const isValidPin = (pin) => new RegExp(`^\\d{${PIN_MIN},${PIN_MAX}}$`).test(String(pin || ""));

// ---------- 캘린더 일정 종류 ----------
// event(행사)·exam(시험)은 편집 가능, reservation(예약)은 읽기 전용.
// Tailwind가 스캔하도록 클래스명은 전체 문자열로 적어둡니다.
const CAL_TYPES = {
  event: {
    label: "관현악단 행사",
    dot: "bg-violet-500",
    chipBg: "bg-violet-50",
    chipText: "text-violet-700",
    chipRing: "ring-violet-200",
    btn: "bg-violet-600",
  },
  exam: {
    label: "시험 일정",
    dot: "bg-rose-500",
    chipBg: "bg-rose-50",
    chipText: "text-rose-700",
    chipRing: "ring-rose-200",
    btn: "bg-rose-600",
  },
  reservation: {
    label: "예약",
    dot: "bg-emerald-500",
    chipBg: "bg-emerald-50",
    chipText: "text-emerald-700",
    chipRing: "ring-emerald-200",
    btn: "bg-emerald-600",
  },
};
const EXAM_GRADES = ["1학년", "2학년", "3학년", "전체"];

// ---------- Firebase 인증 헬퍼 ----------
// 닉네임을 그대로 이메일로 쓸 수 없으므로, 닉네임을 해시해
// 가짜 이메일(u-{해시}@users.clubroom.app)을 만들고 PIN을 비밀번호로 씁니다.
const hashNickname = (nickname) => {
  const normalized = String(nickname || "").trim().normalize("NFKC");
  let hash = 2166136261;
  for (const ch of Array.from(normalized)) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};
const emailForNickname = (nickname) => `u-${hashNickname(nickname)}@users.clubroom.app`;
const passwordFromPin = (pin) => `ClubRoom_PIN_v1:${pin}`;

// 가입을 먼저 시도하고, 이미 있는 계정이면 로그인으로 넘어갑니다.
// (이메일 열거 보호가 켜진 프로젝트에서도 안전하게 동작하는 순서)
async function authenticate(nickname, pin) {
  const email = emailForNickname(nickname);
  const password = passwordFromPin(pin);
  try {
    return await createUserWithEmailAndPassword(auth, email, password);
  } catch (e) {
    if (e.code === "auth/email-already-in-use") {
      try {
        return await signInWithEmailAndPassword(auth, email, password);
      } catch (signInErr) {
        if (signInErr.code === "auth/wrong-password" || signInErr.code === "auth/invalid-credential")
          throw new Error("이미 쓰는 닉네임인데 비밀번호가 달라요.");
        throw signInErr;
      }
    }
    if (e.code === "auth/weak-password") throw new Error("비밀번호가 너무 짧아요.");
    throw e;
  }
}

// ---------- 날짜 유틸 ----------
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const toDateKey = (date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};
const addDays = (date, n) => {
  const next = new Date(date);
  next.setDate(next.getDate() + n);
  return next;
};
const formatHeaderDate = (date) =>
  `${date.getMonth() + 1}월 ${date.getDate()}일 (${WEEKDAYS[date.getDay()]})`;
const isSameDay = (a, b) => toDateKey(a) === toDateKey(b);

// ---------- 예약 오픈 규칙 ----------
// 한 주(월~일)의 예약은 "그 전주 일요일 오전 11시"에 한꺼번에 열린다.
// 즉, 매주 일요일 오전 11시에 바로 다음 월~일 한 주가 오픈된다.
const BOOKING_OPEN_HOUR = 11;

// 날짜가 속한 주의 월요일 0시
function getWeekStart(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay(); // 0=일, 1=월 ... 6=토
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diffToMonday);
  return d;
}
// 날짜가 속한 주의 일요일 (월요일 + 6일)
function getWeekEnd(date) {
  const end = getWeekStart(date);
  end.setDate(end.getDate() + 6);
  return end;
}
// 그 주의 예약이 열리는 시각 = 직전 일요일(= 그 주 월요일 - 1일) 오전 11시
function getBookingOpenTime(date) {
  const open = getWeekStart(date);
  open.setDate(open.getDate() - 1);
  open.setHours(BOOKING_OPEN_HOUR, 0, 0, 0);
  return open;
}
function isBookingOpen(date, now) {
  return now.getTime() >= getBookingOpenTime(date).getTime();
}
// "3일 14시간 후" 같은 남은 시간 문구
function formatCountdown(target, now) {
  const ms = target.getTime() - now.getTime();
  if (ms <= 0) return null;
  const totalMin = Math.floor(ms / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}일 ${hours}시간 후`;
  if (hours > 0) return `${hours}시간 ${mins}분 후`;
  return `${mins}분 후`;
}
const mdLabel = (date) => `${date.getMonth() + 1}월 ${date.getDate()}일`;

// 달력 한 달 그리드: 그 달이 포함된 주 단위로 일요일~토요일 칸을 모두 채움
function buildMonthGrid(monthDate) {
  const first = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1);
  const start = new Date(first);
  start.setDate(first.getDate() - first.getDay()); // 그 주 일요일부터
  const weeks = [];
  const cursor = new Date(start);
  for (let w = 0; w < 6; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      week.push(new Date(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(week);
    // 다음 주 시작이 이미 다음 달이고 한 주를 다 채웠으면 종료(5주짜리 달 대응)
    if (cursor.getMonth() !== monthDate.getMonth() && w >= 4) break;
  }
  return weeks;
}

// ============================================================
// 화면 1: 스플래시
// ============================================================
function SplashScreen({ onNext }) {
  const [visible, setVisible] = useState(false);

  React.useEffect(() => {
    const a = setTimeout(() => setVisible(true), 80);
    const b = setTimeout(() => onNext(), 1900);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, [onNext]);

  return (
    <div
      className="absolute inset-0 flex flex-col items-center justify-center"
      style={{ background: "linear-gradient(150deg, #1e1b4b 0%, #312e81 55%, #4c1d95 100%)" }}
    >
      <div
        className="flex flex-col items-center gap-5 transition-all duration-700"
        style={{
          opacity: visible ? 1 : 0,
          transform: visible ? "translateY(0)" : "translateY(20px)",
        }}
      >
        <div className="w-20 h-20 rounded-3xl bg-white/10 backdrop-blur flex items-center justify-center ring-1 ring-white/20">
          <DoorOpen size={40} className="text-indigo-200" />
        </div>
        <div className="text-center">
          <h1 className="text-3xl font-black text-white tracking-tight">{APP_NAME}</h1>
          <p className="text-indigo-300 text-xs mt-2 font-semibold tracking-[0.3em]">{APP_NAME_EN}</p>
        </div>
      </div>
      <div className="absolute bottom-16 w-36 h-1 rounded-full overflow-hidden bg-white/15">
        <div
          className="h-full rounded-full bg-indigo-400"
          style={{ width: visible ? "100%" : "0%", transition: "width 1.7s ease-in-out" }}
        />
      </div>
    </div>
  );
}

// ============================================================
// 화면 2: 로그인 (닉네임 + 숫자 PIN)
// ============================================================
function LoginScreen({ onLogin }) {
  const [nickname, setNickname] = useState("");
  const [pin, setPin] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const canSubmit = nickname.trim() && isValidPin(pin) && !submitting;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError("");
    try {
      await authenticate(nickname.trim(), pin);
      // 로그인 성공 시 onAuthStateChanged가 화면을 home으로 바꿉니다.
      onLogin(nickname.trim());
    } catch (e) {
      setError(e.message || "로그인에 실패했어요. 잠시 후 다시 시도해주세요.");
      setSubmitting(false);
    }
  };

  return (
    <div
      className="absolute inset-0 flex flex-col justify-center px-8"
      style={{ background: "linear-gradient(160deg, #f8faff 0%, #eef2ff 100%)" }}
    >
      <div className="flex flex-col items-center gap-3 mb-10">
        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center shadow-lg"
          style={{ background: "linear-gradient(135deg, #6366f1, #8b5cf6)" }}
        >
          <DoorOpen size={28} className="text-white" />
        </div>
        <div className="text-center">
          <h2 className="text-xl font-bold text-slate-800">{APP_NAME}</h2>
          <p className="text-sm text-slate-500 mt-1">닉네임과 숫자 비밀번호로 시작하세요</p>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-indigo-400 transition">
          <User size={18} className="text-slate-400 shrink-0" />
          <input
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder="닉네임"
            maxLength={16}
            className="flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm"
          />
        </div>
        <div className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-indigo-400 transition">
          <Lock size={18} className="text-slate-400 shrink-0" />
          <input
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
            placeholder={`숫자 비밀번호 (${PIN_MIN}~${PIN_MAX}자리)`}
            inputMode="numeric"
            type="password"
            className="flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm tracking-widest"
          />
        </div>

        {error && <p className="text-xs text-rose-500 px-1">{error}</p>}

        <button
          onClick={handleSubmit}
          disabled={!canSubmit}
          className={`mt-2 flex items-center justify-center gap-2 rounded-2xl py-4 font-bold text-sm transition ${
            canSubmit
              ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200 active:scale-[0.98]"
              : "bg-slate-200 text-slate-400"
          }`}
        >
          {submitting ? <Loader2 size={18} className="animate-spin" /> : "시작하기"}
        </button>
        <p className="text-center text-xs text-slate-400 mt-1">
          처음 입력한 닉네임으로 자동 가입됩니다
        </p>
      </div>
    </div>
  );
}

// ============================================================
// [탭 1] 예약 — 방 선택 + 날짜 이동 + 시간 슬롯 그리드
// ============================================================
function ReserveSlots({ nickname, reservations, onReserve, onCancel, date, setDate, onBack }) {
  const [roomId, setRoomId] = useState(ROOMS[0].id);
  const [pendingSlot, setPendingSlot] = useState(null); // 예약 확인 모달용
  const [pendingCancel, setPendingCancel] = useState(null); // 취소 확인 모달용
  const [now, setNow] = useState(() => new Date());

  // 1분마다 현재 시각 갱신 → 오픈 카운트다운/지난 시간 자동 반영
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(id);
  }, []);

  const todayStart = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const maxDate = useMemo(() => addDays(todayStart, 35), [todayStart]); // 최대 약 5주 앞까지 탐색

  const dateKey = toDateKey(date);
  const room = ROOMS.find((r) => r.id === roomId);
  const dayMap = reservations?.[roomId]?.[dateKey] || {};

  // 보고 있는 날짜가 속한 주의 오픈 정보
  const weekOpen = isBookingOpen(date, now);
  const openTime = getBookingOpenTime(date);
  const countdown = formatCountdown(openTime, now);
  const weekStart = getWeekStart(date);
  const weekEnd = getWeekEnd(date);

  const canGoPrev = dateKey > toDateKey(todayStart);
  const canGoNext = dateKey < toDateKey(maxDate);

  // 슬롯 하나의 상태 판정: mine / taken / past / locked / available
  const getSlotState = (slot) => {
    const res = dayMap[slot.id];
    if (res) return res.owner === nickname ? "mine" : "taken";
    const slotStart = new Date(date);
    slotStart.setHours(slot.start, 0, 0, 0);
    if (slotStart.getTime() <= now.getTime()) return "past";
    if (!weekOpen) return "locked";
    return "available";
  };

  const confirmReserve = () => {
    if (!pendingSlot) return;
    onReserve(roomId, dateKey, pendingSlot.id);
    setPendingSlot(null);
  };

  // 색·아이콘·글자를 함께 쓰는 범례 (색만으로 구분하지 않도록)
  const LEGEND = [
    { label: "예약 가능", swatch: "bg-white ring-1 ring-slate-300" },
    { label: "내 예약", swatch: "bg-indigo-600" },
    { label: "예약 마감", swatch: "bg-slate-300" },
    { label: "오픈 예정", swatch: "bg-amber-300" },
  ];

  return (
    <div className="flex flex-col h-full">
      {/* 방 선택 — 크고 넓은 2칸 버튼 */}
      <div className="px-4 pt-4 pb-2 shrink-0">
        <div className="grid grid-cols-2 gap-2.5" role="tablist" aria-label="동아리방 선택">
          {ROOMS.map((r) => {
            const active = r.id === roomId;
            return (
              <button
                key={r.id}
                role="tab"
                aria-selected={active}
                onClick={() => setRoomId(r.id)}
                className={`flex items-center justify-center gap-2 rounded-2xl py-4 text-base font-black transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 active:scale-[0.99] ${
                  active
                    ? "bg-indigo-600 text-white shadow-md shadow-indigo-200"
                    : "bg-white text-slate-700 ring-1 ring-slate-200"
                }`}
              >
                <span
                  className={`w-7 h-7 rounded-lg flex items-center justify-center text-sm font-black ${
                    active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {r.short}
                </span>
                {r.name}
              </button>
            );
          })}
        </div>
      </div>

      {/* 날짜 이동 */}
      <div className="px-4 pb-2 shrink-0">
        <div className="flex items-center justify-between bg-white rounded-2xl px-2 py-2 ring-1 ring-slate-200">
          <button
            onClick={() => canGoPrev && setDate((d) => addDays(d, -1))}
            disabled={!canGoPrev}
            aria-label="이전 날짜"
            className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 enabled:hover:bg-slate-100 disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <ChevronLeft size={20} />
          </button>
          <div className="flex flex-col items-center">
            <div className="flex items-center gap-2">
              <Calendar size={16} className="text-indigo-500" />
              <span className="text-base font-bold text-slate-800">{formatHeaderDate(date)}</span>
              {isSameDay(date, now) && (
                <span className="text-[11px] font-bold text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded-md">
                  오늘
                </span>
              )}
            </div>
            <span className="text-[11px] text-slate-400 mt-0.5">
              이 주: {mdLabel(weekStart)} ~ {mdLabel(weekEnd)}
            </span>
          </div>
          <button
            onClick={() => canGoNext && setDate((d) => addDays(d, 1))}
            disabled={!canGoNext}
            aria-label="다음 날짜"
            className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 enabled:hover:bg-slate-100 disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <ChevronRight size={20} />
          </button>
        </div>
      </div>

      {/* 오픈 상태 배너 */}
      <div className="px-4 pb-2 shrink-0">
        {weekOpen ? (
          <div
            className="flex items-center gap-2.5 rounded-2xl px-4 py-3 bg-emerald-50 ring-1 ring-emerald-200"
            role="status"
          >
            <Check size={18} className="text-emerald-600 shrink-0" />
            <p className="text-sm font-bold text-emerald-800">예약이 열려 있어요</p>
          </div>
        ) : (
          <div
            className="flex items-start gap-2.5 rounded-2xl px-4 py-3 bg-amber-50 ring-1 ring-amber-200"
            role="status"
          >
            <Lock size={18} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-amber-800">아직 예약 전이에요</p>
              <p className="text-xs text-amber-700 mt-0.5">
                {mdLabel(openTime)} (일) 오전 11시 오픈
                {countdown && <span className="font-bold"> · {countdown}</span>}
              </p>
            </div>
          </div>
        )}
        <p className="text-[11px] text-slate-400 mt-1.5 px-1">
          예약은 매주 일요일 오전 11시에 다음 한 주(월~일)가 함께 열려요.
        </p>
      </div>

      {/* 범례 */}
      <div className="px-4 pb-2 shrink-0">
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {LEGEND.map((item) => (
            <div key={item.label} className="flex items-center gap-1.5">
              <span className={`w-3 h-3 rounded-full ${item.swatch}`} aria-hidden="true" />
              <span className="text-[11px] font-semibold text-slate-500">{item.label}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 슬롯 그리드 */}
      <div className="flex-1 overflow-y-auto px-4 pb-4">
        <div className="flex flex-col gap-2">
          {SLOTS.map((slot) => {
            const state = getSlotState(slot);
            const res = dayMap[slot.id];
            const tappable = state === "available" || state === "mine";

            const styleByState = {
              available: "bg-white ring-1 ring-slate-300 enabled:hover:ring-indigo-400 enabled:hover:bg-indigo-50/40",
              mine: "bg-indigo-600 ring-1 ring-indigo-600 shadow-md shadow-indigo-200",
              taken: "bg-slate-100 ring-1 ring-slate-200",
              locked: "bg-amber-50 ring-1 ring-amber-200",
              past: "bg-slate-50 ring-1 ring-slate-100",
            }[state];

            const timeColor = {
              available: "text-slate-800",
              mine: "text-white",
              taken: "text-slate-500",
              locked: "text-amber-800",
              past: "text-slate-400",
            }[state];

            const ariaLabel = `${slot.start}시부터 ${slot.start + 1}시, ${
              { available: "예약 가능", mine: "내 예약, 누르면 취소", taken: `예약 마감, ${res?.owner}`, locked: "오픈 예정", past: "지난 시간" }[state]
            }`;

            return (
              <button
                key={slot.id}
                onClick={() => {
                  if (state === "available") setPendingSlot(slot);
                  else if (state === "mine") setPendingCancel(slot);
                }}
                disabled={!tappable}
                aria-label={ariaLabel}
                className={`flex items-center justify-between rounded-2xl px-4 py-4 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 enabled:active:scale-[0.99] ${styleByState}`}
              >
                <div className="flex items-center gap-3">
                  {state === "locked" ? (
                    <Lock size={17} className="text-amber-500 shrink-0" />
                  ) : (
                    <Clock
                      size={17}
                      className={`shrink-0 ${
                        state === "mine"
                          ? "text-indigo-200"
                          : state === "available"
                          ? "text-indigo-500"
                          : "text-slate-400"
                      }`}
                    />
                  )}
                  <span className={`text-[15px] font-bold ${timeColor}`}>{slot.label}</span>
                </div>

                {/* 우측 상태 표시: 색에 더해 글자/아이콘으로도 명시 */}
                {state === "mine" ? (
                  <span className="flex items-center gap-1 text-xs font-bold text-white">
                    내 예약 <Trash2 size={14} />
                  </span>
                ) : state === "taken" ? (
                  <span className="flex items-center gap-1.5 text-xs font-bold text-slate-500">
                    <span className="text-base leading-none">{res.avatar || "🧑‍💻"}</span>
                    {res.owner}
                  </span>
                ) : state === "available" ? (
                  <span className="flex items-center gap-1 text-xs font-bold text-indigo-600">
                    예약 <Plus size={14} />
                  </span>
                ) : state === "locked" ? (
                  <span className="text-xs font-bold text-amber-600">오픈 예정</span>
                ) : (
                  <span className="text-xs font-bold text-slate-400">지난 시간</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 예약 확인 모달 */}
      {pendingSlot && (
        <div
          className="absolute inset-0 z-20 flex items-end justify-center bg-black/40"
          role="dialog"
          aria-modal="true"
          aria-label="예약 확인"
          onClick={() => setPendingSlot(null)}
        >
          <div
            className="w-full bg-white rounded-t-3xl px-6 pt-6 pb-8 animate-[slideUp_.2s_ease]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />
            <h3 className="text-lg font-bold text-slate-800">이 시간에 예약할까요?</h3>
            <div className="mt-4 flex flex-col gap-2 bg-slate-50 rounded-2xl p-4 text-sm">
              <Row label="동아리방" value={room?.name} />
              <Row label="날짜" value={formatHeaderDate(date)} />
              <Row label="시간" value={pendingSlot.label} />
            </div>
            <div className="mt-5 flex gap-3">
              <button
                onClick={() => setPendingSlot(null)}
                className="flex-1 py-4 rounded-2xl bg-slate-100 text-slate-700 font-bold text-sm active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
              >
                닫기
              </button>
              <button
                onClick={confirmReserve}
                className="flex-1 py-4 rounded-2xl bg-indigo-600 text-white font-bold text-sm shadow-lg shadow-indigo-200 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
              >
                예약하기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 취소 확인창 */}
      <ConfirmSheet
        open={!!pendingCancel}
        title="이 예약을 취소할까요?"
        desc={
          pendingCancel
            ? `${room?.name} · ${formatHeaderDate(date)} · ${pendingCancel.label}`
            : ""
        }
        confirmLabel="예약 취소"
        onConfirm={() => {
          onCancel(roomId, dateKey, pendingCancel.id);
          setPendingCancel(null);
        }}
        onClose={() => setPendingCancel(null)}
      />
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex justify-between">
      <span className="text-slate-400">{label}</span>
      <span className="font-semibold text-slate-700">{value}</span>
    </div>
  );
}

// 하단에서 올라오는 확인창 (예약 취소 등 되돌릴 수 없는 동작 확인용)
function ConfirmSheet({ open, title, desc, confirmLabel = "확인", onConfirm, onClose }) {
  if (!open) return null;
  return (
    <div
      className="absolute inset-0 z-30 flex items-end justify-center bg-black/40"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="w-full bg-white rounded-t-3xl px-6 pt-6 pb-8 animate-[slideUp_.2s_ease]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />
        <h3 className="text-lg font-bold text-slate-800">{title}</h3>
        {desc && <p className="text-sm text-slate-500 mt-2">{desc}</p>}
        <div className="mt-5 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 py-4 rounded-2xl bg-slate-100 text-slate-700 font-bold text-sm active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            닫기
          </button>
          <button
            onClick={onConfirm}
            className="flex-1 py-4 rounded-2xl bg-rose-600 text-white font-bold text-sm shadow-lg shadow-rose-200 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// [탭 2] 내 예약 — 내가 잡은 예약 모아보기
// ============================================================
function MyReservationsTab({ nickname, reservations, onCancel }) {
  const [pendingCancel, setPendingCancel] = useState(null); // 취소 확인 모달용

  // reservations 트리를 평탄화해서 내 예약만 추출
  const myList = useMemo(() => {
    const out = [];
    Object.entries(reservations || {}).forEach(([roomId, byDate]) => {
      Object.entries(byDate).forEach(([dateKey, bySlot]) => {
        Object.entries(bySlot).forEach(([slotId, res]) => {
          if (res.owner === nickname) {
            const room = ROOMS.find((r) => r.id === roomId);
            const slot = SLOTS.find((s) => s.id === slotId);
            out.push({ roomId, dateKey, slotId, roomName: room?.name, slotLabel: slot?.label });
          }
        });
      });
    });
    return out.sort((a, b) => (a.dateKey + a.slotId).localeCompare(b.dateKey + b.slotId));
  }, [reservations, nickname]);

  if (myList.length === 0) {
    return (
      <EmptyState
        icon={<Calendar size={28} className="text-slate-300" />}
        title="아직 예약이 없어요"
        desc="예약하기에서 빈 시간을 눌러 동아리방을 잡아보세요."
      />
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-4">
      <div className="flex flex-col gap-2.5">
        {myList.map((item) => (
          <div
            key={`${item.roomId}-${item.dateKey}-${item.slotId}`}
            className="flex items-center justify-between bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200"
          >
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold text-slate-800">{item.roomName}</span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {item.dateKey.slice(5).replace("-", "월 ")}일 · {item.slotLabel}
              </p>
            </div>
            <button
              onClick={() => setPendingCancel(item)}
              className="flex items-center gap-1 text-xs font-bold text-rose-500 bg-rose-50 px-3 py-2 rounded-xl active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              <Trash2 size={13} /> 취소
            </button>
          </div>
        ))}
      </div>

      {/* 취소 확인창 */}
      <ConfirmSheet
        open={!!pendingCancel}
        title="이 예약을 취소할까요?"
        desc={
          pendingCancel
            ? `${pendingCancel.roomName} · ${pendingCancel.dateKey.slice(5).replace("-", "월 ")}일 · ${pendingCancel.slotLabel}`
            : ""
        }
        confirmLabel="예약 취소"
        onConfirm={() => {
          onCancel(pendingCancel.roomId, pendingCancel.dateKey, pendingCancel.slotId);
          setPendingCancel(null);
        }}
        onClose={() => setPendingCancel(null)}
      />
    </div>
  );
}

// ============================================================
// [탭 3] 알림 — 예약 리마인더/공지 (목업)
// ============================================================
function NotificationsTab() {
  return (
    <EmptyState
      icon={<Bell size={28} className="text-slate-300" />}
      title="새 알림이 없어요"
      desc="예약 시작 10분 전 리마인더가 여기에 표시됩니다."
    />
  );
}

// ============================================================
// [탭 4] 내 정보 — 프로필 + 로그아웃
// ============================================================
function ProfileTab({ nickname, onLogout }) {
  return (
    <div className="flex-1 overflow-y-auto px-4 py-6">
      <div className="flex flex-col items-center gap-3">
        <div className="w-20 h-20 rounded-3xl bg-indigo-100 flex items-center justify-center text-4xl">
          🧑‍💻
        </div>
        <p className="text-lg font-bold text-slate-800">{nickname}</p>
      </div>

      <div className="mt-8 flex flex-col gap-2">
        <ProfileRow icon={<User size={16} />} label="프로필 수정" />
        <ProfileRow icon={<Bell size={16} />} label="알림 설정" />
        <button
          onClick={onLogout}
          className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 text-rose-500 active:scale-[0.99] transition"
        >
          <LogOut size={16} />
          <span className="text-sm font-semibold">로그아웃</span>
        </button>
      </div>
    </div>
  );
}

function ProfileRow({ icon, label }) {
  return (
    <button className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 text-slate-700 active:scale-[0.99] transition">
      <span className="text-slate-400">{icon}</span>
      <span className="text-sm font-semibold">{label}</span>
      <ChevronRight size={16} className="ml-auto text-slate-300" />
    </button>
  );
}

// ---------- 공통: 빈 상태 ----------
function EmptyState({ icon, title, desc }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center px-10 text-center gap-3">
      <div className="w-16 h-16 rounded-3xl bg-slate-100 flex items-center justify-center">{icon}</div>
      <p className="text-sm font-bold text-slate-700">{title}</p>
      <p className="text-xs text-slate-400 leading-relaxed">{desc}</p>
    </div>
  );
}

// ============================================================
// 로그인 후 첫 화면: 메뉴 (예약하기 / 예약 확인하기)
// ============================================================
function MenuScreen({ nickname, onReserve, onCheck, onCalendar, onNoti, onProfile }) {
  return (
    <div className="flex-1 overflow-y-auto px-5 py-6">
      <div className="mb-7">
        <p className="text-sm text-slate-500">반가워요</p>
        <h2 className="text-2xl font-black text-slate-800 mt-0.5">{nickname}님 👋</h2>
        <p className="text-sm text-slate-500 mt-2">무엇을 하시겠어요?</p>
      </div>

      <div className="flex flex-col gap-3">
        {/* 예약하기 */}
        <button
          onClick={onReserve}
          className="flex items-center gap-4 rounded-3xl p-5 text-left text-white shadow-lg shadow-indigo-200 active:scale-[0.99] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
          style={{ background: "linear-gradient(135deg, #6366f1, #7c3aed)" }}
        >
          <div className="w-14 h-14 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
            <DoorOpen size={28} />
          </div>
          <div>
            <p className="text-lg font-black">예약하기</p>
            <p className="text-sm text-indigo-100 mt-0.5">요일을 고르고 빈 시간을 잡아요</p>
          </div>
        </button>

        {/* 예약 확인하기 */}
        <button
          onClick={onCheck}
          className="flex items-center gap-4 rounded-3xl p-5 text-left bg-white ring-1 ring-slate-200 active:scale-[0.99] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
        >
          <div className="w-14 h-14 rounded-2xl bg-indigo-50 flex items-center justify-center shrink-0">
            <ClipboardList size={26} className="text-indigo-600" />
          </div>
          <div>
            <p className="text-lg font-black text-slate-800">예약 확인하기</p>
            <p className="text-sm text-slate-500 mt-0.5">내가 잡은 예약을 보고 취소해요</p>
          </div>
        </button>

        {/* 캘린더 보기 */}
        <button
          onClick={onCalendar}
          className="flex items-center gap-4 rounded-3xl p-5 text-left bg-white ring-1 ring-slate-200 active:scale-[0.99] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
        >
          <div className="w-14 h-14 rounded-2xl bg-violet-50 flex items-center justify-center shrink-0">
            <CalendarDays size={26} className="text-violet-600" />
          </div>
          <div>
            <p className="text-lg font-black text-slate-800">캘린더 보기</p>
            <p className="text-sm text-slate-500 mt-0.5">행사·시험·예약을 한눈에 봐요</p>
          </div>
        </button>
      </div>

      {/* 보조 메뉴 */}
      <div className="grid grid-cols-2 gap-3 mt-3">
        <button
          onClick={onNoti}
          className="flex items-center gap-2.5 rounded-2xl p-4 bg-white ring-1 ring-slate-200 active:scale-[0.99] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <Bell size={18} className="text-slate-500" />
          <span className="text-sm font-bold text-slate-700">알림</span>
        </button>
        <button
          onClick={onProfile}
          className="flex items-center gap-2.5 rounded-2xl p-4 bg-white ring-1 ring-slate-200 active:scale-[0.99] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        >
          <User size={18} className="text-slate-500" />
          <span className="text-sm font-bold text-slate-700">내 정보</span>
        </button>
      </div>
    </div>
  );
}

// ============================================================
// 예약하기 1단계: 요일 선택 캘린더 (그 주의 월~일)
// ============================================================
function WeekDayPicker({ nickname, reservations, onPickDay }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(id);
  }, []);

  const todayStart = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const maxDate = useMemo(() => addDays(todayStart, 35), [todayStart]);

  // 보고 있는 주의 시작(월요일)
  const [weekStart, setWeekStart] = useState(() => getWeekStart(new Date()));
  const weekEnd = addDays(weekStart, 6);
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)),
    [weekStart]
  );

  // 주 단위 이동 한계
  const canPrevWeek = toDateKey(weekStart) > toDateKey(getWeekStart(todayStart));
  const canNextWeek = toDateKey(weekStart) < toDateKey(getWeekStart(maxDate));

  const weekOpen = isBookingOpen(weekStart, now);
  const openTime = getBookingOpenTime(weekStart);
  const countdown = formatCountdown(openTime, now);

  // 하루의 상태: past(이미 지남) / today / open(예약 가능) / locked(오픈 전)
  const dayState = (d) => {
    if (toDateKey(d) < toDateKey(todayStart)) return "past";
    if (!isBookingOpen(d, now)) return "locked";
    if (toDateKey(d) === toDateKey(todayStart)) return "today";
    return "open";
  };

  // 해당 날짜의 모든 방 예약을 시간순으로 모음
  const dayReservations = (d) => {
    const key = toDateKey(d);
    const out = [];
    ROOMS.forEach((room) => {
      const map = reservations?.[room.id]?.[key];
      if (!map) return;
      Object.entries(map).forEach(([slotId, res]) => {
        const slot = SLOTS.find((s) => s.id === slotId);
        if (!slot) return;
        out.push({
          key: `${room.id}-${slotId}`,
          roomShort: room.short,
          start: slot.start,
          owner: res.owner,
          mine: res.owner === nickname,
        });
      });
    });
    return out.sort((a, b) => a.start - b.start);
  };

  return (
    <div className="flex flex-col h-full">
      {/* 주 이동 */}
      <div className="px-4 pt-4 pb-2 shrink-0">
        <div className="flex items-center justify-between bg-white rounded-2xl px-2 py-2 ring-1 ring-slate-200">
          <button
            onClick={() => canPrevWeek && setWeekStart((w) => addDays(w, -7))}
            disabled={!canPrevWeek}
            aria-label="이전 주"
            className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 enabled:hover:bg-slate-100 disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <ChevronLeft size={20} />
          </button>
          <div className="text-center">
            <p className="text-base font-bold text-slate-800">
              {mdLabel(weekStart)} ~ {mdLabel(weekEnd)}
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5">예약할 요일을 골라주세요</p>
          </div>
          <button
            onClick={() => canNextWeek && setWeekStart((w) => addDays(w, 7))}
            disabled={!canNextWeek}
            aria-label="다음 주"
            className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 enabled:hover:bg-slate-100 disabled:opacity-30 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <ChevronRight size={20} />
          </button>
        </div>
      </div>

      {/* 오픈 상태 배너 */}
      <div className="px-4 pb-2 shrink-0">
        {weekOpen ? (
          <div className="flex items-center gap-2.5 rounded-2xl px-4 py-3 bg-emerald-50 ring-1 ring-emerald-200" role="status">
            <Check size={18} className="text-emerald-600 shrink-0" />
            <p className="text-sm font-bold text-emerald-800">이 주는 예약이 열려 있어요</p>
          </div>
        ) : (
          <div className="flex items-start gap-2.5 rounded-2xl px-4 py-3 bg-amber-50 ring-1 ring-amber-200" role="status">
            <Lock size={18} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-amber-800">아직 예약 전이에요</p>
              <p className="text-xs text-amber-700 mt-0.5">
                {mdLabel(openTime)} (일) 오전 11시 오픈
                {countdown && <span className="font-bold"> · {countdown}</span>}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* 요일 목록 (월~일, 세로 정렬) + 그날 예약 내역 */}
      <div className="flex-1 overflow-y-auto px-4 pb-4">
        <div className="flex flex-col gap-2">
          {days.map((d) => {
            const state = dayState(d);
            const tappable = state !== "past"; // 지난 날만 막고, 오픈 전 주도 들어가서 볼 수 있게
            const dayRes = dayReservations(d);
            const isWeekend = d.getDay() === 0 || d.getDay() === 6;

            // 왼쪽 날짜 배지 색
            const badgeStyle = {
              today: "bg-indigo-600 text-white",
              open: "bg-slate-100 text-slate-700",
              locked: "bg-amber-100 text-amber-700",
              past: "bg-slate-50 text-slate-300",
            }[state];

            const MAX_CHIPS = 4;
            const shown = dayRes.slice(0, MAX_CHIPS);
            const extra = dayRes.length - shown.length;

            return (
              <button
                key={toDateKey(d)}
                onClick={() => tappable && onPickDay(d)}
                disabled={!tappable}
                aria-label={`${mdLabel(d)} ${WEEKDAYS[d.getDay()]}요일, ${
                  { today: "오늘", open: "예약 가능", locked: "오픈 예정", past: "지난 날" }[state]
                }, 예약 ${dayRes.length}건`}
                className={`w-full flex items-center gap-3 rounded-2xl p-2.5 text-left ring-1 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 enabled:active:scale-[0.99] ${
                  state === "today"
                    ? "bg-white ring-indigo-300"
                    : state === "locked"
                    ? "bg-amber-50/40 ring-amber-200"
                    : state === "past"
                    ? "bg-slate-50 ring-slate-100"
                    : "bg-white ring-slate-200 enabled:hover:ring-indigo-300"
                }`}
              >
                {/* 날짜 배지 */}
                <div className={`shrink-0 w-14 h-14 rounded-2xl flex flex-col items-center justify-center ${badgeStyle}`}>
                  <span
                    className={`text-[11px] font-bold ${
                      state === "today"
                        ? "text-indigo-100"
                        : state === "past"
                        ? "text-slate-300"
                        : isWeekend
                        ? "text-rose-500"
                        : "text-slate-400"
                    }`}
                  >
                    {WEEKDAYS[d.getDay()]}
                  </span>
                  <span className="text-xl font-black leading-none mt-0.5">{d.getDate()}</span>
                </div>

                {/* 예약 내역 미리보기 */}
                <div className="flex-1 min-w-0">
                  {state === "locked" && dayRes.length === 0 ? (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-600">
                      <Lock size={12} /> 오픈 예정
                    </span>
                  ) : dayRes.length === 0 ? (
                    <span className="text-xs text-slate-400">예약 없음 · 비어 있어요</span>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {shown.map((r) => (
                        <span
                          key={r.key}
                          className={`inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-semibold ${
                            r.mine
                              ? "bg-indigo-100 text-indigo-700"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          <span className="font-black opacity-70">{r.roomShort}</span>
                          {r.start}시
                          <span className="opacity-80">· {r.owner}</span>
                        </span>
                      ))}
                      {extra > 0 && (
                        <span className="inline-flex items-center rounded-lg px-1.5 py-1 text-[11px] font-bold text-slate-400 bg-slate-50">
                          +{extra}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* 진입 화살표 */}
                {tappable && <ChevronRight size={18} className="shrink-0 text-slate-300" />}
              </button>
            );
          })}
        </div>

        <p className="text-[11px] text-slate-400 mt-4 px-1 leading-relaxed">
          요일을 누르면 그날의 시간표로 들어가요. 옆 칸은 이미 잡힌 예약(방·시간·이름)이고,
          칩 앞의 관·파는 각각 관현악단·파르벤이에요. 예약은 매주 일요일 오전 11시에 다음 한 주가 함께 열려요.
        </p>
      </div>
    </div>
  );
}

// ============================================================
// 캘린더 보기: 행사·시험·예약을 월간 캘린더에 표시
// ============================================================
const EVENT_TYPES = {
  event: { label: "행사", color: "bg-violet-500", text: "text-violet-700", bg: "bg-violet-50", ring: "ring-violet-200" },
  exam:  { label: "시험", color: "bg-amber-500",  text: "text-amber-700",  bg: "bg-amber-50",  ring: "ring-amber-200" },
  reservation: { label: "예약", color: "bg-indigo-500", text: "text-indigo-700", bg: "bg-indigo-50", ring: "ring-indigo-200" },
};

function CalendarView({ nickname, reservations, calendarEvents, onSaveEvent, onDeleteEvent }) {
  const [viewDate, setViewDate] = useState(() => new Date()); // 현재 보고 있는 달
  const [selectedDay, setSelectedDay] = useState(null); // 팝업용 선택 날짜
  const [editing, setEditing] = useState(false);
  const [editItem, setEditItem] = useState(null); // 수정 중인 항목
  const [adding, setAdding] = useState(false);

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();

  // 달의 첫날, 마지막날
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const startPad = (firstDay.getDay() + 6) % 7; // 월요일 시작 기준 빈칸
  const totalDays = lastDay.getDate();

  // 이 달에 해당하는 모든 이벤트/행사/시험을 날짜별로 그룹핑
  const dayEventsMap = useMemo(() => {
    const map = {};
    const monthPrefix = `${year}-${String(month + 1).padStart(2, "0")}`;

    // 1) 캘린더 이벤트 (행사 + 시험)
    Object.entries(calendarEvents || {}).forEach(([id, ev]) => {
      if (!ev.date?.startsWith(monthPrefix)) return;
      const day = parseInt(ev.date.slice(8), 10);
      if (!map[day]) map[day] = [];
      map[day].push({ ...ev, id, source: "calendar" });
    });

    // 2) 예약 내역 → 캘린더 점으로 표시
    Object.entries(reservations || {}).forEach(([roomId, byDate]) => {
      Object.entries(byDate || {}).forEach(([dateKey, bySlot]) => {
        if (!dateKey.startsWith(monthPrefix)) return;
        const day = parseInt(dateKey.slice(8), 10);
        const room = ROOMS.find((r) => r.id === roomId);
        Object.entries(bySlot || {}).forEach(([slotId, res]) => {
          const slot = SLOTS.find((s) => s.id === slotId);
          if (!map[day]) map[day] = [];
          map[day].push({
            id: `res-${roomId}-${dateKey}-${slotId}`,
            type: "reservation",
            title: `${room?.name || roomId} ${slot?.label || slotId}`,
            owner: res.owner,
            mine: res.owner === nickname,
            source: "reservation",
          });
        });
      });
    });

    return map;
  }, [calendarEvents, reservations, year, month, nickname]);

  const prevMonth = () => setViewDate(new Date(year, month - 1, 1));
  const nextMonth = () => setViewDate(new Date(year, month + 1, 1));
  const today = new Date();
  const isToday = (d) => d === today.getDate() && month === today.getMonth() && year === today.getFullYear();

  // 팝업에서 선택된 날짜의 이벤트들
  const popupEvents = selectedDay ? (dayEventsMap[selectedDay] || []) : [];
  const popupDateStr = selectedDay ? `${year}-${String(month + 1).padStart(2, "0")}-${String(selectedDay).padStart(2, "0")}` : "";

  // 새 이벤트/시험 추가 기본 값
  const blankItem = { title: "", type: "event", grade: "", date: popupDateStr };

  const handleSave = (item) => {
    if (!item.title.trim()) return;
    onSaveEvent(item);
    setEditItem(null);
    setAdding(false);
  };

  const handleDelete = (item) => {
    if (item.id) onDeleteEvent(item.id);
    setEditItem(null);
  };

  return (
    <div className="flex flex-col h-full">
      {/* 월 이동 */}
      <div className="px-4 pt-4 pb-2 shrink-0">
        <div className="flex items-center justify-between bg-white rounded-2xl px-2 py-2 ring-1 ring-slate-200">
          <button onClick={prevMonth} aria-label="이전 달" className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100">
            <ChevronLeft size={20} />
          </button>
          <span className="text-base font-black text-slate-800">{year}년 {month + 1}월</span>
          <button onClick={nextMonth} aria-label="다음 달" className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100">
            <ChevronRight size={20} />
          </button>
        </div>
      </div>

      {/* 범례 */}
      <div className="px-5 pb-2 shrink-0 flex gap-3">
        {Object.entries(EVENT_TYPES).map(([key, t]) => (
          <div key={key} className="flex items-center gap-1.5">
            <span className={`w-2.5 h-2.5 rounded-full ${t.color}`} />
            <span className="text-[11px] font-semibold text-slate-500">{t.label}</span>
          </div>
        ))}
      </div>

      {/* 캘린더 그리드 */}
      <div className="flex-1 overflow-y-auto px-4 pb-4">
        {/* 요일 헤더 */}
        <div className="grid grid-cols-7 mb-1">
          {["월", "화", "수", "목", "금", "토", "일"].map((w, i) => (
            <div key={w} className={`text-center text-[11px] font-bold py-1 ${i >= 5 ? "text-rose-400" : "text-slate-400"}`}>{w}</div>
          ))}
        </div>

        {/* 날짜 셀 */}
        <div className="grid grid-cols-7 gap-px bg-slate-100 rounded-2xl overflow-hidden ring-1 ring-slate-200">
          {/* 앞쪽 빈칸 */}
          {Array.from({ length: startPad }).map((_, i) => (
            <div key={`pad-${i}`} className="bg-slate-50 h-14" />
          ))}
          {/* 날짜들 */}
          {Array.from({ length: totalDays }, (_, i) => i + 1).map((d) => {
            const events = dayEventsMap[d] || [];
            const hasEvent = events.some((e) => e.type === "event");
            const hasExam = events.some((e) => e.type === "exam");
            const hasRes = events.some((e) => e.type === "reservation");
            const todayMark = isToday(d);

            return (
              <button
                key={d}
                onClick={() => { setSelectedDay(d); setEditing(false); setEditItem(null); setAdding(false); }}
                className={`bg-white h-14 flex flex-col items-center justify-center gap-0.5 transition hover:bg-slate-50 active:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500`}
              >
                <span className={`text-sm font-bold leading-none ${todayMark ? "w-6 h-6 rounded-full bg-indigo-600 text-white flex items-center justify-center" : "text-slate-700"}`}>
                  {d}
                </span>
                {/* 색 점 */}
                <div className="flex gap-0.5 mt-0.5">
                  {hasEvent && <span className="w-1.5 h-1.5 rounded-full bg-violet-500" />}
                  {hasExam && <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />}
                  {hasRes && <span className="w-1.5 h-1.5 rounded-full bg-indigo-500" />}
                </div>
              </button>
            );
          })}
          {/* 뒤쪽 빈칸 */}
          {Array.from({ length: (7 - (startPad + totalDays) % 7) % 7 }).map((_, i) => (
            <div key={`padend-${i}`} className="bg-slate-50 h-14" />
          ))}
        </div>
      </div>

      {/* 날짜 팝업 */}
      {selectedDay && (
        <div
          className="absolute inset-0 z-20 flex items-end justify-center bg-black/40"
          onClick={() => { setSelectedDay(null); setEditing(false); setEditItem(null); setAdding(false); }}
        >
          <div
            className="w-full bg-white rounded-t-3xl px-5 pt-5 pb-6 animate-[slideUp_.2s_ease] max-h-[70vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-4" />

            {/* 팝업 헤더 */}
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-black text-slate-800">
                {month + 1}월 {selectedDay}일
              </h3>
              {!editing ? (
                <button
                  onClick={() => setEditing(true)}
                  className="flex items-center gap-1 text-xs font-bold text-slate-500 bg-slate-100 px-2.5 py-1.5 rounded-lg hover:bg-slate-200 transition"
                >
                  <Pencil size={12} /> 수정하기
                </button>
              ) : (
                <button
                  onClick={() => { setEditing(false); setEditItem(null); setAdding(false); }}
                  className="flex items-center gap-1 text-xs font-bold text-indigo-600 bg-indigo-50 px-2.5 py-1.5 rounded-lg"
                >
                  <Check size={12} /> 완료
                </button>
              )}
            </div>

            {/* 이벤트 목록 */}
            <div className="flex-1 overflow-y-auto">
              {popupEvents.length === 0 && !adding && (
                <p className="text-sm text-slate-400 text-center py-6">이 날엔 일정이 없어요</p>
              )}

              {popupEvents.map((ev) => {
                const t = EVENT_TYPES[ev.type] || EVENT_TYPES.event;
                const isRes = ev.source === "reservation";

                // 수정 중인 항목이면 폼 표시
                if (editItem?.id === ev.id && !isRes) {
                  return (
                    <EventEditForm
                      key={ev.id}
                      item={editItem}
                      onChange={setEditItem}
                      onSave={() => handleSave(editItem)}
                      onDelete={() => handleDelete(editItem)}
                      onCancel={() => setEditItem(null)}
                    />
                  );
                }

                return (
                  <div
                    key={ev.id}
                    className={`flex items-center gap-3 rounded-xl px-3 py-2.5 mb-1.5 ring-1 ${t.bg} ${t.ring}`}
                  >
                    <span className={`w-2 h-8 rounded-full ${t.color} shrink-0`} />
                    <div className="flex-1 min-w-0">
                      <p className={`text-sm font-bold ${t.text}`}>{ev.title}</p>
                      <p className="text-[11px] text-slate-500">
                        {t.label}
                        {ev.grade && ` · ${ev.grade}`}
                        {isRes && ev.owner && ` · ${ev.owner}`}
                      </p>
                    </div>
                    {editing && !isRes && (
                      <button
                        onClick={() => setEditItem({ ...ev })}
                        className="shrink-0 text-xs font-bold text-slate-400 hover:text-slate-600 px-1.5 py-1 rounded"
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                    {editing && isRes && (
                      <span className="shrink-0 text-[10px] font-bold text-slate-300">예약</span>
                    )}
                  </div>
                );
              })}

              {/* 새 항목 추가 폼 */}
              {adding && (
                <EventEditForm
                  item={editItem || blankItem}
                  onChange={setEditItem}
                  onSave={() => handleSave(editItem || blankItem)}
                  onDelete={null}
                  onCancel={() => { setAdding(false); setEditItem(null); }}
                  isNew
                />
              )}
            </div>

            {/* 수정 모드에서 추가 버튼 */}
            {editing && !adding && (
              <button
                onClick={() => { setAdding(true); setEditItem({ ...blankItem }); }}
                className="mt-3 flex items-center justify-center gap-1.5 w-full py-3 rounded-2xl bg-indigo-600 text-white text-sm font-bold shadow-lg shadow-indigo-200 active:scale-[0.98]"
              >
                <Plus size={16} /> 행사·시험 추가
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// 행사/시험 편집 폼 (인라인)
function EventEditForm({ item, onChange, onSave, onDelete, onCancel, isNew }) {
  return (
    <div className="rounded-xl ring-1 ring-indigo-200 bg-indigo-50/50 p-3 mb-2">
      <input
        value={item.title}
        onChange={(e) => onChange({ ...item, title: e.target.value })}
        placeholder="일정 이름"
        className="w-full bg-white rounded-lg px-3 py-2 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400 mb-2"
        autoFocus
      />
      <div className="flex gap-2 mb-2">
        <select
          value={item.type}
          onChange={(e) => onChange({ ...item, type: e.target.value })}
          className="flex-1 bg-white rounded-lg px-2 py-2 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
        >
          <option value="event">행사</option>
          <option value="exam">시험</option>
        </select>
        {item.type === "exam" && (
          <input
            value={item.grade || ""}
            onChange={(e) => onChange({ ...item, grade: e.target.value })}
            placeholder="학년 (예: 1학년)"
            className="flex-1 bg-white rounded-lg px-2 py-2 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
          />
        )}
      </div>
      <div className="flex gap-2">
        <button onClick={onCancel} className="flex-1 py-2 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold active:scale-[0.98]">
          취소
        </button>
        {onDelete && !isNew && (
          <button onClick={onDelete} className="py-2 px-3 rounded-xl bg-rose-100 text-rose-600 text-xs font-bold active:scale-[0.98]">
            삭제
          </button>
        )}
        <button onClick={onSave} className="flex-1 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold active:scale-[0.98]">
          {isNew ? "추가" : "저장"}
        </button>
      </div>
    </div>
  );
}

// ============================================================
// 홈 셸: 메뉴 → 예약(요일선택 → 시간선택) / 예약확인 / 캘린더 흐름
// ============================================================
function HomeShell({ nickname, onLogout }) {
  // nav: home | pickDay | slots | mine | calendar | noti | profile
  const [nav, setNav] = useState("home");
  const [selectedDate, setSelectedDate] = useState(() => new Date());

  // 예약 데이터 트리
  const [reservations, setReservations] = useState({});
  // 캘린더 이벤트 (행사·시험)
  const [calendarEvents, setCalendarEvents] = useState({});

  useEffect(() => {
    const reservationsRef = ref(db, "clubRoomScheduler/reservations");
    const unsub = onValue(reservationsRef, (snap) => {
      setReservations(snap.val() || {});
    });
    return unsub;
  }, []);

  useEffect(() => {
    const eventsRef = ref(db, "clubRoomScheduler/calendarEvents");
    const unsub = onValue(eventsRef, (snap) => {
      setCalendarEvents(snap.val() || {});
    });
    return unsub;
  }, []);

  const reserve = useCallback(
    async (roomId, dateKey, slotId) => {
      const uid = auth.currentUser?.uid;
      if (!uid) return;
      const slotRef = ref(db, `clubRoomScheduler/reservations/${roomId}/${dateKey}/${slotId}`);
      const result = await runTransaction(slotRef, (current) => {
        if (current) return;
        return { owner: nickname, ownerUid: uid, avatar: "🧑‍💻", createdAt: Date.now() };
      });
      if (!result.committed) {
        alert("방금 다른 분이 먼저 예약했어요. 다른 시간을 골라주세요.");
      }
    },
    [nickname]
  );

  const cancel = useCallback(async (roomId, dateKey, slotId) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const slotRef = ref(db, `clubRoomScheduler/reservations/${roomId}/${dateKey}/${slotId}`);
    await remove(slotRef);
  }, []);

  // 캘린더 이벤트 저장 (새로 추가 or 수정)
  const saveCalendarEvent = useCallback(async (item) => {
    if (item.id) {
      // 기존 항목 수정
      const eventRef = ref(db, `clubRoomScheduler/calendarEvents/${item.id}`);
      const { id, source, ...data } = item;
      await set(eventRef, { ...data, updatedAt: Date.now() });
    } else {
      // 새 항목 추가
      const eventsRef = ref(db, "clubRoomScheduler/calendarEvents");
      const { source, ...data } = item;
      await push(eventsRef, { ...data, createdBy: nickname, createdAt: Date.now() });
    }
  }, [nickname]);

  // 캘린더 이벤트 삭제
  const deleteCalendarEvent = useCallback(async (eventId) => {
    const eventRef = ref(db, `clubRoomScheduler/calendarEvents/${eventId}`);
    await remove(eventRef);
  }, []);

  // 헤더: 화면별 제목과 뒤로가기 동작
  const HEADER = {
    home: { title: null, back: null },
    pickDay: { title: "예약할 요일 고르기", back: "home" },
    slots: { title: formatHeaderDate(selectedDate), back: "pickDay" },
    mine: { title: "예약 확인", back: "home" },
    calendar: { title: "캘린더", back: "home" },
    noti: { title: "알림", back: "home" },
    profile: { title: "내 정보", back: "home" },
  }[nav];

  return (
    <div className="flex flex-col h-full bg-slate-50">
      {/* 헤더 */}
      <header className="shrink-0 px-4 pt-5 pb-3 bg-white border-b border-slate-100">
        <div className="flex items-center gap-2">
          {HEADER.back ? (
            <button
              onClick={() => setNav(HEADER.back)}
              aria-label="뒤로"
              className="w-9 h-9 -ml-1 flex items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <ChevronLeft size={22} />
            </button>
          ) : (
            <div className="w-7 h-9 flex items-center pl-1">
              <DoorOpen size={20} className="text-indigo-600" />
            </div>
          )}
          <h1 className="text-lg font-black text-slate-800 flex-1">
            {HEADER.title || "동아리방 예약"}
          </h1>
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 bg-slate-100 px-2.5 py-1.5 rounded-xl">
            <span className="text-sm">🧑‍💻</span>
            {nickname}
          </div>
        </div>
      </header>

      {/* 본문 */}
      <main className="flex-1 relative overflow-hidden">
        {nav === "home" && (
          <MenuScreen
            nickname={nickname}
            onReserve={() => setNav("pickDay")}
            onCheck={() => setNav("mine")}
            onCalendar={() => setNav("calendar")}
            onNoti={() => setNav("noti")}
            onProfile={() => setNav("profile")}
          />
        )}
        {nav === "pickDay" && (
          <WeekDayPicker
            nickname={nickname}
            reservations={reservations}
            onPickDay={(d) => {
              setSelectedDate(d);
              setNav("slots");
            }}
          />
        )}
        {nav === "slots" && (
          <ReserveSlots
            nickname={nickname}
            reservations={reservations}
            onReserve={reserve}
            onCancel={cancel}
            date={selectedDate}
            setDate={setSelectedDate}
            onBack={() => setNav("pickDay")}
          />
        )}
        {nav === "mine" && (
          <MyReservationsTab nickname={nickname} reservations={reservations} onCancel={cancel} />
        )}
        {nav === "calendar" && (
          <CalendarView
            nickname={nickname}
            reservations={reservations}
            calendarEvents={calendarEvents}
            onSaveEvent={saveCalendarEvent}
            onDeleteEvent={deleteCalendarEvent}
          />
        )}
        {nav === "noti" && <NotificationsTab />}
        {nav === "profile" && <ProfileTab nickname={nickname} onLogout={onLogout} />}
      </main>
    </div>
  );
}

// ============================================================
// 루트: 화면 상태 머신 (splash → login → home)
// ============================================================
export default function App() {
  const [screen, setScreen] = useState("splash");
  const [nickname, setNickname] = useState("");
  const [authReady, setAuthReady] = useState(false);

  // 로그인 상태를 Firebase가 관리 → 새로고침해도 세션 유지
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthReady(true);
      if (!user) {
        // 로그아웃 상태면 로그인 화면으로 (스플래시가 끝난 뒤)
        setNickname("");
        setScreen((prev) => (prev === "splash" ? "splash" : "login"));
      }
      // 로그인된 경우: 닉네임은 로그인 화면에서 setNickname으로 채워짐
    });
    return unsub;
  }, []);

  const handleLogin = (name) => {
    setNickname(name);
    setScreen("home");
  };
  const handleLogout = async () => {
    await signOut(auth);
    setNickname("");
    setScreen("login");
  };

  return (
    <div className="w-full min-h-screen flex items-center justify-center bg-indigo-950 py-6">
      <style>{`@keyframes slideUp { from { transform: translateY(100%); } to { transform: translateY(0); } }`}</style>
      {/* 모바일 프레임 (max 430px) */}
      <div
        className="relative bg-slate-50 overflow-hidden shadow-2xl"
        style={{ width: "100%", maxWidth: 430, height: 820, borderRadius: 28 }}
      >
        {screen === "splash" && <SplashScreen onNext={() => setScreen("login")} />}
        {screen === "login" && <LoginScreen onLogin={handleLogin} />}
        {screen === "home" && <HomeShell nickname={nickname} onLogout={handleLogout} />}
      </div>
    </div>
  );
}

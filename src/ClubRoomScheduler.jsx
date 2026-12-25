import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { auth, db } from "./firebase";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut,
  deleteUser,
  reauthenticateWithCredential,
  EmailAuthProvider,
  updatePassword,
} from "firebase/auth";
import { ref, onValue, runTransaction, remove, push, set, update, get } from "firebase/database";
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
  GraduationCap,
  Music,
  IdCard,
  Eye,
  EyeOff,
  ShieldCheck,
  Construction,
  AlertTriangle,
  MessageCircle,
  Bot,
  Send,
  LogIn,
} from "lucide-react";

// ============================================================
// 동방IN (ClubIN) — 관현악단·파르벤 동방 예약/입장 앱
// ------------------------------------------------------------
// 화면 흐름: 스플래시 → 로그인(닉네임+PIN) → 홈(하단 탭)
// 핵심 화면: [예약] 방 선택 + 날짜 이동 + 시간 슬롯 그리드
// ------------------------------------------------------------
// ※ 현재는 모두 React 상태(메모리)로 동작하는 목업입니다.
//   실제 연동 시 아래 [FIREBASE] 주석 위치를 Realtime Database
//   REST 호출(cloudGet / cloudPut / 트랜잭션)로 교체하면 됩니다.
// ============================================================

// ---------- 설정값 ----------
const APP_NAME = "동방IN";
const APP_NAME_EN = "ClubIN";
const APP_TAGLINE = "관현악단·파르벤 동방 예약/입장 앱";
// 앱 기본 바탕색 — 로고 이미지(login-logo.png)의 배경색과 같은 값.
// 모든 화면의 바탕에 쓰이므로 색을 바꾸려면 여기만 고치면 된다.
const APP_BG = "#FCF9F5";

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

// ---------- 캘린더 일정 종류는 EVENT_TYPES(파일 하단)에서 정의 ----------

// ---------- Firebase 인증 헬퍼 ----------
// 아이디를 그대로 이메일로 쓸 수 없으므로, 아이디를 해시해
// 가짜 이메일(u-{해시}@users.clubroom.app)을 만들고 비밀번호를 그대로 씁니다.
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

// ---------- 회원가입 선택지 ----------
const GRADES = ["예과1학년", "예과2학년", "본과1학년", "본과2학년", "본과3학년", "본과4학년"];
const INSTRUMENTS = ["1Vn", "2Vn", "Va", "Vc", "Cb", "Fl", "Ob", "Cl", "Bsn", "Hrn", "Tpt"];

// 예약 사유: 단일 선택. 각 사유마다 고유 색을 둬서 요일별 요약 칸에서 구분됨.
const REASONS = [
  { id: "lesson", label: "악기 레슨", dot: "bg-blue-500", chipBg: "bg-blue-100", chipText: "text-blue-700" },
  { id: "study", label: "단체 스터디", dot: "bg-amber-500", chipBg: "bg-amber-100", chipText: "text-amber-700" },
  { id: "event", label: "동아리 회의·행사 준비", dot: "bg-violet-500", chipBg: "bg-violet-100", chipText: "text-violet-700" },
  { id: "etc", label: "기타", dot: "bg-slate-400", chipBg: "bg-slate-100", chipText: "text-slate-600" },
];
const REASON_MAP = Object.fromEntries(REASONS.map((r) => [r.id, r]));
// 사유를 바꾸기 전에 저장된 예약이 전부 "기타"로 뭉개지지 않도록 옛 id를 이어준다.
const LEGACY_REASON_IDS = { practice: "lesson", exam: "study", meeting: "event" };
const reasonOf = (id) => REASON_MAP[LEGACY_REASON_IDS[id] || id] || REASON_MAP.etc;

const isValidUsername = (id) => /^[a-zA-Z0-9_]{4,20}$/.test(String(id || "").trim());

// "로그인 정보 기억하기" 체크 시 이 기기에만 저장되는 아이디·비밀번호
// (서버로 전송되지 않고 브라우저 localStorage에만 남음)
const REMEMBER_KEY = "clubroom_remember_login";
const loadRememberedLogin = () => {
  try {
    const raw = localStorage.getItem(REMEMBER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};
const saveRememberedLogin = (username, password) => {
  try {
    localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username, password }));
  } catch {
    /* 저장 실패는 무시(예: 프라이빗 브라우징) */
  }
};
const clearRememberedLogin = () => {
  try {
    localStorage.removeItem(REMEMBER_KEY);
  } catch {
    /* 무시 */
  }
};
const isValidPassword = (pw) => String(pw || "").length >= 6 && String(pw || "").length <= 30;

// 아이디로 회원가입: Firebase Auth 계정 생성 + 프로필(이름·학년·악기)을 DB에 저장
// + 아이디→이메일 색인(usernameIndex)도 함께 등록 (나중에 아이디 변경을 가능하게 하는 핵심 장치)
async function signup({ username, password, name, grade, instrument }) {
  const email = emailForNickname(username);
  let cred;
  try {
    cred = await createUserWithEmailAndPassword(auth, email, password);
  } catch (e) {
    if (e.code === "auth/email-already-in-use") throw new Error("이미 사용 중인 아이디예요.");
    if (e.code === "auth/weak-password") throw new Error("비밀번호는 6자 이상이어야 해요.");
    throw e;
  }
  // 계정 생성 직후엔 Realtime Database 쪽에 인증 정보가 아직 안 붙어있을 수 있어
  // 토큰을 한 번 강제로 갱신한 뒤 프로필을 저장합니다(간헐적 permission_denied 방지).
  try {
    await cred.user.getIdToken(true);
    await set(ref(db, `clubRoomScheduler/users/${cred.user.uid}`), {
      username,
      name,
      grade,
      instrument,
      createdAt: Date.now(),
    });
    await set(ref(db, `clubRoomScheduler/usernameIndex/${username}`), email);
    // 본인확인용 색인: 실제 개인정보를 그대로 공개하지 않도록 이름은 해시로 저장
    await set(ref(db, `clubRoomScheduler/resetVerify/${username}`), {
      uid: cred.user.uid,
      nameHash: hashNickname(name),
      grade,
      instrument,
    });
  } catch (e) {
    // 계정 자체는 이미 만들어졌으니, 프로필 저장 실패를 구분해서 알려줍니다.
    throw new Error("계정은 만들어졌지만 프로필 저장에 실패했어요. 다시 로그인해서 시도해주세요.");
  }
  return cred;
}

// 아이디 → 실제 로그인용 이메일을 찾는다. 색인(usernameIndex)에 있으면 그 값을,
// 없으면(아직 색인이 없던 옛 계정) 예전 방식(해시)으로 계산해 폴백한다.
async function resolveLoginEmail(username) {
  try {
    const snap = await get(ref(db, `clubRoomScheduler/usernameIndex/${username}`));
    if (snap.exists()) return snap.val();
  } catch {
    // 색인 조회 실패 시 무시하고 기존 방식으로 폴백
  }
  return emailForNickname(username);
}

// 아이디+비밀번호 로그인
async function login(username, password) {
  const email = await resolveLoginEmail(username);
  let cred;
  try {
    cred = await signInWithEmailAndPassword(auth, email, password);
  } catch (e) {
    if (e.code === "auth/wrong-password" || e.code === "auth/invalid-credential")
      throw new Error("아이디 또는 비밀번호가 올바르지 않아요.");
    if (e.code === "auth/user-not-found") throw new Error("가입되지 않은 아이디예요. 회원가입을 먼저 해주세요.");
    throw e;
  }

  // 인증 자체는 성공했더라도(Firebase 계정은 지울 수 없어 남아있을 수 있음),
  // 프로필이 없으면 = 관리자가 삭제한 계정 → 여기서 바로 다시 로그아웃시키고 화면 전환을 막는다.
  let prof = null;
  try {
    const profSnap = await get(ref(db, `clubRoomScheduler/users/${cred.user.uid}`));
    if (!profSnap.exists()) {
      await signOut(auth);
      clearRememberedLogin();
      throw new Error("삭제되었거나 존재하지 않는 계정이에요. 관리자에게 문의해주세요.");
    }
    prof = profSnap.val();
  } catch (e) {
    if (e.message?.includes("삭제되었거나")) throw e; // 위에서 만든 차단 메시지는 그대로 전달
    /* 그 외 조회 실패(네트워크 등)는 과도한 차단을 피하기 위해 통과시킴 */
  }

  // 색인에 없던 옛 계정이면, 로그인 성공을 계기로 색인을 채워둔다(다음부터는 아이디 변경도 가능해짐).
  try {
    await set(ref(db, `clubRoomScheduler/usernameIndex/${username}`), email);
  } catch {
    /* 백필 실패는 무시 — 다음 로그인 때 다시 시도됨 */
  }
  // 본인확인용 색인도 로그인할 때마다 최신 프로필로 갱신 (이름/학년/악기가 바뀌었을 수 있으므로)
  try {
    if (prof) {
      await set(ref(db, `clubRoomScheduler/resetVerify/${username}`), {
        uid: cred.user.uid,
        nameHash: hashNickname(prof.name || ""),
        grade: prof.grade || null,
        instrument: prof.instrument || null,
      });
    }
  } catch {
    /* 갱신 실패는 무시 */
  }
  return cred;
}

// 아이디 변경: 이메일 자체는 바꾸지 않고(불가능/불안정하므로) usernameIndex만 옮긴다.
// 반드시 현재 비밀번호로 재인증한 뒤 진행한다.
async function changeUsername(oldUsername, newUsername, currentPassword) {
  const user = auth.currentUser;
  if (!user) throw new Error("로그인이 필요해요.");
  if (!isValidUsername(newUsername)) throw new Error("아이디는 영문/숫자 4~20자로 입력해주세요.");
  if (newUsername === oldUsername) return;

  try {
    const cred = EmailAuthProvider.credential(user.email, currentPassword);
    await reauthenticateWithCredential(user, cred);
  } catch (e) {
    if (e.code === "auth/wrong-password" || e.code === "auth/invalid-credential")
      throw new Error("현재 비밀번호가 일치하지 않아요.");
    throw e;
  }

  const snap = await get(ref(db, `clubRoomScheduler/usernameIndex/${newUsername}`));
  if (snap.exists() && snap.val() !== user.email) {
    throw new Error("이미 사용 중인 아이디예요.");
  }

  await set(ref(db, `clubRoomScheduler/usernameIndex/${newUsername}`), user.email);
  try {
    await remove(ref(db, `clubRoomScheduler/usernameIndex/${oldUsername}`));
  } catch {
    /* 예전 색인이 애초에 없었을 수도 있음(레거시 계정) — 무시 */
  }
  await update(ref(db, `clubRoomScheduler/users/${user.uid}`), { username: newUsername });

  // 본인확인용 색인도 새 아이디로 옮김
  try {
    const profSnap = await get(ref(db, `clubRoomScheduler/users/${user.uid}`));
    const prof = profSnap.val() || {};
    await set(ref(db, `clubRoomScheduler/resetVerify/${newUsername}`), {
      uid: user.uid,
      nameHash: hashNickname(prof.name || ""),
      grade: prof.grade || null,
      instrument: prof.instrument || null,
    });
    await remove(ref(db, `clubRoomScheduler/resetVerify/${oldUsername}`));
  } catch {
    /* 이전 색인이 없었을 수도 있음 — 무시 */
  }
}

// 비밀번호 찾기 1단계: 아이디로 본인확인용 색인 조회
async function fetchResetVerifyInfo(username) {
  const snap = await get(ref(db, `clubRoomScheduler/resetVerify/${username}`));
  if (!snap.exists()) throw new Error("가입 정보를 찾을 수 없어요. 아이디를 다시 확인해주세요.");
  return snap.val();
}

// 비밀번호 찾기 2단계: 이름·학년·악기가 일치하는지 확인하고, 맞으면 재설정 요청을 남긴다.
// (실제 비밀번호 교체는 관리자가 별도로 처리해야 함 — 클라이언트만으로는 불가능)
async function verifyIdentityAndRequestReset(username, { name, grade, instrument }) {
  const info = await fetchResetVerifyInfo(username);
  const matches =
    info.nameHash === hashNickname(name) && info.grade === grade && info.instrument === instrument;
  if (!matches) throw new Error("입력하신 정보가 가입 정보와 일치하지 않아요.");
  await set(ref(db, `clubRoomScheduler/passwordResetRequests/${username}`), {
    uid: info.uid,
    requestedAt: Date.now(),
  });
  return true;
}

// 비밀번호 변경: 현재 비밀번호로 재인증 후 새 비밀번호로 교체
async function changePassword(currentPassword, newPassword) {
  const user = auth.currentUser;
  if (!user) throw new Error("로그인이 필요해요.");
  if (!isValidPassword(newPassword)) throw new Error("새 비밀번호는 6~30자로 입력해주세요.");

  try {
    const cred = EmailAuthProvider.credential(user.email, currentPassword);
    await reauthenticateWithCredential(user, cred);
  } catch (e) {
    if (e.code === "auth/wrong-password" || e.code === "auth/invalid-credential")
      throw new Error("현재 비밀번호가 일치하지 않아요.");
    throw e;
  }

  try {
    await updatePassword(user, newPassword);
  } catch (e) {
    if (e.code === "auth/weak-password") throw new Error("새 비밀번호는 6자 이상이어야 해요.");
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
// "2026-08-10" + 14 → 그날 14시의 Date (슬롯이 이미 지났는지 볼 때 씀)
const slotDateTime = (dateKey, startHour) =>
  new Date(`${dateKey}T${String(startHour).padStart(2, "0")}:00:00`);

// 알림 탭에서 쓰는 "오늘/내일/N일 후" 상대 날짜 라벨
const relativeDayLabel = (dateKey) => {
  const todayKey = toDateKey(new Date());
  if (dateKey === todayKey) return "오늘";
  if (dateKey === toDateKey(addDays(new Date(), 1))) return "내일";
  const diff = Math.round((new Date(`${dateKey}T00:00:00`) - new Date(`${todayKey}T00:00:00`)) / 86400000);
  if (diff > 1) return `${diff}일 후`;
  return `${parseInt(dateKey.slice(5, 7), 10)}월 ${parseInt(dateKey.slice(8, 10), 10)}일`;
};

// ---------- 휴관(임시 예약 차단) 판정 ----------
// closures: { id: { roomId: "all"|roomId, startDate, endDate, reason, ... } }
// 특정 방·날짜가 휴관 기간에 걸리는지 확인 (걸리면 해당 closure 객체, 아니면 null)
const findClosure = (closures, roomId, dateKey) => {
  for (const c of Object.values(closures || {})) {
    if (!c.startDate || !c.endDate) continue;
    if (dateKey < c.startDate || dateKey > c.endDate) continue;
    if (c.roomId === "all" || c.roomId === roomId) return c;
  }
  return null;
};
// ---------- 동방 입장(현장 이용) ----------
// 예약 없이 지금 바로 동방을 쓰면서 "내가 여기 있다"고 알리는 기능.
// 예약과는 별도 노드(roomPresence)에 저장하고, 예약 시작 10분 전에는 자리를 비운다.
const PRESENCE_HOURS = [1, 2, 3, 4]; // 고를 수 있는 이용 시간(시간 단위)
const PRESENCE_BUFFER_MIN = 10; // 다음 예약 시작 전에 비워둘 여유 시간(분)
const ROOM_OPEN_HOUR = SLOTS[0].start; // 09시
const ROOM_CLOSE_HOUR = SLOTS[SLOTS.length - 1].start + 1; // 22시
const hhmm = (date) => `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

// 지금 이 방에서 진행 중인 예약 (슬롯은 1시간 단위)
const currentReservationAt = (reservations, roomId, at) => {
  const dateKey = toDateKey(at);
  const bySlot = reservations?.[roomId]?.[dateKey] || {};
  for (const slot of SLOTS) {
    const res = bySlot[slot.id];
    if (!res) continue;
    const start = slotDateTime(dateKey, slot.start);
    const end = slotDateTime(dateKey, slot.start + 1);
    if (at >= start && at < end) return { res, start, end };
  }
  return null;
};

// from 이후 이 방에서 가장 먼저 시작하는 예약 시각 (본인 예약은 비켜줄 필요가 없으므로 제외)
const nextReservationStart = (reservations, roomId, from, myUsername) => {
  const dateKey = toDateKey(from);
  const bySlot = reservations?.[roomId]?.[dateKey] || {};
  let earliest = null;
  for (const slot of SLOTS) {
    const res = bySlot[slot.id];
    if (!res || res.owner === myUsername) continue;
    const start = slotDateTime(dateKey, slot.start);
    if (start > from && (!earliest || start < earliest)) earliest = start;
  }
  return earliest;
};

// 지금 그 방에 있다고 알린 사람들 (이용 시간이 끝난 기록은 걸러냄)
const activePresenceIn = (presence, roomId, now) =>
  Object.entries(presence?.[roomId] || {})
    .map(([uid, p]) => ({ uid, ...p }))
    .filter((p) => p.endAt && p.endAt > now.getTime())
    .sort((a, b) => (a.startAt || 0) - (b.startAt || 0));

// 지금 입장하면 언제까지 쓸 수 있는지 판정한다.
// ok=false면 reason(closed|hours|ongoing|tooSoon)에 막힌 이유가 담긴다.
// conflictStart가 있으면 그 예약 10분 전(end)까지만 쓸 수 있다는 뜻.
const planRoomEntry = ({ reservations, closures, roomId, hours, now, myUsername }) => {
  const dateKey = toDateKey(now);
  if (findClosure(closures, roomId, dateKey)) return { ok: false, reason: "closed" };

  const openAt = slotDateTime(dateKey, ROOM_OPEN_HOUR);
  const closeAt = slotDateTime(dateKey, ROOM_CLOSE_HOUR);
  if (now < openAt || now >= closeAt) return { ok: false, reason: "hours" };

  const ongoing = currentReservationAt(reservations, roomId, now);
  if (ongoing && ongoing.res.owner !== myUsername) return { ok: false, reason: "ongoing", ongoing };

  // 마감 시간을 넘지 않게 자른 희망 종료 시각
  const wanted = new Date(Math.min(now.getTime() + hours * 3600000, closeAt.getTime()));

  const conflictStart = nextReservationStart(reservations, roomId, now, myUsername);
  if (conflictStart && conflictStart < wanted) {
    const end = new Date(conflictStart.getTime() - PRESENCE_BUFFER_MIN * 60000);
    if (end <= now) return { ok: false, reason: "tooSoon", conflictStart };
    return { ok: true, end, conflictStart };
  }
  return { ok: true, end: wanted, conflictStart: null };
};

// 그날 모든 방이 휴관인지 (요일 목록에 뱃지 표시용)
const isDayFullyClosed = (closures, dateKey) => ROOMS.every((r) => !!findClosure(closures, r.id, dateKey));
// 그날 일부 방이라도 휴관인지
const isDayPartlyClosed = (closures, dateKey) => ROOMS.some((r) => !!findClosure(closures, r.id, dateKey));

// ---------- 예약 오픈 규칙 ----------
// 기본값: 매주 일요일 오전 11시에 다음 한 주(월~일)가 오픈된다.
// 관리자 페이지에서 요일·시각을 바꿀 수 있음 (clubRoomScheduler/settings/bookingOpen)
const DEFAULT_BOOKING_OPEN = { weekday: 0, hour: 11 }; // weekday: 0=일 1=월 ... 6=토

// 그 요일이 "해당 주 월요일" 며칠 전인지 계산 (0~6)
function daysBeforeFromWeekday(weekday) {
  return (1 - weekday + 7) % 7;
}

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
// 그 주의 예약이 열리는 시각 = 설정된 요일·시각 기준
function getBookingOpenTime(date, config = DEFAULT_BOOKING_OPEN) {
  const open = getWeekStart(date);
  open.setDate(open.getDate() - daysBeforeFromWeekday(config.weekday));
  open.setHours(config.hour, 0, 0, 0);
  return open;
}
function isBookingOpen(date, now, config = DEFAULT_BOOKING_OPEN) {
  return now.getTime() >= getBookingOpenTime(date, config).getTime();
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

// 오전/오후 12시간제 라벨 (예: 오전 11시, 오후 3시)
const ampmHourLabel = (hour24) => {
  const ampm = hour24 < 12 ? "오전" : "오후";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${ampm} ${hour12}시`;
};
// "7월 20일 (일) 오전 11시" 같은 특정 시점 라벨
const formatOpenMoment = (openTime) => `${mdLabel(openTime)} (${WEEKDAYS[openTime.getDay()]}) ${ampmHourLabel(openTime.getHours())}`;
// "매주 일요일 오전 11시" 같은 일반 규칙 라벨 (특정 날짜에 안 묶임)
const formatOpenRuleLabel = (config) => `매주 ${WEEKDAYS[config.weekday]}요일 ${ampmHourLabel(config.hour)}`;

// 요일별 예약 요약처럼 공간이 좁은 곳에서 쓰는 축약 이름.
// 영문(숫자/밑줄 포함)으로만 이루어져 있고 3자 이상이면 앞 3글자만 표시.
// (옛 한글 닉네임 등 영문이 아닌 이름은 그대로 표시)
const shortenId = (id) => {
  const s = String(id || "");
  return /^[a-zA-Z][a-zA-Z0-9_]{2,}$/.test(s) ? s.slice(0, 3) : s;
};

// "예과2학년" → "예2", "본과3학년" → "본3" 같은 학년 축약 표기
const shortGrade = (grade) => {
  const m = /^(예과|본과)(\d)학년$/.exec(String(grade || "").trim());
  return m ? `${m[1][0]}${m[2]}` : "";
};

// "이름(예2)" 형태의 표시 이름. 이름이 없으면 fallback(보통 아이디)으로.
const nameWithGrade = (name, grade, fallback = "") => {
  if (!name) return fallback;
  const g = shortGrade(grade);
  return g ? `${name}(${g})` : name;
};

// 예약 항목의 예약자 표시: 이름 (학년). 이름 정보가 없는 옛 예약은 아이디 그대로.
const reservationOwnerLabel = (res) => nameWithGrade(res?.ownerName, res?.ownerGrade, res?.owner || "");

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
      style={{ background: APP_BG }}
    >
      <div
        className="flex flex-col items-center gap-5 transition-all duration-700"
        style={{
          opacity: visible ? 1 : 0,
          transform: visible ? "translateY(0)" : "translateY(20px)",
        }}
      >
        <div className="w-24 h-24 rounded-3xl overflow-hidden shadow-lg shadow-black/10 ring-1 ring-black/5">
          <img src="/pwa-512x512.png" alt={APP_NAME} className="w-full h-full object-cover" />
        </div>
        <div className="text-center">
          <h1 className="text-3xl font-black text-slate-800 tracking-tight">{APP_NAME}</h1>
          <p className="text-slate-500 text-[13px] mt-2 font-semibold">{APP_TAGLINE}</p>
          <p className="text-slate-400 text-xs mt-2 font-semibold tracking-[0.3em]">{APP_NAME_EN}</p>
        </div>
      </div>
      <div className="absolute bottom-16 w-36 h-1 rounded-full overflow-hidden bg-slate-200">
        <div
          className="h-full rounded-full bg-indigo-500"
          style={{ width: visible ? "100%" : "0%", transition: "width 1.7s ease-in-out" }}
        />
      </div>
    </div>
  );
}

// ============================================================
// 화면 2: 로그인 (닉네임 + 숫자 PIN)
// ============================================================
function LoginScreen({ onLogin, onGoSignup, onGoForgotPassword }) {
  const remembered = useMemo(() => loadRememberedLogin(), []);
  const [username, setUsername] = useState(remembered?.username || "");
  const [password, setPassword] = useState(remembered?.password || "");
  const [remember, setRemember] = useState(!!remembered);
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [failCount, setFailCount] = useState(0); // 2회 이상 틀리면 비밀번호 찾기 링크 노출

  const canSubmit = username.trim() && password && !submitting;

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError("");
    try {
      await login(username.trim(), password);
      if (remember) {
        saveRememberedLogin(username.trim(), password);
      } else {
        clearRememberedLogin();
      }
      // 로그인 성공 시 onAuthStateChanged가 화면을 home으로 바꿉니다.
      onLogin(username.trim());
    } catch (e) {
      setError(e.message || "로그인에 실패했어요. 잠시 후 다시 시도해주세요.");
      setFailCount((n) => n + 1);
      setSubmitting(false);
    }
  };

  return (
    <div
      className="absolute inset-0 overflow-y-auto"
      style={{ background: APP_BG }}
    >
      {/* 화면이 짧으면 잘리지 않고 스크롤되도록 감싸고, 여유가 있으면 가운데 정렬 */}
      <div className="min-h-full flex flex-col justify-center px-8 py-6">
      <PwaInstallGuideBanner />

      <div className="flex flex-col items-center mb-8">
        {/* 로고·앱 이름·부제가 한 장에 들어있는 로그인 화면 전용 이미지.
            이미지 배경색과 앱 바탕색(APP_BG)이 같아서 테두리 없이 자연스럽게 이어진다 */}
        <img
          src="/login-logo.png"
          alt={`${APP_NAME} — ${APP_TAGLINE}`}
          className="w-full max-w-[300px] h-auto"
        />
        <p className="text-sm text-slate-500 mt-5">아이디와 비밀번호로 로그인하세요</p>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-indigo-400 transition">
          <User size={18} className="text-slate-400 shrink-0" />
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="아이디"
            maxLength={20}
            autoCapitalize="none"
            className="flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm"
          />
        </div>
        <div className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-indigo-400 transition">
          <Lock size={18} className="text-slate-400 shrink-0" />
          <input
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="비밀번호"
            type={showPw ? "text" : "password"}
            className="flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm"
          />
          <button
            type="button"
            onClick={() => setShowPw((v) => !v)}
            aria-label={showPw ? "비밀번호 숨기기" : "비밀번호 보기"}
            className="text-slate-400 shrink-0"
          >
            {showPw ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>

        {/* 로그인 정보 기억하기 */}
        <label className="flex items-center gap-2 px-1 py-1 select-none cursor-pointer">
          <button
            type="button"
            role="checkbox"
            aria-checked={remember}
            onClick={() => setRemember((v) => !v)}
            className={`w-5 h-5 rounded-md shrink-0 flex items-center justify-center ring-1 transition ${
              remember ? "bg-indigo-600 ring-indigo-600" : "bg-white ring-slate-300"
            }`}
          >
            {remember && <Check size={13} className="text-white" />}
          </button>
          <span className="text-xs font-semibold text-slate-500">로그인 정보 기억하기</span>
        </label>

        {error && <p className="text-xs text-rose-500 px-1">{error}</p>}

        {failCount >= 2 && (
          <button
            onClick={() => onGoForgotPassword(username.trim())}
            className="text-center text-xs font-bold text-slate-500 py-1"
          >
            비밀번호를 잊어버리셨나요? <span className="underline text-indigo-600">여기서 재설정</span>
          </button>
        )}

        <button
          onClick={handleSubmit}
          disabled={!canSubmit}
          className={`mt-2 flex items-center justify-center gap-2 rounded-2xl py-4 font-bold text-sm transition ${
            canSubmit
              ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200 active:scale-[0.98]"
              : "bg-slate-200 text-slate-400"
          }`}
        >
          {submitting ? <Loader2 size={18} className="animate-spin" /> : "로그인"}
        </button>

        <button
          onClick={onGoSignup}
          className="mt-1 text-center text-sm font-bold text-indigo-600 py-2"
        >
          아직 계정이 없으신가요? <span className="underline">회원가입</span>
        </button>
      </div>
      </div>

      <HelpChatWidget />
    </div>
  );
}

// ============================================================
// 화면 2-1: 회원가입 (이름·학년·악기·아이디·비밀번호)
// ============================================================
function SignupScreen({ onSignedUp, onGoLogin }) {
  const [form, setForm] = useState({
    name: "",
    grade: GRADES[0],
    instrument: INSTRUMENTS[0],
    username: "",
    password: "",
    confirm: "",
  });
  const [showPw, setShowPw] = useState(false);
  const [remember, setRemember] = useState(false); // 로그인 정보 기억하기
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const setField = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const validate = () => {
    if (!form.name.trim()) return "이름을 입력해주세요.";
    if (!isValidUsername(form.username)) return "아이디는 영문/숫자 4~20자로 입력해주세요.";
    if (!isValidPassword(form.password)) return "비밀번호는 6~30자로 입력해주세요.";
    if (form.password !== form.confirm) return "비밀번호가 서로 달라요.";
    return "";
  };

  const canSubmit =
    form.name.trim() && isValidUsername(form.username) && isValidPassword(form.password) && form.confirm && !submitting;

  const handleSubmit = async () => {
    const v = validate();
    if (v) {
      setError(v);
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await signup({
        username: form.username.trim(),
        password: form.password,
        name: form.name.trim(),
        grade: form.grade,
        instrument: form.instrument,
      });
      if (remember) {
        saveRememberedLogin(form.username.trim(), form.password);
      } else {
        clearRememberedLogin();
      }
      onSignedUp(form.username.trim());
    } catch (e) {
      setError(e.message || "회원가입에 실패했어요. 잠시 후 다시 시도해주세요.");
      setSubmitting(false);
    }
  };

  const inputCls =
    "flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm";
  const fieldWrap =
    "flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-indigo-400 transition";
  const selectCls =
    "flex-1 bg-transparent outline-none text-slate-800 text-sm appearance-none";

  return (
    <div
      className="absolute inset-0 flex flex-col px-6 pt-6 pb-8 overflow-y-auto"
      style={{ background: APP_BG }}
    >
      <button
        onClick={onGoLogin}
        aria-label="뒤로"
        className="w-9 h-9 flex items-center justify-center rounded-xl text-slate-500 -ml-1 mb-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      >
        <ChevronLeft size={22} />
      </button>

      <div className="mb-6">
        <h2 className="text-xl font-black text-slate-800">회원가입</h2>
        <p className="text-sm text-slate-500 mt-1">동아리원 정보를 입력해주세요</p>
      </div>

      <div className="flex flex-col gap-3">
        {/* 이름 */}
        <div className={fieldWrap}>
          <User size={18} className="text-slate-400 shrink-0" />
          <input value={form.name} onChange={setField("name")} placeholder="이름" maxLength={20} className={inputCls} />
        </div>

        {/* 학년 */}
        <div className={fieldWrap}>
          <GraduationCap size={18} className="text-slate-400 shrink-0" />
          <select value={form.grade} onChange={setField("grade")} className={selectCls}>
            {GRADES.map((g) => (
              <option key={g} value={g}>{g}</option>
            ))}
          </select>
        </div>

        {/* 악기 */}
        <div className={fieldWrap}>
          <Music size={18} className="text-slate-400 shrink-0" />
          <select value={form.instrument} onChange={setField("instrument")} className={selectCls}>
            {INSTRUMENTS.map((i) => (
              <option key={i} value={i}>{i}</option>
            ))}
          </select>
        </div>

        <div className="h-px bg-slate-200 my-1" />

        {/* 아이디 */}
        <div className={fieldWrap}>
          <IdCard size={18} className="text-slate-400 shrink-0" />
          <input
            value={form.username}
            onChange={setField("username")}
            placeholder="아이디 (영문/숫자 4~20자)"
            maxLength={20}
            autoCapitalize="none"
            className={inputCls}
          />
        </div>

        {/* 비밀번호 */}
        <div className={fieldWrap}>
          <Lock size={18} className="text-slate-400 shrink-0" />
          <input
            value={form.password}
            onChange={setField("password")}
            placeholder="비밀번호 (6~30자)"
            type={showPw ? "text" : "password"}
            className={inputCls}
          />
          <button
            type="button"
            onClick={() => setShowPw((v) => !v)}
            aria-label={showPw ? "비밀번호 숨기기" : "비밀번호 보기"}
            className="text-slate-400 shrink-0"
          >
            {showPw ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>

        {/* 비밀번호 확인 */}
        <div className={fieldWrap}>
          <Lock size={18} className="text-slate-400 shrink-0" />
          <input
            value={form.confirm}
            onChange={setField("confirm")}
            placeholder="비밀번호 확인"
            type={showPw ? "text" : "password"}
            className={inputCls}
          />
        </div>

        {/* 로그인 정보 기억하기 */}
        <button
          type="button"
          role="checkbox"
          aria-checked={remember}
          onClick={() => setRemember((v) => !v)}
          className="flex items-center gap-2 px-1 py-1 select-none"
        >
          <span
            className={`w-5 h-5 rounded-md shrink-0 flex items-center justify-center ring-1 transition ${
              remember ? "bg-indigo-600 ring-indigo-600" : "bg-white ring-slate-300"
            }`}
          >
            {remember && <Check size={13} className="text-white" />}
          </span>
          <span className="text-xs font-semibold text-slate-500">로그인 정보 기억하기</span>
        </button>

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
          {submitting ? <Loader2 size={18} className="animate-spin" /> : "가입하고 시작하기"}
        </button>

        <button onClick={onGoLogin} className="text-center text-sm font-bold text-slate-500 py-2">
          이미 계정이 있으신가요? <span className="underline text-indigo-600">로그인</span>
        </button>
      </div>
    </div>
  );
}

// ============================================================
// 화면 2-2: 비밀번호 찾기 (아이디 확인 → 이름·학년·악기로 본인확인)
// ============================================================
function ForgotPasswordScreen({ initialUsername, onGoLogin }) {
  const [step, setStep] = useState("username"); // username | verify | done
  const [username, setUsername] = useState(initialUsername || "");
  const [name, setName] = useState("");
  const [grade, setGrade] = useState(GRADES[0]);
  const [instrument, setInstrument] = useState(INSTRUMENTS[0]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleFindAccount = async () => {
    if (!username.trim()) return;
    setLoading(true);
    setError("");
    try {
      await fetchResetVerifyInfo(username.trim());
      setStep("verify");
    } catch (e) {
      setError(e.message || "가입 정보를 찾을 수 없어요.");
    }
    setLoading(false);
  };

  const handleVerify = async () => {
    if (!name.trim()) {
      setError("이름을 입력해주세요.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      await verifyIdentityAndRequestReset(username.trim(), { name: name.trim(), grade, instrument });
      setStep("done");
    } catch (e) {
      setError(e.message || "본인확인에 실패했어요.");
    }
    setLoading(false);
  };

  const fieldWrap =
    "flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-indigo-400 transition";
  const selectCls = "flex-1 bg-transparent outline-none text-slate-800 text-sm appearance-none";

  return (
    <div
      className="absolute inset-0 flex flex-col px-6 pt-6 pb-8 overflow-y-auto"
      style={{ background: APP_BG }}
    >
      <button
        onClick={onGoLogin}
        aria-label="뒤로"
        className="w-9 h-9 flex items-center justify-center rounded-xl text-slate-500 -ml-1 mb-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      >
        <ChevronLeft size={22} />
      </button>

      <div className="mb-6">
        <h2 className="text-xl font-black text-slate-800">비밀번호 찾기</h2>
        <p className="text-sm text-slate-500 mt-1">
          {step === "username" && "먼저 아이디를 입력해주세요"}
          {step === "verify" && "본인확인을 위해 가입 시 정보를 정확히 선택해주세요"}
          {step === "done" && "본인확인이 완료됐어요"}
        </p>
      </div>

      {step === "username" && (
        <div className="flex flex-col gap-3">
          <div className={fieldWrap}>
            <User size={18} className="text-slate-400 shrink-0" />
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="아이디"
              maxLength={20}
              autoCapitalize="none"
              className="flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm"
            />
          </div>
          {error && <p className="text-xs text-rose-500 px-1">{error}</p>}
          <button
            onClick={handleFindAccount}
            disabled={!username.trim() || loading}
            className={`mt-2 flex items-center justify-center gap-2 rounded-2xl py-4 font-bold text-sm transition ${
              username.trim() && !loading
                ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200 active:scale-[0.98]"
                : "bg-slate-200 text-slate-400"
            }`}
          >
            {loading ? <Loader2 size={18} className="animate-spin" /> : "다음"}
          </button>
        </div>
      )}

      {step === "verify" && (
        <div className="flex flex-col gap-3">
          <div className={fieldWrap}>
            <User size={18} className="text-slate-400 shrink-0" />
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="가입할 때 입력한 이름"
              maxLength={20}
              className="flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm"
            />
          </div>
          <div className={fieldWrap}>
            <GraduationCap size={18} className="text-slate-400 shrink-0" />
            <select value={grade} onChange={(e) => setGrade(e.target.value)} className={selectCls}>
              {GRADES.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
          </div>
          <div className={fieldWrap}>
            <Music size={18} className="text-slate-400 shrink-0" />
            <select value={instrument} onChange={(e) => setInstrument(e.target.value)} className={selectCls}>
              {INSTRUMENTS.map((i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>
          </div>

          {error && <p className="text-xs text-rose-500 px-1">{error}</p>}

          <button
            onClick={handleVerify}
            disabled={loading}
            className={`mt-2 flex items-center justify-center gap-2 rounded-2xl py-4 font-bold text-sm transition ${
              !loading
                ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200 active:scale-[0.98]"
                : "bg-slate-200 text-slate-400"
            }`}
          >
            {loading ? <Loader2 size={18} className="animate-spin" /> : "본인확인 완료"}
          </button>
        </div>
      )}

      {step === "done" && (
        <div className="flex flex-col items-center text-center gap-4 mt-6">
          <div className="w-16 h-16 rounded-3xl bg-emerald-50 flex items-center justify-center">
            <Check size={28} className="text-emerald-500" />
          </div>
          <div>
            <p className="text-sm font-bold text-slate-700">재설정 요청이 접수됐어요</p>
            <p className="text-xs text-slate-500 mt-2 leading-relaxed">
              비밀번호 재설정은 클럽 관리자가 확인 후 처리해줘요.
              <br />
              관리자에게 아이디 <span className="font-bold text-slate-700">{username}</span>로
              문의해주세요.
            </p>
          </div>
          <button
            onClick={onGoLogin}
            className="mt-2 px-6 py-3 rounded-2xl bg-slate-100 text-slate-600 text-sm font-bold"
          >
            로그인 화면으로
          </button>
        </div>
      )}
    </div>
  );
}
// ============================================================
// [탭 1] 예약 — 방 선택 + 날짜 이동 + 시간 슬롯 그리드
// ============================================================
function ReserveSlots({ nickname, isAdmin, reservations, closures, bookingOpenConfig, onReserve, onCancel, onCancelSeries, date, setDate, onBack }) {
  const [roomId, setRoomId] = useState(ROOMS[0].id);
  const [pendingSlot, setPendingSlot] = useState(null); // 예약 확인 모달용
  const [selectedReason, setSelectedReason] = useState(REASONS[0].id); // 예약 사유 단일 선택
  const [recurring, setRecurring] = useState(false); // 매주 반복 예약 체크
  const [showRecurringConfirm, setShowRecurringConfirm] = useState(false); // 반복 예약 경고 확인창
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
  const maxDate = useMemo(() => addDays(todayStart, isAdmin ? 180 : 35), [todayStart, isAdmin]); // 관리자는 약 6개월 앞까지

  const dateKey = toDateKey(date);
  const room = ROOMS.find((r) => r.id === roomId);
  const dayMap = reservations?.[roomId]?.[dateKey] || {};

  // 보고 있는 날짜가 속한 주의 오픈 정보
  const weekOpen = isBookingOpen(date, now, bookingOpenConfig);
  const openTime = getBookingOpenTime(date, bookingOpenConfig);
  const countdown = formatCountdown(openTime, now);
  const weekStart = getWeekStart(date);
  const weekEnd = getWeekEnd(date);

  const canGoPrev = dateKey > toDateKey(todayStart);
  const canGoNext = dateKey < toDateKey(maxDate);

  // 이 방·이 날짜가 관리자에 의해 휴관 처리됐는지
  const closure = findClosure(closures, roomId, dateKey);

  // 슬롯 하나의 상태 판정: mine / taken / past / locked / closed(휴관) / available
  // 관리자는 오픈 전(locked) 기간이어도 예약 가능 — 단, 휴관은 예외 없이 막음
  const getSlotState = (slot) => {
    const res = dayMap[slot.id];
    if (res) return res.owner === nickname ? "mine" : "taken";
    const slotStart = new Date(date);
    slotStart.setHours(slot.start, 0, 0, 0);
    if (slotStart.getTime() <= now.getTime()) return "past";
    if (closure) return "closed";
    if (!weekOpen && !isAdmin) return "locked";
    return "available";
  };

  const confirmReserve = () => {
    if (!pendingSlot) return;
    onReserve(roomId, dateKey, pendingSlot.id, selectedReason);
    setPendingSlot(null);
  };

  // 매주 반복 예약: 이번 주 포함 4주치를 순서대로 예약 시도 (일부가 이미 차 있어도 나머지는 진행)
  const confirmRecurringReserve = async () => {
    if (!pendingSlot) return;
    const seriesId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const weekDates = [0, 1, 2, 3].map((i) => addDays(date, i * 7));
    const myUid = auth.currentUser?.uid;
    let successCount = 0;
    const failedByOthers = [];
    const failedByMine = [];
    for (let i = 0; i < weekDates.length; i++) {
      const dk = toDateKey(weekDates[i]);
      const result = await onReserve(
        roomId,
        dk,
        pendingSlot.id,
        selectedReason,
        { recurring: true, seriesId },
        { silent: true }
      );
      if (result?.committed) {
        successCount++;
      } else {
        const conflictOwnerUid = result?.snapshot?.val()?.ownerUid;
        if (conflictOwnerUid && conflictOwnerUid === myUid) failedByMine.push(i + 1);
        else failedByOthers.push(i + 1);
      }
    }
    setShowRecurringConfirm(false);
    setPendingSlot(null);
    if (failedByOthers.length > 0 || failedByMine.length > 0) {
      const parts = [`${successCount}주 예약이 완료됐어요.`];
      if (failedByOthers.length > 0) parts.push(`${failedByOthers.join(", ")}주차는 이미 다른 분이 예약해서 건너뛰었어요.`);
      if (failedByMine.length > 0) parts.push(`${failedByMine.join(", ")}주차는 이미 본인이 예약하신 상태라 건너뛰었어요.`);
      alert(parts.join(" "));
    }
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
      {/* 날짜 이동 */}
      <div className="px-4 pt-4 pb-2 shrink-0">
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

      {/* 방 선택 — 크고 넓은 2칸 버튼 */}
      <div className="px-4 pb-2 shrink-0">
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

      {/* 오픈 상태 배너 — 고른 방이 휴관이면 휴관 안내가 우선(관리자도 예외 없이 막힘) */}
      <div className="px-4 pb-2 shrink-0">
        {closure ? (
          <div
            className="flex items-center gap-2.5 rounded-2xl px-4 py-3 bg-rose-50 ring-1 ring-rose-200"
            role="status"
          >
            <Construction size={18} className="text-rose-600 shrink-0" />
            <p className="text-sm font-bold text-rose-800">이 날은 예약이 제한돼요</p>
          </div>
        ) : weekOpen ? (
          <div
            className="flex items-center gap-2.5 rounded-2xl px-4 py-3 bg-emerald-50 ring-1 ring-emerald-200"
            role="status"
          >
            <Check size={18} className="text-emerald-600 shrink-0" />
            <p className="text-sm font-bold text-emerald-800">예약이 열려 있어요</p>
          </div>
        ) : isAdmin ? (
          <div
            className="flex items-start gap-2.5 rounded-2xl px-4 py-3 bg-indigo-50 ring-1 ring-indigo-200"
            role="status"
          >
            <ShieldCheck size={18} className="text-indigo-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-indigo-800">관리자 권한으로 미리 예약할 수 있어요</p>
              <p className="text-xs text-indigo-700 mt-0.5">
                일반 회원은 {formatOpenMoment(openTime)}부터 예약할 수 있어요
              </p>
            </div>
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
                {formatOpenMoment(openTime)} 오픈
                {countdown && <span className="font-bold"> · {countdown}</span>}
              </p>
            </div>
          </div>
        )}
        {closure ? (
          <p className="text-[11px] text-rose-600 mt-1.5 px-1">
            {closure.reason || "관리자에 의해 휴관 처리됐어요."}
          </p>
        ) : (
          <p className="text-[11px] text-slate-400 mt-1.5 px-1">
            예약은 {formatOpenRuleLabel(bookingOpenConfig)}에 다음 한 주(월~일)가 함께 열려요.
          </p>
        )}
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
              closed: "bg-rose-50 ring-1 ring-rose-200",
              past: "bg-slate-50 ring-1 ring-slate-100",
            }[state];

            const timeColor = {
              available: "text-slate-800",
              mine: "text-white",
              taken: "text-slate-500",
              locked: "text-amber-800",
              closed: "text-rose-700",
              past: "text-slate-400",
            }[state];

            const ariaLabel = `${slot.start}시부터 ${slot.start + 1}시, ${
              {
                available: "예약 가능",
                mine: "내 예약, 누르면 취소",
                taken: `예약 마감, ${reservationOwnerLabel(res)}`,
                locked: "오픈 예정",
                closed: `휴관: ${closure?.reason || ""}`,
                past: "지난 시간",
              }[state]
            }`;

            return (
              <button
                key={slot.id}
                onClick={() => {
                  if (state === "available") {
                    setPendingSlot(slot);
                    setSelectedReason(REASONS[0].id);
                    setRecurring(false);
                  }
                  else if (state === "mine") setPendingCancel({ ...slot, recurring: !!res?.recurring, seriesId: res?.seriesId || null });
                }}
                disabled={!tappable}
                aria-label={ariaLabel}
                className={`flex items-center justify-between rounded-2xl px-4 py-4 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 enabled:active:scale-[0.99] ${styleByState}`}
              >
                <div className="flex items-center gap-3">
                  {state === "locked" ? (
                    <Lock size={17} className="text-amber-500 shrink-0" />
                  ) : state === "closed" ? (
                    <Construction size={17} className="text-rose-500 shrink-0" />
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
                  <span className="flex items-center gap-1.5 text-xs font-bold text-white">
                    {res?.reason && (
                      <span className={`w-2 h-2 rounded-full ${reasonOf(res.reason).dot}`} aria-hidden="true" />
                    )}
                    내 예약 <Trash2 size={14} />
                  </span>
                ) : state === "taken" ? (
                  <span className="flex items-center gap-1.5 text-xs font-bold text-slate-500">
                    {res?.reason && (
                      <span className={`w-2 h-2 rounded-full ${reasonOf(res.reason).dot}`} aria-hidden="true" />
                    )}
                    <span className="text-base leading-none">{res.avatar || "🧑‍💻"}</span>
                    {reservationOwnerLabel(res)}
                    {res.recurring && <span className="opacity-70">(정기)</span>}
                  </span>
                ) : state === "available" ? (
                  <span className="flex items-center gap-1 text-xs font-bold text-indigo-600">
                    예약 <Plus size={14} />
                  </span>
                ) : state === "locked" ? (
                  <span className="text-xs font-bold text-amber-600">오픈 예정</span>
                ) : state === "closed" ? (
                  <span className="text-xs font-bold text-rose-600">휴관</span>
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
          {/* 작은 화면에서도 예약하기 버튼이 잘리지 않도록
              제목·본문·버튼을 세로 3단으로 나누고 가운데만 스크롤시킨다 */}
          <div
            className="w-full max-h-[96%] flex flex-col bg-white rounded-t-3xl animate-[slideUp_.2s_ease]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 px-6 pt-6 pb-1">
              <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />
              <h3 className="text-lg font-bold text-slate-800">이 시간에 예약할까요?</h3>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-2">
              <div className="mt-4 flex flex-col gap-2 bg-slate-50 rounded-2xl p-4 text-sm">
                <Row label="동아리방" value={room?.name} />
                <Row label="날짜" value={formatHeaderDate(date)} />
                <Row label="시간" value={pendingSlot.label} />
              </div>

              {/* 예약 사유 (단일 선택) */}
              <p className="text-xs font-bold text-slate-500 mt-4 mb-2 px-1">예약 사유</p>
              <div
                role="radiogroup"
                aria-label="예약 사유 선택"
                className="flex flex-col gap-1.5 bg-slate-50 rounded-2xl p-2"
              >
                {REASONS.map((r) => {
                  const checked = selectedReason === r.id;
                  return (
                    <button
                      key={r.id}
                      role="radio"
                      aria-checked={checked}
                      onClick={() => setSelectedReason(r.id)}
                      className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                        checked ? "bg-white ring-1 ring-indigo-300" : "hover:bg-white/60"
                      }`}
                    >
                      {/* 단일 선택 라디오 동그라미 */}
                      <span
                        className={`w-5 h-5 rounded-full shrink-0 flex items-center justify-center ring-1 ${
                          checked ? "ring-indigo-500" : "ring-slate-300"
                        }`}
                      >
                        {checked && <span className={`w-2.5 h-2.5 rounded-full ${r.dot}`} />}
                      </span>
                      <span className={`w-2 h-2 rounded-full shrink-0 ${r.dot}`} aria-hidden="true" />
                      <span className={`text-sm font-semibold ${checked ? "text-slate-800" : "text-slate-600"}`}>
                        {r.label}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* 매주 반복 예약 체크박스 */}
              <button
                type="button"
                role="checkbox"
                aria-checked={recurring}
                onClick={() => setRecurring((v) => !v)}
                className={`w-full flex items-center gap-3 rounded-2xl px-3 py-3 mt-3 ring-1 transition ${
                  recurring ? "bg-indigo-50 ring-indigo-300" : "bg-slate-50 ring-slate-200"
                }`}
              >
                <span
                  className={`w-5 h-5 rounded-md shrink-0 flex items-center justify-center ring-1 ${
                    recurring ? "bg-indigo-600 ring-indigo-600" : "bg-white ring-slate-300"
                  }`}
                >
                  {recurring && <Check size={13} className="text-white" />}
                </span>
                <span className="text-sm font-semibold text-slate-700 text-left">
                  매 주 이 시간 예약하기
                </span>
              </button>
            </div>

            <div className="shrink-0 px-6 pt-3 pb-8 border-t border-slate-100 flex gap-3">
              <button
                onClick={() => setPendingSlot(null)}
                className="flex-1 py-4 rounded-2xl bg-slate-100 text-slate-700 font-bold text-sm active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
              >
                닫기
              </button>
              <button
                onClick={() => {
                  if (recurring) setShowRecurringConfirm(true);
                  else confirmReserve();
                }}
                className="flex-1 py-4 rounded-2xl bg-indigo-600 text-white font-bold text-sm shadow-lg shadow-indigo-200 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
              >
                예약하기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 반복 예약 경고 확인창 */}
      <ConfirmSheet
        open={showRecurringConfirm}
        title="매주 반복 예약할까요?"
        desc={
          pendingSlot
            ? `해당 예약이 4주 동안 매주 ${WEEKDAYS[date.getDay()]}요일 ${pendingSlot.label}에 자동으로 추가돼요.`
            : ""
        }
        confirmLabel="확인"
        onConfirm={confirmRecurringReserve}
        onClose={() => setShowRecurringConfirm(false)}
      />

      {/* 취소 확인창 */}
      <ConfirmSheet
        open={!!pendingCancel}
        title={pendingCancel?.recurring ? "정기예약 전체를 취소할까요?" : "이 예약을 취소할까요?"}
        desc={
          pendingCancel
            ? pendingCancel.recurring
              ? `${room?.name} · ${pendingCancel.label} · 이 정기예약은 4주 전체가 함께 취소돼요.`
              : `${room?.name} · ${formatHeaderDate(date)} · ${pendingCancel.label}`
            : ""
        }
        confirmLabel={pendingCancel?.recurring ? "전체 취소" : "예약 취소"}
        onConfirm={() => {
          if (pendingCancel.recurring && pendingCancel.seriesId) {
            onCancelSeries(pendingCancel.seriesId);
          } else {
            onCancel(roomId, dateKey, pendingCancel.id);
          }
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
// tone: danger(기본, 되돌릴 수 없는 동작) | primary(그냥 진행하는 동작)
function ConfirmSheet({ open, title, desc, confirmLabel = "확인", tone = "danger", onConfirm, onClose }) {
  if (!open) return null;
  const confirmCls =
    tone === "primary"
      ? "bg-indigo-600 shadow-indigo-200 focus-visible:ring-indigo-500"
      : "bg-rose-600 shadow-rose-200 focus-visible:ring-rose-500";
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
            className={`flex-1 py-4 rounded-2xl text-white font-bold text-sm shadow-lg active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ${confirmCls}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// 도움말 & 문의 챗봇 위젯 (로그인 화면 / 메인 화면 우하단 동그라미)
// ============================================================
const HELP_FAQ = [
  { q: "회원가입은 어떻게 하나요?", a: "로그인 화면에서 '회원가입'을 눌러 이름·학년·악기·아이디·비밀번호를 입력하면 바로 가입돼요." },
  { q: "예약은 어떻게 하나요?", a: "메뉴에서 '예약하기'를 눌러 요일을 고르고, 방과 시간을 선택한 뒤 사유를 골라 예약하면 돼요. 예약은 매주 정해진 시각에 다음 한 주가 함께 열려요." },
  { q: "예약을 취소하려면?", a: "'예약하기'에서 내 예약(파란 슬롯)을 누르거나, '예약 확인하기'에서 취소 버튼을 누르면 확인창이 뜨고, 확인하면 취소돼요." },
  { q: "매주 반복 예약도 되나요?", a: "예약할 때 '매 주 이 시간 예약하기'를 체크하면 같은 요일·시간으로 4주치가 한 번에 예약돼요." },
  { q: "캘린더는 어떻게 쓰나요?", a: "메뉴의 '캘린더 보기'에서 행사(초록)·시험(청록)·예약(빨강)을 색으로 구분해 볼 수 있어요. 날짜를 누르면 그날 일정이 팝업으로 뜨고, '수정하기'로 행사·시험을 추가·수정할 수 있어요(예약은 예약 화면에서만 변경 가능)." },
  { q: "알림 탭은 뭔가요?", a: "오늘부터 예정된 내 예약과 앞으로 2주 안의 행사·시험을 모아 보여줘요. 실제 휴대폰 푸시 알림은 아직 지원하지 않고, 앱 안에서 확인하는 알림 목록이에요." },
  { q: "내 정보에서는 뭘 할 수 있나요?", a: "프로필 수정(아이디·학년·악기 변경, 이름은 고정), 비밀번호 변경, 알림 수신 여부 설정, 계정 삭제, 로그아웃을 할 수 있어요." },
  { q: "비밀번호를 잊어버렸어요", a: "로그인을 2번 틀리면 '비밀번호를 잊어버리셨나요?' 링크가 나타나요. 아이디와 본인 정보(이름·학년·악기)를 확인하면 관리자에게 재설정 요청이 접수돼요." },
  { q: "휴면 계정이 뭔가요?", a: "활동이 뜸한 회원은 관리자가 휴면 처리할 수 있어요. 휴면 상태에서는 조회는 되지만 새 예약은 할 수 없으니, 다시 쓰고 싶으면 관리자에게 문의해주세요." },
];

// kind: "support"(일반 문의) | "bug"(버그 제보) — 저장되는 위치만 다르고 나머지 로직은 동일
async function sendHelpMessage(kind, { nickname, contact, message }) {
  const path = kind === "bug" ? "clubRoomScheduler/bugReports" : "clubRoomScheduler/supportMessages";
  const listRef = ref(db, path);
  const newRef = push(listRef); // 로컬에서 즉시 고유 키 생성 → 나중에 답변 확인용으로 기억해둠
  await set(newRef, {
    from: nickname || contact || "익명",
    message,
    uid: auth.currentUser?.uid || null,
    createdAt: Date.now(),
  });
  return newRef.key;
}

// 이 기기에서 보낸 문의/버그제보 id들을 기억해뒀다가, 위젯을 다시 열 때 답변이 달렸는지 확인하는 데 씀
const MY_INQUIRIES_KEY = "clubroom_my_inquiries";
const loadMyInquiryIds = () => {
  try {
    const raw = localStorage.getItem(MY_INQUIRIES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};
const saveMyInquiryIds = (entries) => {
  try {
    localStorage.setItem(MY_INQUIRIES_KEY, JSON.stringify(entries.slice(-30)));
  } catch {
    /* 무시 */
  }
};
const addMyInquiryId = (kind, id) => {
  if (!id) return;
  saveMyInquiryIds([...loadMyInquiryIds(), { kind, id }]);
};

// ---------- PWA 설치 안내 배너 ----------
// 카카오톡 등 인앱 브라우저나, 매니페스트 설치를 지원하지 않는 브라우저(데스크톱 파이어폭스)를
// 감지해서, "홈 화면에 추가"가 아예 불가능한 상황임을 미리 안내한다.
function detectPwaInstallBlock() {
  if (typeof navigator === "undefined") return { blocked: false };

  // 이미 설치된 PWA로 실행 중이면 안내할 필요 없음
  const isStandalone =
    (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
    window.navigator.standalone === true;
  if (isStandalone) return { blocked: false };

  const ua = navigator.userAgent || "";

  // 자주 쓰는 인앱 브라우저(웹뷰) 목록 — 엔진은 같아도 "홈 화면에 추가" UI 자체가 빠져 있음
  const IN_APP_PATTERNS = [
    { name: "카카오톡", re: /KAKAOTALK/i },
    { name: "인스타그램", re: /Instagram/i },
    { name: "페이스북", re: /FBAN|FBAV|FB_IAB/i },
    { name: "라인", re: /\bLine\// },
    { name: "네이버 앱", re: /NAVER\(inapp/i },
    { name: "밴드", re: /BAND\// },
  ];
  const matched = IN_APP_PATTERNS.find((p) => p.re.test(ua));
  if (matched) return { blocked: true, reason: "inapp", appName: matched.name };

  // 데스크톱 파이어폭스는 매니페스트 기반 설치를 지원하지 않음(확장 프로그램 필요)
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isDesktop = !isIOS && !isAndroid;
  const isFirefox = /Firefox/i.test(ua) && !/FxiOS/i.test(ua);
  if (isDesktop && isFirefox) return { blocked: true, reason: "desktop-firefox" };

  return { blocked: false };
}

function PwaInstallGuideBanner() {
  const ctx = useMemo(() => detectPwaInstallBlock(), []);
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);

  if (dismissed || !ctx.blocked) return null;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* 클립보드 접근 실패 시 무시(구형 브라우저 등) */
    }
  };

  const message =
    ctx.reason === "inapp"
      ? `${ctx.appName} 안에서는 앱 설치가 안 돼요. 오른쪽 위 메뉴(⋯)에서 "다른 브라우저로 열기"를 선택해주세요.`
      : "이 브라우저에서는 홈 화면 설치가 지원되지 않아요. 크롬이나 엣지로 열면 설치할 수 있어요.";

  return (
    <div className="relative z-40 mx-4 mt-3 mb-1 bg-amber-50 ring-1 ring-amber-200 rounded-2xl px-4 py-3 shadow-sm shrink-0">
      <div className="flex items-start gap-2">
        <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold text-amber-800">앱 설치가 안 되는 화면이에요</p>
          <p className="text-[11px] text-amber-700 mt-1 leading-relaxed">{message}</p>
          <div className="flex items-center gap-2 mt-2">
            <button
              onClick={handleCopyLink}
              className="text-[11px] font-bold text-white bg-amber-600 px-3 py-1.5 rounded-lg active:scale-95"
            >
              {copied ? "복사됐어요!" : "링크 복사하기"}
            </button>
            <button
              onClick={() => setDismissed(true)}
              className="text-[11px] font-bold text-amber-600 px-2 py-1.5"
            >
              닫기
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function HelpChatWidget({ nickname }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("support"); // support(일반 문의) | bug(버그 제보)
  const [messages, setMessages] = useState([
    { sender: "bot", text: "안녕하세요! 무엇을 도와드릴까요? 아래 버튼을 눌러보시거나, 궁금한 점을 직접 남겨 관리자에게 보낼 수 있어요." },
  ]);
  const [input, setInput] = useState("");
  const [contact, setContact] = useState("");
  const [sending, setSending] = useState(false);

  const askFaq = (item) => {
    setMessages((m) => [...m, { sender: "user", text: item.q }, { sender: "bot", text: item.a }]);
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || sending) return;
    setMessages((m) => [...m, { sender: "user", text }]);
    setInput("");
    setSending(true);
    try {
      const id = await sendHelpMessage(mode, { nickname, contact: contact.trim(), message: text });
      addMyInquiryId(mode, id);
      setMessages((m) => [
        ...m,
        {
          sender: "bot",
          text:
            mode === "bug"
              ? "버그 제보가 접수됐어요. 확인 후 조치할게요. 알려주셔서 감사해요!"
              : "문의가 접수됐어요. 관리자가 확인 후 답변드릴게요.",
        },
      ]);
    } catch {
      setMessages((m) => [...m, { sender: "bot", text: "접수에 실패했어요. 잠시 후 다시 시도해주세요." }]);
    }
    setSending(false);
  };

  // 위젯을 열 때마다, 이 기기에서 과거에 보낸 문의/버그제보 중 답변이 달린 게 있는지 확인
  useEffect(() => {
    if (!open) return;
    const entries = loadMyInquiryIds();
    if (entries.length === 0) return;
    let cancelled = false;
    (async () => {
      const stillPending = [];
      for (const entry of entries) {
        const path = entry.kind === "bug" ? "bugReports" : "supportMessages";
        try {
          const snap = await get(ref(db, `clubRoomScheduler/${path}/${entry.id}`));
          const val = snap.val();
          if (val && val.reply) {
            if (!cancelled) {
              const prefix = entry.kind === "bug" ? "[버그 제보 답변]" : "[관리자 답변]";
              setMessages((m) => [...m, { sender: "bot", text: `${prefix} ${val.reply}` }]);
            }
          } else if (val) {
            stillPending.push(entry); // 아직 답변 전 — 계속 지켜봄
          }
          // val이 없으면(관리자가 처리 완료로 지움) 더 이상 추적하지 않음
        } catch {
          stillPending.push(entry); // 조회 실패 시 다음에 다시 시도
        }
      }
      if (!cancelled) saveMyInquiryIds(stillPending);
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-label="도움말 및 문의 열기"
        className="absolute bottom-6 right-6 w-14 h-14 rounded-full bg-indigo-600 text-white shadow-lg shadow-indigo-300/50 flex items-center justify-center active:scale-95 z-40"
      >
        <MessageCircle size={26} />
      </button>

      {open && (
        <div
          className="absolute inset-0 z-50 flex items-end justify-center bg-black/40"
          role="dialog"
          aria-modal="true"
          aria-label="도움말 및 문의"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full bg-white rounded-t-3xl flex flex-col animate-[slideUp_.2s_ease]"
            style={{ maxHeight: "82%" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-slate-100 shrink-0">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-indigo-50 flex items-center justify-center">
                  <Bot size={18} className="text-indigo-600" />
                </div>
                <p className="text-base font-black text-slate-800">도움말 & 문의</p>
              </div>
              <button
                onClick={() => setOpen(false)}
                aria-label="닫기"
                className="w-8 h-8 flex items-center justify-center rounded-full text-slate-400 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-2">
              {messages.map((m, i) => (
                <div key={i} className={`flex ${m.sender === "user" ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                      m.sender === "user" ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {m.text}
                  </div>
                </div>
              ))}
            </div>

            <div className="px-4 pb-2 pt-1 shrink-0 flex flex-wrap gap-1.5">
              {HELP_FAQ.map((item, idx) => (
                <button
                  key={idx}
                  onClick={() => askFaq(item)}
                  className="text-xs font-semibold text-indigo-600 bg-indigo-50 px-3 py-1.5 rounded-full active:scale-95"
                >
                  {item.q}
                </button>
              ))}
            </div>

            <div className="px-4 pb-5 pt-2 border-t border-slate-100 shrink-0">
              {/* 일반 문의 / 버그 제보 모드 전환 */}
              <div className="grid grid-cols-2 gap-1.5 bg-slate-100 rounded-xl p-1 mb-2.5">
                <button
                  onClick={() => setMode("support")}
                  className={`py-2 rounded-lg text-xs font-bold transition ${
                    mode === "support" ? "bg-white text-indigo-600 shadow-sm" : "text-slate-500"
                  }`}
                >
                  일반 문의
                </button>
                <button
                  onClick={() => setMode("bug")}
                  className={`py-2 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1 ${
                    mode === "bug" ? "bg-white text-rose-600 shadow-sm" : "text-slate-500"
                  }`}
                >
                  🐛 버그 제보
                </button>
              </div>

              {!nickname && (
                <input
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  placeholder="이름 또는 연락처 (선택)"
                  className="w-full mb-2 bg-slate-50 rounded-xl px-3 py-2 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
                />
              )}
              <div className="flex items-center gap-2">
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSend();
                  }}
                  placeholder={
                    mode === "bug"
                      ? "어떤 화면에서 무슨 문제가 있었는지 적어주세요"
                      : "관리자에게 궁금한 점을 남겨보세요"
                  }
                  className="flex-1 bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
                />
                <button
                  onClick={handleSend}
                  disabled={!input.trim() || sending}
                  aria-label="전송"
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    !input.trim() || sending
                      ? "bg-slate-200 text-slate-400"
                      : mode === "bug"
                      ? "bg-rose-600 text-white active:scale-95"
                      : "bg-indigo-600 text-white active:scale-95"
                  }`}
                >
                  <Send size={16} />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const mdShort = (dateKey) => `${dateKey.slice(5, 7).replace(/^0/, "")}월 ${dateKey.slice(8, 10).replace(/^0/, "")}일`;

// ============================================================
// 내 예약 수정 시트 — 같은 날짜 안에서 동아리방·시간·사유를 바꾼다.
// 날짜 자체를 옮기는 건 예약 오픈 규칙과 얽히므로 취소 후 다시 예약하도록 안내한다.
// 정기예약은 아직 지나지 않은 날짜 전체에 한꺼번에 적용된다.
// ============================================================
function EditReservationSheet({ group, reservations, closures, saving, onSave, onClose }) {
  const editDates = group.editDates;
  const origin = editDates[0];
  const [roomId, setRoomId] = useState(origin.roomId);
  const [slotId, setSlotId] = useState(origin.slotId);
  const [reason, setReason] = useState(group.reason);
  const now = useMemo(() => new Date(), []);

  // 이 그룹이 이미 쓰고 있는 자리는 충돌로 보지 않는다(제자리에 그대로 두는 경우)
  const ownSpots = useMemo(
    () => new Set(editDates.map((d) => `${d.roomId}|${d.dateKey}|${d.slotId}`)),
    [editDates]
  );

  // 고른 방 기준으로 시간별 상태를 판정. 그룹의 모든 날짜에서 쓸 수 있어야 선택 가능.
  const slotBlockReason = useMemo(() => {
    const out = {};
    SLOTS.forEach((slot) => {
      let blocked = null;
      for (const d of editDates) {
        if (findClosure(closures, roomId, d.dateKey)) {
          blocked = "휴관";
          break;
        }
        if (slotDateTime(d.dateKey, slot.start) <= now) {
          blocked = "지난 시간";
          break;
        }
        if (!ownSpots.has(`${roomId}|${d.dateKey}|${slot.id}`) && reservations?.[roomId]?.[d.dateKey]?.[slot.id]) {
          blocked = "예약 마감";
          break;
        }
      }
      out[slot.id] = blocked;
    });
    return out;
  }, [roomId, editDates, closures, reservations, ownSpots, now]);

  const changed = roomId !== origin.roomId || slotId !== origin.slotId || reason !== group.reason;
  const canSave = changed && !slotBlockReason[slotId] && !saving;

  return (
    <div
      className="absolute inset-0 z-30 flex items-end justify-center bg-black/40"
      role="dialog"
      aria-modal="true"
      aria-label="예약 수정"
      onClick={onClose}
    >
      {/* 화면보다 내용이 길어도 제목과 저장 버튼은 항상 보이도록
          제목·본문·버튼을 세로 3단으로 나누고 가운데만 스크롤시킨다 */}
      <div
        className="w-full max-h-[96%] flex flex-col bg-white rounded-t-3xl animate-[slideUp_.2s_ease]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 고정 제목 */}
        <div className="shrink-0 px-6 pt-6 pb-3">
          <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />
          <h3 className="text-lg font-bold text-slate-800">예약 수정</h3>
          <p className="text-sm text-slate-500 mt-1">
            {group.recurring
              ? `정기예약 · 남은 ${editDates.length}일에 함께 적용돼요`
              : `${mdShort(origin.dateKey)} 예약을 바꿔요`}
          </p>
        </div>

        {/* 스크롤되는 본문 */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-2">
          {/* 동아리방 */}
          <p className="text-xs font-bold text-slate-500 mt-2 mb-2 px-1">동아리방</p>
          <div className="grid grid-cols-2 gap-2.5" role="tablist" aria-label="동아리방 선택">
            {ROOMS.map((r) => {
              const active = r.id === roomId;
              return (
                <button
                  key={r.id}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setRoomId(r.id)}
                  className={`flex items-center justify-center gap-2 rounded-2xl py-3.5 text-sm font-black transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-[0.99] ${
                    active ? "bg-indigo-600 text-white shadow-md shadow-indigo-200" : "bg-slate-50 text-slate-700 ring-1 ring-slate-200"
                  }`}
                >
                  {r.name}
                </button>
              );
            })}
          </div>

          {/* 시간 */}
          <p className="text-xs font-bold text-slate-500 mt-4 mb-2 px-1">시간</p>
          {/* 안쪽에 또 스크롤을 만들면 시트 스크롤과 엉키므로 전체를 한 번에 펼친다 */}
          <div className="grid grid-cols-3 gap-1.5 bg-slate-50 rounded-2xl p-2">
            {SLOTS.map((slot) => {
              const blocked = slotBlockReason[slot.id];
              const active = slot.id === slotId;
              return (
                <button
                  key={slot.id}
                  onClick={() => !blocked && setSlotId(slot.id)}
                  disabled={!!blocked}
                  aria-pressed={active}
                  className={`flex flex-col items-start rounded-xl px-3 py-2 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                    active
                      ? "bg-indigo-600 text-white"
                      : blocked
                      ? "bg-slate-100 text-slate-300"
                      : "bg-white text-slate-700 ring-1 ring-slate-200 hover:ring-indigo-300"
                  }`}
                >
                  <span className="text-[13px] font-bold">{String(slot.start).padStart(2, "0")}:00</span>
                  {blocked && !active && <span className="text-[10px] font-semibold">{blocked}</span>}
                </button>
              );
            })}
          </div>

          {/* 예약 사유 */}
          <p className="text-xs font-bold text-slate-500 mt-4 mb-2 px-1">예약 사유</p>
          <div role="radiogroup" aria-label="예약 사유 선택" className="flex flex-col gap-1.5 bg-slate-50 rounded-2xl p-2">
            {REASONS.map((r) => {
              const checked = reason === r.id;
              return (
                <button
                  key={r.id}
                  role="radio"
                  aria-checked={checked}
                  onClick={() => setReason(r.id)}
                  className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                    checked ? "bg-white ring-1 ring-indigo-300" : "hover:bg-white/60"
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full shrink-0 flex items-center justify-center ring-1 ${
                      checked ? "ring-indigo-500" : "ring-slate-300"
                    }`}
                  >
                    {checked && <span className={`w-2.5 h-2.5 rounded-full ${r.dot}`} />}
                  </span>
                  <span className={`w-2 h-2 rounded-full shrink-0 ${r.dot}`} aria-hidden="true" />
                  <span className={`text-sm font-semibold ${checked ? "text-slate-800" : "text-slate-600"}`}>{r.label}</span>
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-slate-400 mt-3 px-1 leading-relaxed">
            날짜를 옮기고 싶다면 이 예약을 취소하고 예약하기에서 새로 잡아주세요.
          </p>
        </div>

        {/* 고정 버튼 */}
        <div className="shrink-0 px-6 pt-3 pb-8 border-t border-slate-100 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 py-4 rounded-2xl bg-slate-100 text-slate-700 font-bold text-sm active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            닫기
          </button>
          <button
            onClick={() => onSave({ roomId, slotId, reason })}
            disabled={!canSave}
            className={`flex-1 py-4 rounded-2xl font-bold text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              canSave ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200 active:scale-[0.98]" : "bg-slate-200 text-slate-400"
            }`}
          >
            {saving ? "저장 중…" : "저장하기"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================================
// [탭 2] 내 예약 — 내가 잡은 예약 모아보기
// ============================================================
function MyReservationsTab({ nickname, reservations, closures, onReserve, onCancel, onCancelSeries, onUpdateReason }) {
  const [pendingCancel, setPendingCancel] = useState(null); // 단일(비정기) 예약 취소 확인용
  const [groupSheet, setGroupSheet] = useState(null); // 정기예약 관리 시트 대상
  const [pendingDateCancel, setPendingDateCancel] = useState(null); // 그룹 내 특정 날짜만 취소 확인용
  const [pendingSeriesCancel, setPendingSeriesCancel] = useState(null); // 그룹 전체 취소 확인용
  const [editSheet, setEditSheet] = useState(null); // 수정 시트 대상 그룹
  const [savingEdit, setSavingEdit] = useState(false);

  // reservations 트리를 평탄화한 뒤, 정기예약(seriesId 공유)은 하나로 묶음
  const groups = useMemo(() => {
    const map = new Map();
    Object.entries(reservations || {}).forEach(([roomId, byDate]) => {
      Object.entries(byDate).forEach(([dateKey, bySlot]) => {
        Object.entries(bySlot).forEach(([slotId, res]) => {
          if (res.owner !== nickname) return;
          const room = ROOMS.find((r) => r.id === roomId);
          const slot = SLOTS.find((s) => s.id === slotId);
          const dateItem = {
            roomId,
            dateKey,
            slotId,
            roomName: room?.name,
            slotLabel: slot?.label,
            reason: res.reason || "etc",
          };
          const recurring = !!res.recurring && !!res.seriesId;
          const key = recurring ? `series-${res.seriesId}` : `single-${roomId}-${dateKey}-${slotId}`;
          if (!map.has(key)) {
            map.set(key, {
              key,
              recurring,
              seriesId: res.seriesId || null,
              roomName: room?.name,
              slotLabel: slot?.label,
              dates: [],
            });
          }
          map.get(key).dates.push(dateItem);
        });
      });
    });
    const list = Array.from(map.values());
    const now = new Date();
    list.forEach((g) => {
      g.dates.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
      // 아직 지나지 않은 날짜만 수정 대상 (지난 예약은 옮길 의미가 없음)
      g.editDates = g.dates.filter((d) => {
        const slot = SLOTS.find((s) => s.id === d.slotId);
        return slot && slotDateTime(d.dateKey, slot.start) > now;
      });
      // 카드에는 앞으로 다가올 날짜의 방·시간을 보여준다 (없으면 첫 날짜)
      const head = g.editDates[0] || g.dates[0];
      g.roomName = head.roomName;
      g.slotLabel = head.slotLabel;
      g.reason = head.reason;
    });
    return list.sort((a, b) => (a.dates[0]?.dateKey || "").localeCompare(b.dates[0]?.dateKey || ""));
  }, [reservations, nickname]);

  // 수정 저장: 자리를 옮길 때는 새 자리를 먼저 잡고(트랜잭션) 성공한 뒤에 원래 자리를 지운다.
  // 도중에 한 곳이라도 실패하면 새로 잡은 것들을 되돌려 예약이 사라지지 않게 한다.
  const applyEdit = async ({ roomId, slotId, reason }) => {
    const g = editSheet;
    if (!g) return;
    setSavingEdit(true);
    try {
      const extra = g.recurring && g.seriesId ? { recurring: true, seriesId: g.seriesId } : {};
      const moves = g.editDates.filter((d) => d.roomId !== roomId || d.slotId !== slotId);
      const stays = g.editDates.filter((d) => d.roomId === roomId && d.slotId === slotId);
      const created = [];
      for (const d of moves) {
        const result = await onReserve(roomId, d.dateKey, slotId, reason, extra, { silent: true });
        if (!result?.committed) {
          for (const c of created) await onCancel(roomId, c.dateKey, slotId);
          alert("방금 다른 분이 그 자리를 예약했어요. 다른 방이나 시간을 골라주세요.");
          return;
        }
        created.push(d);
      }
      for (const d of moves) await onCancel(d.roomId, d.dateKey, d.slotId);
      if (reason !== g.reason) {
        for (const d of stays) await onUpdateReason(d.roomId, d.dateKey, d.slotId, reason);
      }
      setEditSheet(null);
    } finally {
      setSavingEdit(false);
    }
  };

  if (groups.length === 0) {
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
        {groups.map((g) => (
          <div key={g.key} className="flex items-center justify-between bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-bold text-slate-800">{g.roomName}</span>
                {g.recurring && (
                  <span className="text-[10px] font-bold text-indigo-500 bg-indigo-50 px-1.5 py-0.5 rounded-md shrink-0">
                    정기 · {g.dates.length}주
                  </span>
                )}
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md shrink-0 ${reasonOf(g.reason).chipBg} ${
                    reasonOf(g.reason).chipText
                  }`}
                >
                  {reasonOf(g.reason).label}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {g.recurring
                  ? `${mdShort(g.dates[0].dateKey)} ~ ${mdShort(g.dates[g.dates.length - 1].dateKey)} · ${g.slotLabel}`
                  : `${mdShort(g.dates[0].dateKey)} · ${g.slotLabel}`}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {/* 아직 지나지 않은 예약만 수정할 수 있음 */}
              {g.editDates.length > 0 && (
                <button
                  onClick={() => setEditSheet(g)}
                  className="flex items-center gap-1 text-xs font-bold text-indigo-600 bg-indigo-50 px-3 py-2 rounded-xl active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                >
                  <Pencil size={13} /> 수정
                </button>
              )}
              <button
                onClick={() => (g.recurring ? setGroupSheet(g) : setPendingCancel(g.dates[0]))}
                className="flex items-center gap-1 text-xs font-bold text-rose-500 bg-rose-50 px-3 py-2 rounded-xl active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
              >
                <Trash2 size={13} /> 취소
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* 예약 수정 시트 */}
      {editSheet && (
        <EditReservationSheet
          key={editSheet.key}
          group={editSheet}
          reservations={reservations}
          closures={closures}
          saving={savingEdit}
          onSave={applyEdit}
          onClose={() => !savingEdit && setEditSheet(null)}
        />
      )}

      {/* 단일(비정기) 예약 취소 확인 */}
      <ConfirmSheet
        open={!!pendingCancel}
        title="이 예약을 취소할까요?"
        desc={pendingCancel ? `${pendingCancel.roomName} · ${mdShort(pendingCancel.dateKey)} · ${pendingCancel.slotLabel}` : ""}
        confirmLabel="예약 취소"
        onConfirm={() => {
          onCancel(pendingCancel.roomId, pendingCancel.dateKey, pendingCancel.slotId);
          setPendingCancel(null);
        }}
        onClose={() => setPendingCancel(null)}
      />

      {/* 정기예약 관리 시트: 전체 취소가 기본, 날짜별 개별 취소도 가능 */}
      {groupSheet && (
        <div
          className="absolute inset-0 z-20 flex items-end justify-center bg-black/40"
          onClick={() => setGroupSheet(null)}
        >
          <div
            className="w-full bg-white rounded-t-3xl px-6 pt-6 pb-8 animate-[slideUp_.2s_ease]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />
            <h3 className="text-lg font-bold text-slate-800">정기예약 관리</h3>
            <p className="text-sm text-slate-500 mt-1">{groupSheet.roomName} · {groupSheet.slotLabel}</p>

            <div className="mt-4 flex flex-col gap-2 max-h-48 overflow-y-auto">
              {groupSheet.dates.map((d) => (
                <div
                  key={`${d.dateKey}-${d.slotId}`}
                  className="flex items-center justify-between bg-slate-50 rounded-xl px-3.5 py-2.5"
                >
                  <span className="text-sm font-semibold text-slate-700">{mdShort(d.dateKey)}</span>
                  <button
                    onClick={() => setPendingDateCancel(d)}
                    className="text-xs font-bold text-rose-500 bg-rose-100 px-2.5 py-1.5 rounded-lg active:scale-95"
                  >
                    이 날짜만 취소
                  </button>
                </div>
              ))}
            </div>

            <button
              onClick={() => setPendingSeriesCancel(groupSheet)}
              className="w-full mt-5 py-4 rounded-2xl bg-rose-600 text-white font-bold text-sm shadow-lg shadow-rose-200 active:scale-[0.98]"
            >
              정기예약 전체 취소 ({groupSheet.dates.length}일)
            </button>
            <button
              onClick={() => setGroupSheet(null)}
              className="w-full mt-2 py-2.5 rounded-xl text-sm font-bold text-slate-400"
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {/* 그룹 내 특정 날짜만 취소 확인 */}
      <ConfirmSheet
        open={!!pendingDateCancel}
        title="이 날짜만 취소할까요?"
        desc={pendingDateCancel ? `${mdShort(pendingDateCancel.dateKey)} · ${pendingDateCancel.slotLabel}` : ""}
        confirmLabel="이 날짜 취소"
        onConfirm={() => {
          onCancel(pendingDateCancel.roomId, pendingDateCancel.dateKey, pendingDateCancel.slotId);
          setPendingDateCancel(null);
          setGroupSheet(null);
        }}
        onClose={() => setPendingDateCancel(null)}
      />

      {/* 정기예약 전체 취소 확인 (기본 동작) */}
      <ConfirmSheet
        open={!!pendingSeriesCancel}
        title="정기예약 전체를 취소할까요?"
        desc={
          pendingSeriesCancel
            ? `${pendingSeriesCancel.roomName} · ${pendingSeriesCancel.slotLabel} · ${pendingSeriesCancel.dates.length}일치가 모두 취소돼요.`
            : ""
        }
        confirmLabel="전체 취소"
        onConfirm={() => {
          onCancelSeries(pendingSeriesCancel.seriesId);
          setPendingSeriesCancel(null);
          setGroupSheet(null);
        }}
        onClose={() => setPendingSeriesCancel(null)}
      />
    </div>
  );
}

// ============================================================
// [탭 3] 알림 — 예약 리마인더/공지 (목업)
// ============================================================
function NotificationsTab({ nickname, reservations, calendarEvents, myProfile, onGoProfile }) {
  const todayKey = toDateKey(new Date());
  const maxEventKey = toDateKey(addDays(new Date(), 14)); // 앞으로 2주 안의 행사·시험만
  const [detail, setDetail] = useState(null); // { kind: 'reservation'|'event', ...item }

  // 내 예약 중 오늘부터 이후의 것들 (지난 예약은 제외)
  const myUpcoming = useMemo(() => {
    const out = [];
    Object.entries(reservations || {}).forEach(([roomId, byDate]) => {
      Object.entries(byDate || {}).forEach(([dateKey, bySlot]) => {
        if (dateKey < todayKey) return;
        const room = ROOMS.find((r) => r.id === roomId);
        Object.entries(bySlot || {}).forEach(([slotId, res]) => {
          if (res.owner !== nickname) return;
          const slot = SLOTS.find((s) => s.id === slotId);
          if (!slot) return;
          out.push({
            key: `${roomId}-${dateKey}-${slotId}`,
            dateKey,
            start: slot.start,
            label: slot.label,
            roomName: room?.name,
            reason: res.reason || "etc",
          });
        });
      });
    });
    return out
      .sort((a, b) => (a.dateKey + String(a.start).padStart(2, "0")).localeCompare(b.dateKey + String(b.start).padStart(2, "0")))
      .slice(0, 15);
  }, [reservations, nickname, todayKey]);

  // 앞으로 2주 안의 행사·시험
  const upcomingEvents = useMemo(() => {
    return Object.entries(calendarEvents || {})
      .map(([id, ev]) => ({ id, ...ev }))
      .filter((ev) => ev.date >= todayKey && ev.date <= maxEventKey)
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [calendarEvents, todayKey, maxEventKey]);

  const notifyOn = myProfile?.notifyReservation !== false;
  const isEmpty = myUpcoming.length === 0 && upcomingEvents.length === 0;

  if (isEmpty) {
    return (
      <EmptyState
        icon={<Bell size={28} className="text-slate-300" />}
        title="새 알림이 없어요"
        desc="다가오는 내 예약과 동아리 행사·시험이 여기에 표시돼요."
      />
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-4">
      {!notifyOn && (
        <button
          onClick={onGoProfile}
          className="w-full text-left bg-amber-50 ring-1 ring-amber-200 rounded-2xl px-4 py-3 mb-4"
        >
          <p className="text-xs font-bold text-amber-700">예약 리마인더 수신이 꺼져 있어요</p>
          <p className="text-[11px] text-amber-600 mt-0.5">내 정보 → 알림 설정에서 켤 수 있어요</p>
        </button>
      )}

      {myUpcoming.length > 0 && (
        <div className="mb-5">
          <p className="text-xs font-bold text-slate-500 px-1 mb-2">내 예약</p>
          <div className="flex flex-col gap-2">
            {myUpcoming.map((item) => {
              const rs = reasonOf(item.reason);
              const isToday = item.dateKey === todayKey;
              return (
                <button
                  key={item.key}
                  onClick={() => setDetail({ kind: "reservation", ...item })}
                  className={`w-full flex items-center gap-3 rounded-2xl px-4 py-3 ring-1 text-left transition active:scale-[0.99] ${
                    isToday ? "bg-indigo-50 ring-indigo-200" : "bg-white ring-slate-200"
                  }`}
                >
                  <div
                    className={`shrink-0 w-12 h-12 rounded-xl flex flex-col items-center justify-center ${
                      isToday ? "bg-indigo-600 text-white" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    <span className="text-[10px] font-bold opacity-80">{relativeDayLabel(item.dateKey)}</span>
                    <span className="text-xs font-black">{item.start}시</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-slate-800">{item.roomName} · {item.label}</p>
                    <p className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1">
                      <span className={`w-1.5 h-1.5 rounded-full ${rs.dot}`} aria-hidden="true" />
                      {rs.label}
                    </p>
                  </div>
                  <ChevronRight size={16} className="text-slate-300 shrink-0" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {upcomingEvents.length > 0 && (
        <div>
          <p className="text-xs font-bold text-slate-500 px-1 mb-2">다가오는 일정</p>
          <div className="flex flex-col gap-2">
            {upcomingEvents.map((ev) => {
              const t = EVENT_TYPES[ev.type] || EVENT_TYPES.event;
              return (
                <button
                  key={ev.id}
                  onClick={() => setDetail({ kind: "event", ...ev })}
                  className={`w-full flex items-center gap-3 rounded-2xl px-4 py-3 ring-1 text-left transition active:scale-[0.99] ${t.bg} ${t.ring}`}
                >
                  <span className={`w-2 h-8 rounded-full ${t.color} shrink-0`} />
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm font-bold ${t.text}`}>{ev.title}</p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {relativeDayLabel(ev.date)} · {t.label}
                      {ev.grade && ` · ${ev.grade}`}
                    </p>
                  </div>
                  <ChevronRight size={16} className="text-slate-300 shrink-0" />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 알림 상세 팝업 */}
      {detail && (
        <div
          className="absolute inset-0 z-20 flex items-end justify-center bg-black/40"
          onClick={() => setDetail(null)}
        >
          <div
            className="w-full bg-white rounded-t-3xl px-6 pt-6 pb-8 animate-[slideUp_.2s_ease]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />

            {detail.kind === "reservation" ? (
              <>
                <div className="flex items-center gap-3 mb-5">
                  <div className="w-12 h-12 rounded-2xl bg-indigo-50 flex items-center justify-center shrink-0">
                    <DoorOpen size={22} className="text-indigo-500" />
                  </div>
                  <div>
                    <p className="text-base font-black text-slate-800">{detail.roomName}</p>
                    <p className="text-xs text-slate-400">내 예약</p>
                  </div>
                </div>
                <div className="flex flex-col gap-2 bg-slate-50 rounded-2xl p-4 text-sm">
                  <Row label="날짜" value={`${relativeDayLabel(detail.dateKey)} (${detail.dateKey})`} />
                  <Row label="시간" value={detail.label} />
                  <Row
                    label="사유"
                    value={
                      <span className="inline-flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${reasonOf(detail.reason).dot}`} aria-hidden="true" />
                        {reasonOf(detail.reason).label}
                      </span>
                    }
                  />
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-3 mb-5">
                  <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${EVENT_TYPES[detail.type]?.bg}`}>
                    <CalendarDays size={22} className={EVENT_TYPES[detail.type]?.text} />
                  </div>
                  <div>
                    <p className="text-base font-black text-slate-800">{detail.title}</p>
                    <p className="text-xs text-slate-400">{EVENT_TYPES[detail.type]?.label}</p>
                  </div>
                </div>
                <div className="flex flex-col gap-2 bg-slate-50 rounded-2xl p-4 text-sm">
                  <Row label="날짜" value={`${relativeDayLabel(detail.date)} (${detail.date})`} />
                  <Row label="종류" value={EVENT_TYPES[detail.type]?.label} />
                  {detail.grade && <Row label="대상 학년" value={detail.grade} />}
                  {detail.createdBy && <Row label="등록자" value={detail.createdBy} />}
                </div>
              </>
            )}

            <button
              onClick={() => setDetail(null)}
              className="w-full mt-4 py-3 rounded-2xl bg-slate-100 text-slate-600 font-bold text-sm active:scale-[0.98]"
            >
              닫기
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================
// [탭 4] 내 정보 — 프로필 + 로그아웃
// ============================================================
function ProfileTab({ nickname, myProfile, onUpdateProfile, onLogout, onGoPasswordChange, onGoDeleteAccount }) {
  const [openSection, setOpenSection] = useState(null); // null | 'profile' | 'notify'
  const [username, setUsername] = useState(myProfile?.username || nickname || "");
  const [grade, setGrade] = useState(myProfile?.grade || GRADES[0]);
  const [instrument, setInstrument] = useState(myProfile?.instrument || INSTRUMENTS[0]);
  const [confirmPw, setConfirmPw] = useState(""); // 아이디 변경 시에만 필요
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState("");
  const [error, setError] = useState("");
  const [notifyBusy, setNotifyBusy] = useState(false);
  const [notifyError, setNotifyError] = useState("");

  // myProfile이 나중에 로드되면(구독 지연) 폼 기본값을 한 번 맞춰줌
  useEffect(() => {
    if (myProfile && openSection !== "profile") {
      setUsername(myProfile.username || nickname || "");
      setGrade(myProfile.grade || GRADES[0]);
      setInstrument(myProfile.instrument || INSTRUMENTS[0]);
    }
  }, [myProfile]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleSection = (key) => {
    setError("");
    setOpenSection((cur) => (cur === key ? null : key));
  };

  const usernameChanged = username.trim() !== (myProfile?.username || nickname || "");

  const handleSaveProfile = async () => {
    setError("");
    if (!isValidUsername(username)) {
      setError("아이디는 영문/숫자 4~20자로 입력해주세요.");
      return;
    }
    if (usernameChanged && !confirmPw) {
      setError("아이디를 바꾸려면 현재 비밀번호를 입력해주세요.");
      return;
    }
    setSaving(true);
    try {
      if (usernameChanged) {
        await changeUsername(myProfile?.username || nickname, username.trim(), confirmPw);
        setSaving(false);
        // 아이디가 바뀌면 새 아이디로 다시 로그인해야 앱 전체 상태가 꼬이지 않음
        alert("아이디가 변경됐어요. 새 아이디로 다시 로그인해주세요.");
        await onLogout();
        return;
      }
      await onUpdateProfile({ grade, instrument });
      setSaving(false);
      setConfirmPw("");
      setSavedMsg("저장됐어요");
      setTimeout(() => setSavedMsg(""), 1500);
    } catch (e) {
      setSaving(false);
      setError(e.message || "저장에 실패했어요.");
    }
  };

  const notifyOn = myProfile?.notifyReservation !== false; // 기본값 on

  const handleToggleNotify = async () => {
    setNotifyError("");
    setNotifyBusy(true);
    try {
      await onUpdateProfile({ notifyReservation: !notifyOn });
    } catch (e) {
      setNotifyError("변경에 실패했어요. 다시 시도해주세요.");
    }
    setNotifyBusy(false);
  };

  const selectCls =
    "flex-1 bg-white rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400";

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6">
      <div className="flex flex-col items-center gap-3">
        <div className="w-20 h-20 rounded-3xl bg-indigo-100 flex items-center justify-center text-4xl">
          🧑‍💻
        </div>
        <p className="text-lg font-bold text-slate-800">{nickname}</p>
        {myProfile?.name && (
          <p className="text-xs text-slate-400">
            {myProfile.name} · {myProfile.grade} · {myProfile.instrument}
          </p>
        )}
      </div>

      <div className="mt-8 flex flex-col gap-2">
        {/* 프로필 수정 */}
        <button
          onClick={() => toggleSection("profile")}
          className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 text-slate-700 active:scale-[0.99] transition"
        >
          <span className="text-slate-400"><User size={16} /></span>
          <span className="text-sm font-semibold flex-1 text-left">프로필 수정</span>
          <ChevronRight
            size={16}
            className={`text-slate-300 transition-transform ${openSection === "profile" ? "rotate-90" : ""}`}
          />
        </button>

        {openSection === "profile" && (
          <div className="bg-white rounded-2xl p-4 ring-1 ring-slate-200 flex flex-col gap-2.5 -mt-1">
            {/* 이름은 고정 표시 (수정 불가) */}
            <div className="flex items-center justify-between bg-slate-50 rounded-xl px-3 py-2.5">
              <span className="text-xs text-slate-400">이름</span>
              <span className="text-sm font-semibold text-slate-600">{myProfile?.name || "-"}</span>
            </div>

            {/* 아이디 */}
            <div>
              <label className="text-[11px] font-bold text-slate-400 px-1">아이디</label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="아이디"
                maxLength={20}
                autoCapitalize="none"
                className="w-full mt-1 bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>

            <div className="flex gap-2">
              <select value={grade} onChange={(e) => setGrade(e.target.value)} className={selectCls}>
                {GRADES.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
              <select value={instrument} onChange={(e) => setInstrument(e.target.value)} className={selectCls}>
                {INSTRUMENTS.map((i) => (
                  <option key={i} value={i}>{i}</option>
                ))}
              </select>
            </div>

            {/* 아이디를 바꾸는 경우에만 현재 비밀번호 확인 필요 */}
            {usernameChanged && (
              <input
                value={confirmPw}
                onChange={(e) => setConfirmPw(e.target.value)}
                placeholder="현재 비밀번호 (아이디 변경 확인용)"
                type="password"
                className="w-full bg-amber-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-amber-200 outline-none focus:ring-2 focus:ring-amber-400"
              />
            )}

            {error && <p className="text-xs text-rose-500 px-1">{error}</p>}

            <div className="flex items-center gap-2 mt-1">
              <button
                onClick={handleSaveProfile}
                disabled={saving}
                className={`flex-1 py-2.5 rounded-xl text-sm font-bold transition ${
                  saving ? "bg-slate-200 text-slate-400" : "bg-indigo-600 text-white active:scale-[0.98]"
                }`}
              >
                {saving ? <Loader2 size={16} className="animate-spin mx-auto" /> : "저장"}
              </button>
              {savedMsg && <span className="text-xs font-bold text-emerald-600">{savedMsg}</span>}
            </div>
            <p className="text-[11px] text-slate-400">
              이름은 관리자만 바꿀 수 있어요. 아이디를 바꾸면 새 아이디로 다시 로그인해야 해요.
            </p>
          </div>
        )}

        {/* 비밀번호 변경 (별도 화면) */}
        <button
          onClick={onGoPasswordChange}
          className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 text-slate-700 active:scale-[0.99] transition"
        >
          <span className="text-slate-400"><Lock size={16} /></span>
          <span className="text-sm font-semibold flex-1 text-left">비밀번호 변경</span>
          <ChevronRight size={16} className="text-slate-300" />
        </button>

        {/* 알림 설정 */}
        <button
          onClick={() => toggleSection("notify")}
          className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 text-slate-700 active:scale-[0.99] transition"
        >
          <span className="text-slate-400"><Bell size={16} /></span>
          <span className="text-sm font-semibold flex-1 text-left">알림 설정</span>
          <ChevronRight
            size={16}
            className={`text-slate-300 transition-transform ${openSection === "notify" ? "rotate-90" : ""}`}
          />
        </button>

        {openSection === "notify" && (
          <div className="bg-white rounded-2xl p-4 ring-1 ring-slate-200 flex flex-col gap-3 -mt-1">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-bold text-slate-700">예약 리마인더</p>
                <p className="text-xs text-slate-400 mt-0.5">예약 시작 전 알림을 받을지 설정해요</p>
              </div>
              <button
                onClick={handleToggleNotify}
                disabled={notifyBusy}
                aria-pressed={notifyOn}
                aria-label="예약 리마인더 알림 켜기/끄기"
                className={`w-12 h-7 rounded-full relative transition shrink-0 ${
                  notifyOn ? "bg-indigo-600" : "bg-slate-300"
                } ${notifyBusy ? "opacity-60" : ""}`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow transition-transform ${
                    notifyOn ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
            {notifyError && <p className="text-xs text-rose-500">{notifyError}</p>}
            <p className="text-[11px] text-slate-400 leading-relaxed">
              여기서 설정한 수신 여부는 저장되지만, 실제 푸시 알림 발송 기능은 아직 준비 중이에요.
            </p>
          </div>
        )}

        <button
          onClick={onLogout}
          className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 text-rose-500 active:scale-[0.99] transition mt-2"
        >
          <LogOut size={16} />
          <span className="text-sm font-semibold">로그아웃</span>
        </button>

        <button
          onClick={onGoDeleteAccount}
          className="flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-rose-100 text-rose-400 active:scale-[0.99] transition"
        >
          <Trash2 size={16} />
          <span className="text-sm font-semibold flex-1 text-left">계정 삭제</span>
          <ChevronRight size={16} className="text-rose-200" />
        </button>
      </div>
    </div>
  );
}

// ============================================================
// 비밀번호 변경 (별도 페이지): 기존 비밀번호 + 새 비밀번호 + 확인
// ============================================================
function PasswordChangeScreen({ onDone }) {
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const canSubmit = currentPw && newPw && confirmPw && !submitting;

  const handleSubmit = async () => {
    setError("");
    if (!isValidPassword(newPw)) {
      setError("새 비밀번호는 6~30자로 입력해주세요.");
      return;
    }
    if (newPw !== confirmPw) {
      setError("새 비밀번호가 서로 달라요.");
      return;
    }
    setSubmitting(true);
    try {
      await changePassword(currentPw, newPw);
      setSubmitting(false);
      setDone(true);
      setTimeout(() => onDone(), 1200);
    } catch (e) {
      setSubmitting(false);
      setError(e.message || "비밀번호 변경에 실패했어요.");
    }
  };

  const fieldWrap =
    "flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-indigo-400 transition";
  const inputCls = "flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm";

  if (done) {
    return (
      <EmptyState
        icon={<Check size={28} className="text-emerald-500" />}
        title="비밀번호가 변경됐어요"
        desc="내 정보로 돌아갑니다."
      />
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-5 py-6">
      <p className="text-sm text-slate-500 mb-5">
        현재 비밀번호를 확인한 뒤 새 비밀번호로 바꿔드려요.
      </p>

      <div className="flex flex-col gap-3">
        <div className={fieldWrap}>
          <Lock size={18} className="text-slate-400 shrink-0" />
          <input
            value={currentPw}
            onChange={(e) => setCurrentPw(e.target.value)}
            placeholder="현재 비밀번호"
            type={showPw ? "text" : "password"}
            className={inputCls}
          />
        </div>
        <div className="h-px bg-slate-100 my-1" />
        <div className={fieldWrap}>
          <Lock size={18} className="text-slate-400 shrink-0" />
          <input
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            placeholder="새 비밀번호 (6~30자)"
            type={showPw ? "text" : "password"}
            className={inputCls}
          />
          <button
            type="button"
            onClick={() => setShowPw((v) => !v)}
            aria-label={showPw ? "비밀번호 숨기기" : "비밀번호 보기"}
            className="text-slate-400 shrink-0"
          >
            {showPw ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>
        <div className={fieldWrap}>
          <Lock size={18} className="text-slate-400 shrink-0" />
          <input
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
            placeholder="새 비밀번호 확인"
            type={showPw ? "text" : "password"}
            className={inputCls}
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
          {submitting ? <Loader2 size={18} className="animate-spin" /> : "비밀번호 변경"}
        </button>
      </div>
    </div>
  );
}

// ============================================================
// 계정 삭제 (별도 페이지): 비밀번호 확인 → 최종 경고 → 완전 삭제
// ============================================================
function AccountDeleteScreen({ onDelete }) {
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [confirmSheetOpen, setConfirmSheetOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const canSubmit = password && !submitting;

  const handleDelete = async () => {
    setSubmitting(true);
    setError("");
    try {
      await onDelete(password);
      // deleteUser() 시점에 인증 상태가 즉시 로그아웃으로 바뀌어 화면이 자동으로 로그인 화면으로 전환됨.
      // alert는 동기적으로 멈추는 창이라, 화면 전환과 상관없이 이 메시지는 확실히 보임.
      alert("계정이 완전히 삭제됐어요. 로그인 화면으로 돌아갑니다.");
    } catch (e) {
      setSubmitting(false);
      setConfirmSheetOpen(false);
      setError(e.message || "계정 삭제에 실패했어요.");
    }
  };

  const fieldWrap =
    "flex items-center gap-3 bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-rose-300 transition";
  const inputCls = "flex-1 bg-transparent outline-none text-slate-800 placeholder-slate-400 text-sm";

  return (
    <div className="flex-1 overflow-y-auto px-5 py-6">
      <div className="bg-rose-50 ring-1 ring-rose-200 rounded-2xl px-4 py-3 mb-5">
        <p className="text-xs font-bold text-rose-700">계정을 삭제하면 되돌릴 수 없어요</p>
        <p className="text-[11px] text-rose-600 mt-1 leading-relaxed">
          내 프로필과 예약 내역이 모두 삭제되고, 이 아이디로는 다시 로그인할 수 없어요.
          다시 이용하려면 새로 회원가입해야 해요.
        </p>
      </div>

      <p className="text-sm text-slate-500 mb-4">본인 확인을 위해 비밀번호를 입력해주세요.</p>

      <div className="flex flex-col gap-3">
        <div className={fieldWrap}>
          <Lock size={18} className="text-slate-400 shrink-0" />
          <input
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="비밀번호"
            type={showPw ? "text" : "password"}
            className={inputCls}
          />
          <button
            type="button"
            onClick={() => setShowPw((v) => !v)}
            aria-label={showPw ? "비밀번호 숨기기" : "비밀번호 보기"}
            className="text-slate-400 shrink-0"
          >
            {showPw ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>

        {error && <p className="text-xs text-rose-500 px-1">{error}</p>}

        <button
          onClick={() => canSubmit && setConfirmSheetOpen(true)}
          disabled={!canSubmit}
          className={`mt-2 flex items-center justify-center gap-2 rounded-2xl py-4 font-bold text-sm transition ${
            canSubmit ? "bg-rose-600 text-white shadow-lg shadow-rose-200 active:scale-[0.98]" : "bg-slate-200 text-slate-400"
          }`}
        >
          계정 삭제
        </button>
      </div>

      <ConfirmSheet
        open={confirmSheetOpen}
        title="정말 계정을 삭제할까요?"
        desc="내 예약 내역까지 모두 사라지고, 다시 되돌릴 수 없어요."
        confirmLabel={submitting ? "삭제 중..." : "완전히 삭제"}
        onConfirm={handleDelete}
        onClose={() => setConfirmSheetOpen(false)}
      />
    </div>
  );
}

// ---------- 공통: 빈 상태 ----------
function EmptyState({ icon, title, desc }) {
  return (
    <div className="h-full flex flex-col items-center justify-center px-10 text-center gap-3">
      <div className="w-16 h-16 rounded-3xl bg-slate-100 flex items-center justify-center">{icon}</div>
      <p className="text-sm font-bold text-slate-700">{title}</p>
      <p className="text-xs text-slate-400 leading-relaxed">{desc}</p>
    </div>
  );
}

// ============================================================
// 동방 입장 시트 — 예약 없이 지금 바로 동방을 쓰면서 내가 있다고 알린다.
// 방을 고르고 몇 시간 있을지 고르면 입장 시각부터 그 시간만큼 기록된다.
// 그 사이에 남의 예약이 있으면 팝업으로 알리고 예약 10분 전까지만 이용하게 한다.
// ============================================================
function RoomEntrySheet({ nickname, presence, reservations, closures, myPresence, now, onEnter, onLeave, onClose }) {
  const [roomId, setRoomId] = useState(myPresence?.roomId || ROOMS[0].id);
  const [hours, setHours] = useState(2);
  const [conflict, setConflict] = useState(null); // 예약과 겹칠 때 띄우는 확인창 정보
  const [busy, setBusy] = useState(false);

  const room = ROOMS.find((r) => r.id === roomId);
  const plan = useMemo(
    () => planRoomEntry({ reservations, closures, roomId, hours, now, myUsername: nickname }),
    [reservations, closures, roomId, hours, now, nickname]
  );

  // 막힌 이유를 사람이 읽을 수 있는 안내문으로
  const blockedMessage = () => {
    if (plan.ok) return null;
    if (plan.reason === "closed") return "지금 이 방은 휴관 중이라 이용할 수 없어요.";
    if (plan.reason === "hours") return `동방은 ${ROOM_OPEN_HOUR}시부터 ${ROOM_CLOSE_HOUR}시까지 이용할 수 있어요.`;
    if (plan.reason === "ongoing")
      return `지금은 ${reservationOwnerLabel(plan.ongoing.res)}님이 예약한 시간이에요 (${hhmm(plan.ongoing.start)}~${hhmm(
        plan.ongoing.end
      )}).`;
    if (plan.reason === "tooSoon")
      return `${hhmm(plan.conflictStart)}에 예약이 있어요. 예약 ${PRESENCE_BUFFER_MIN}분 전부터는 자리를 비워둬야 해서 지금은 입장할 수 없어요.`;
    return "지금은 입장할 수 없어요.";
  };

  const submit = async () => {
    if (!plan.ok || busy) return;
    // 예약과 겹치면 바로 입장시키지 않고 먼저 알린다
    if (plan.conflictStart) {
      setConflict({ start: plan.conflictStart, end: plan.end });
      return;
    }
    setBusy(true);
    try {
      await onEnter(roomId, plan.end);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const confirmLimitedEntry = async () => {
    if (!conflict || busy) return;
    setBusy(true);
    try {
      await onEnter(roomId, conflict.end);
      setConflict(null);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="absolute inset-0 z-30 flex items-end justify-center bg-black/40"
      role="dialog"
      aria-modal="true"
      aria-label="동방 입장하기"
      onClick={onClose}
    >
      <div
        className="w-full max-h-[96%] flex flex-col bg-white rounded-t-3xl animate-[slideUp_.2s_ease]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 px-6 pt-6 pb-1">
          <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />
          <h3 className="text-lg font-bold text-slate-800">동방 입장하기</h3>
          <p className="text-sm text-slate-500 mt-1">지금 {hhmm(now)}부터 이용해요</p>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-2">
          {/* 지금 내가 이용 중이면 상태와 퇴실 버튼 */}
          {myPresence && (
            <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl bg-emerald-50 ring-1 ring-emerald-200 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-bold text-emerald-800">
                  {ROOMS.find((r) => r.id === myPresence.roomId)?.name} 이용 중
                </p>
                <p className="text-xs text-emerald-700 mt-0.5">{hhmm(new Date(myPresence.endAt))}까지</p>
              </div>
              <button
                onClick={onLeave}
                className="shrink-0 text-xs font-bold text-emerald-700 bg-white ring-1 ring-emerald-200 px-3 py-2 rounded-xl active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                퇴실하기
              </button>
            </div>
          )}

          {/* 방 선택 — 각 방이 지금 어떤 상태인지 함께 보여준다 */}
          <p className="text-xs font-bold text-slate-500 mt-4 mb-2 px-1">동아리방</p>
          <div className="flex flex-col gap-2" role="tablist" aria-label="동아리방 선택">
            {ROOMS.map((r) => {
              const active = r.id === roomId;
              const here = activePresenceIn(presence, r.id, now);
              const ongoing = currentReservationAt(reservations, r.id, now);
              const closed = !!findClosure(closures, r.id, toDateKey(now));
              const status = closed
                ? "휴관 중"
                : ongoing
                ? `예약 중 · ${hhmm(ongoing.end)}까지`
                : here.length > 0
                ? `${here.length}명 이용 중`
                : "비어 있어요";
              return (
                <button
                  key={r.id}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setRoomId(r.id)}
                  className={`flex items-center justify-between gap-3 rounded-2xl px-4 py-3.5 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 active:scale-[0.99] ${
                    active ? "bg-indigo-600 text-white shadow-md shadow-indigo-200" : "bg-slate-50 text-slate-700 ring-1 ring-slate-200"
                  }`}
                >
                  <span className="text-sm font-black">{r.name}</span>
                  <span className={`text-[11px] font-bold ${active ? "text-indigo-100" : "text-slate-400"}`}>{status}</span>
                </button>
              );
            })}
          </div>

          {/* 그 방에 지금 있는 사람들 */}
          {activePresenceIn(presence, roomId, now).length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {activePresenceIn(presence, roomId, now).map((p) => (
                <span
                  key={p.uid}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 text-emerald-700 px-2 py-1 text-[11px] font-semibold"
                >
                  {nameWithGrade(p.name, p.grade, p.owner)} · {hhmm(new Date(p.endAt))}까지
                </span>
              ))}
            </div>
          )}

          {/* 이용 시간 */}
          <p className="text-xs font-bold text-slate-500 mt-4 mb-2 px-1">얼마나 있을 건가요?</p>
          <div className="grid grid-cols-4 gap-1.5 bg-slate-50 rounded-2xl p-2">
            {PRESENCE_HOURS.map((h) => {
              const active = h === hours;
              const preview = planRoomEntry({ reservations, closures, roomId, hours: h, now, myUsername: nickname });
              return (
                <button
                  key={h}
                  onClick={() => setHours(h)}
                  aria-pressed={active}
                  className={`flex flex-col items-center rounded-xl px-2 py-2.5 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                    active ? "bg-indigo-600 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200"
                  }`}
                >
                  <span className="text-[13px] font-bold">{h}시간</span>
                  <span className={`text-[10px] font-semibold ${active ? "text-indigo-100" : "text-slate-400"}`}>
                    {preview.ok ? `~${hhmm(preview.end)}` : "–"}
                  </span>
                </button>
              );
            })}
          </div>

          {/* 안내 / 막힌 이유 */}
          {plan.ok ? (
            <div className="mt-3 flex items-start gap-2 rounded-2xl bg-slate-50 px-4 py-3">
              <Clock size={15} className="text-slate-400 shrink-0 mt-0.5" />
              <p className="text-xs text-slate-600 leading-relaxed">
                {room?.name}을(를) <span className="font-bold text-slate-800">{hhmm(now)} ~ {hhmm(plan.end)}</span> 이용한다고
                알려요. 다른 회원에게도 이 시간이 보여요.
              </p>
            </div>
          ) : (
            <div className="mt-3 flex items-start gap-2 rounded-2xl bg-rose-50 ring-1 ring-rose-200 px-4 py-3">
              <AlertTriangle size={15} className="text-rose-500 shrink-0 mt-0.5" />
              <p className="text-xs text-rose-700 leading-relaxed">{blockedMessage()}</p>
            </div>
          )}

          <p className="text-[11px] text-slate-400 mt-3 px-1 leading-relaxed">
            입장 기록은 예약이 아니에요. 미리 자리를 맡아두려면 예약하기를 이용해주세요.
            예약이 잡힌 시간은 {PRESENCE_BUFFER_MIN}분 전까지만 쓸 수 있어요.
          </p>
        </div>

        <div className="shrink-0 px-6 pt-3 pb-8 border-t border-slate-100 flex gap-3">
          <button
            onClick={onClose}
            className="flex-1 py-4 rounded-2xl bg-slate-100 text-slate-700 font-bold text-sm active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            닫기
          </button>
          <button
            onClick={submit}
            disabled={!plan.ok || busy}
            className={`flex-1 py-4 rounded-2xl font-bold text-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
              plan.ok && !busy
                ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200 active:scale-[0.98]"
                : "bg-slate-200 text-slate-400"
            }`}
          >
            {busy ? "기록 중…" : myPresence ? "이용 시간 바꾸기" : "입장하기"}
          </button>
        </div>
      </div>

      {/* 예약과 겹칠 때: 알리고, 10분 전까지만 쓰도록 안내 */}
      <ConfirmSheet
        open={!!conflict}
        title="이미 예약된 내역이 있어요"
        desc={
          conflict
            ? `${room?.name}은(는) ${hhmm(conflict.start)}에 예약이 있어요. 예약 ${PRESENCE_BUFFER_MIN}분 전인 ${hhmm(
                conflict.end
              )}까지 이용할 수 있어요.`
            : ""
        }
        confirmLabel={conflict ? `${hhmm(conflict.end)}까지 이용하기` : ""}
        tone="primary"
        onConfirm={confirmLimitedEntry}
        onClose={() => setConflict(null)}
      />
    </div>
  );
}

// ============================================================
// 로그인 후 첫 화면: 메뉴 (예약하기 / 예약 확인하기)
// ============================================================
function MenuScreen({
  nickname,
  myProfile,
  isAdmin,
  isDormant,
  presence,
  reservations,
  closures,
  onEnterRoom,
  onLeaveRoom,
  onReserve,
  onCheck,
  onCalendar,
  onNoti,
  onProfile,
  onAdmin,
}) {
  const [entrySheet, setEntrySheet] = useState(false);
  // 1분마다 갱신 — "몇 시까지" 표시와 이용 종료가 저절로 반영되게
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(id);
  }, []);

  // 내가 지금 어느 방에 있다고 알려둔 상태인지
  const myPresence = useMemo(
    () =>
      ROOMS.map((r) => {
        const mine = activePresenceIn(presence, r.id, now).find((p) => p.owner === nickname);
        return mine ? { ...mine, roomId: r.id } : null;
      }).find(Boolean) || null,
    [presence, now, nickname]
  );

  // 버튼 아래에 붙일 한 줄 요약 (지금 각 방에 몇 명 있는지)
  const occupancySummary = useMemo(() => {
    const parts = ROOMS.map((r) => {
      const n = activePresenceIn(presence, r.id, now).length;
      return n > 0 ? `${r.name} ${n}명` : null;
    }).filter(Boolean);
    return parts.length > 0 ? `지금 ${parts.join(" · ")} 이용 중` : "지금 동방을 쓰는 사람이 없어요";
  }, [presence, now]);

  return (
    <>
    <PwaInstallGuideBanner />
    <div className="flex-1 overflow-y-auto px-5 py-6">
      <div className="mb-7">
        <p className="text-sm text-slate-500">반가워요</p>
        <h2 className="text-2xl font-black text-slate-800 mt-0.5">{nameWithGrade(myProfile?.name, myProfile?.grade, nickname)}님 👋</h2>
        <p className="text-sm text-slate-500 mt-2">
          {isDormant ? "휴면 계정이에요. 예약은 관리자 문의 후 이용할 수 있어요." : "무엇을 하시겠어요?"}
        </p>
      </div>

      <div className="flex flex-col gap-3">
        {/* 동방 입장하기 — 예약 없이 지금 바로 쓰면서 내가 있다고 알리는 버튼 */}
        <button
          onClick={() => {
            if (isDormant) {
              alert("휴면 계정은 동방 입장을 기록할 수 없어요. 관리자에게 문의해주세요.");
              return;
            }
            setEntrySheet(true);
          }}
          className={`flex items-center gap-4 rounded-3xl p-5 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 ${
            isDormant
              ? "opacity-50 bg-white ring-1 ring-slate-200"
              : myPresence
              ? "bg-emerald-600 text-white shadow-lg shadow-emerald-200 active:scale-[0.99]"
              : "bg-white ring-1 ring-slate-200 active:scale-[0.99]"
          }`}
        >
          <div
            className={`w-14 h-14 rounded-2xl flex items-center justify-center shrink-0 ${
              myPresence && !isDormant ? "bg-white/15" : "bg-emerald-50"
            }`}
          >
            <LogIn size={26} className={myPresence && !isDormant ? "text-white" : "text-emerald-600"} />
          </div>
          <div className="min-w-0">
            <p className={`text-lg font-black ${myPresence && !isDormant ? "" : "text-slate-800"}`}>
              {myPresence ? "동방 이용 중" : "동방 입장하기"}
            </p>
            <p className={`text-sm mt-0.5 ${myPresence && !isDormant ? "text-emerald-100" : "text-slate-500"}`}>
              {myPresence
                ? `${ROOMS.find((r) => r.id === myPresence.roomId)?.name} · ${hhmm(new Date(myPresence.endAt))}까지`
                : occupancySummary}
            </p>
          </div>
        </button>

        {/* 예약하기 (휴면이면 흐리게) */}
        <button
          onClick={onReserve}
          className={`flex items-center gap-4 rounded-3xl p-5 text-left text-white transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 ${
            isDormant ? "opacity-50" : "shadow-lg shadow-indigo-200 active:scale-[0.99]"
          }`}
          style={{ background: "linear-gradient(135deg, #6366f1, #7c3aed)" }}
        >
          <div className="w-14 h-14 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
            {isDormant ? <Lock size={26} /> : <DoorOpen size={28} />}
          </div>
          <div>
            <p className="text-lg font-black">예약하기</p>
            <p className="text-sm text-indigo-100 mt-0.5">
              {isDormant ? "휴면 계정은 예약할 수 없어요" : "요일을 고르고 빈 시간을 잡아요"}
            </p>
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

        {/* 관리자 페이지 (관리자만 노출) */}
        {isAdmin && (
          <button
            onClick={onAdmin}
            className="flex items-center gap-4 rounded-3xl p-5 text-left bg-slate-800 text-white active:scale-[0.99] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 focus-visible:ring-offset-2"
          >
            <div className="w-14 h-14 rounded-2xl bg-white/10 flex items-center justify-center shrink-0">
              <ShieldCheck size={26} />
            </div>
            <div>
              <p className="text-lg font-black">관리자 페이지</p>
              <p className="text-sm text-slate-300 mt-0.5">회원·예약·관리자를 관리해요</p>
            </div>
          </button>
        )}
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

    {entrySheet && (
      <RoomEntrySheet
        nickname={nickname}
        presence={presence}
        reservations={reservations}
        closures={closures}
        myPresence={myPresence}
        now={now}
        onEnter={onEnterRoom}
        onLeave={async () => {
          await onLeaveRoom();
          setEntrySheet(false);
        }}
        onClose={() => setEntrySheet(false)}
      />
    )}

    <HelpChatWidget nickname={nickname} />
    </>
  );
}

// ============================================================
// 예약하기 1단계: 요일 선택 캘린더 (그 주의 월~일)
// ============================================================
function WeekDayPicker({ nickname, isAdmin, reservations, closures, bookingOpenConfig, onPickDay }) {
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
  const maxDate = useMemo(() => addDays(todayStart, isAdmin ? 180 : 35), [todayStart, isAdmin]);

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

  const weekOpen = isBookingOpen(weekStart, now, bookingOpenConfig);
  const openTime = getBookingOpenTime(weekStart, bookingOpenConfig);
  const countdown = formatCountdown(openTime, now);

  // 하루의 상태: past(이미 지남) / today / open(예약 가능) / locked(오픈 전)
  // 관리자는 오픈 전 기간도 open으로 취급 — 미리 예약할 수 있게
  const dayState = (d) => {
    if (toDateKey(d) < toDateKey(todayStart)) return "past";
    if (!isBookingOpen(d, now, bookingOpenConfig)) return isAdmin ? "open" : "locked";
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
          ownerName: res.ownerName || "",
          ownerGrade: res.ownerGrade || "",
          reason: res.reason || "etc",
          recurring: !!res.recurring,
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
        ) : isAdmin ? (
          <div className="flex items-start gap-2.5 rounded-2xl px-4 py-3 bg-indigo-50 ring-1 ring-indigo-200" role="status">
            <ShieldCheck size={18} className="text-indigo-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-indigo-800">관리자 권한으로 이 주도 미리 예약할 수 있어요</p>
              <p className="text-xs text-indigo-700 mt-0.5">
                일반 회원은 {formatOpenMoment(openTime)}부터 예약할 수 있어요
              </p>
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-2.5 rounded-2xl px-4 py-3 bg-amber-50 ring-1 ring-amber-200" role="status">
            <Lock size={18} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-amber-800">아직 예약 전이에요</p>
              <p className="text-xs text-amber-700 mt-0.5">
                {formatOpenMoment(openTime)} 오픈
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
            const dKey = toDateKey(d);
            const fullyClosed = isDayFullyClosed(closures, dKey);
            const partlyClosed = !fullyClosed && isDayPartlyClosed(closures, dKey);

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
                }${fullyClosed ? ", 전체 휴관" : partlyClosed ? ", 일부 휴관" : ""}, 예약 ${dayRes.length}건`}
                className={`w-full flex items-center gap-3 rounded-2xl p-2.5 text-left ring-1 transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 enabled:active:scale-[0.99] ${
                  fullyClosed
                    ? "bg-rose-50/50 ring-rose-200"
                    : state === "today"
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
                  {fullyClosed ? (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-rose-600">
                      <Construction size={12} /> 전체 휴관
                    </span>
                  ) : state === "locked" && dayRes.length === 0 ? (
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-600">
                      <Lock size={12} /> 오픈 예정
                    </span>
                  ) : dayRes.length === 0 ? (
                    <span className="text-xs text-slate-400">
                      예약 없음 · 비어 있어요
                      {partlyClosed && <span className="text-rose-500 font-bold"> · 일부 방 휴관</span>}
                    </span>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {partlyClosed && (
                        <span className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-bold text-rose-600 bg-rose-50">
                          <Construction size={10} /> 일부 휴관
                        </span>
                      )}
                      {shown.map((r) => {
                        const rs = reasonOf(r.reason);
                        return (
                          <span
                            key={r.key}
                            className={`inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-semibold ${rs.chipBg} ${rs.chipText} ${
                              r.mine ? "ring-1 ring-indigo-400" : ""
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${rs.dot}`} aria-hidden="true" />
                            <span className="font-black opacity-70">{r.roomShort}</span>
                            {r.start}시
                            <span className="opacity-80">· {r.ownerName ? nameWithGrade(r.ownerName, r.ownerGrade) : shortenId(r.owner)}{r.recurring ? "(정기)" : ""}</span>
                          </span>
                        );
                      })}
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

        {/* 예약 사유 색상 범례 */}
        <div className="flex flex-wrap gap-x-3 gap-y-1 mt-4 px-1">
          {REASONS.map((r) => (
            <div key={r.id} className="flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${r.dot}`} aria-hidden="true" />
              <span className="text-[11px] font-semibold text-slate-500">{r.label}</span>
            </div>
          ))}
        </div>

        <p className="text-[11px] text-slate-400 mt-2 px-1 leading-relaxed">
          요일을 누르면 그날의 시간표로 들어가요. 옆 칸은 이미 잡힌 예약(방·시간·이름)이고 사유별로 색이 달라요.
          칩 앞의 관·파는 각각 관현악단·파르벤이에요. 예약은 {formatOpenRuleLabel(bookingOpenConfig)}에 다음 한 주가 함께 열려요.
        </p>
      </div>
    </div>
  );
}

// ============================================================
// 캘린더 보기: 행사·시험·예약을 월간 캘린더에 표시
// ============================================================
// 색은 예약 사유 색(파랑·주황·보라·회색)과 겹치지 않게 고른다.
// 알림 탭에서는 예약(사유 색)과 행사·시험이 같은 목록에 함께 나오기 때문.
const EVENT_TYPES = {
  event: { label: "행사", color: "bg-emerald-500", text: "text-emerald-700", bg: "bg-emerald-50", ring: "ring-emerald-200" },
  exam:  { label: "시험", color: "bg-cyan-600",    text: "text-cyan-700",    bg: "bg-cyan-50",    ring: "ring-cyan-200" },
  reservation: { label: "예약", color: "bg-red-500", text: "text-red-700", bg: "bg-red-50", ring: "ring-red-200" },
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
            ownerName: res.ownerName || "",
            ownerGrade: res.ownerGrade || "",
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
                  {hasRes && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />}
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
                        {isRes && (ev.ownerName || ev.owner) && ` · ${reservationOwnerLabel(ev)}`}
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
          <select
            value={item.grade || "전체"}
            onChange={(e) => onChange({ ...item, grade: e.target.value })}
            className="flex-1 bg-white rounded-lg px-2 py-2 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
          >
            <option value="전체">전체</option>
            {GRADES.map((g) => (
              <option key={g} value={g}>{g}</option>
            ))}
          </select>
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
// 관리자 페이지: 회원 명단 / 전체 예약 관리 / 관리자 관리
// ============================================================
function AdminPage({ nickname, users, admins, reservations, resetRequests, closures, supportMessages, bugReports, onCancelReservation, onCancelSeriesReservation, onGrantAdmin, onRevokeAdmin, onDeleteMember, onToggleDormant, onBulkPromote, onBulkSetInstrument, onUpdateMemberFields, onClearResetRequest, onClearSupportMessage, onReplySupportMessage, onClearBugReport, onReplyBugReport, onAddClosure, onDeleteClosure, bookingOpenConfig, onUpdateBookingOpenConfig }) {
  const [subTab, setSubTab] = useState("members"); // members | reservations | admins | resets | closures | schedule | stats | support | bugs

  const requestCount = Object.keys(resetRequests || {}).length;
  const supportCount = Object.keys(supportMessages || {}).length;
  const bugCount = Object.keys(bugReports || {}).length;

  const SUB_TABS = [
    { id: "members", label: "회원 명단" },
    { id: "reservations", label: "예약 관리" },
    { id: "admins", label: "관리자" },
    { id: "resets", label: `재설정${requestCount > 0 ? ` (${requestCount})` : ""}` },
    { id: "closures", label: "휴관 관리" },
    { id: "schedule", label: "예약 설정" },
    { id: "stats", label: "이용 통계" },
    { id: "support", label: `문의함${supportCount > 0 ? ` (${supportCount})` : ""}` },
    { id: "bugs", label: `버그 제보${bugCount > 0 ? ` (${bugCount})` : ""}` },
  ];

  return (
    <div className="flex flex-col h-full">
      {/* 서브 탭 */}
      <div className="px-4 pt-4 pb-2 shrink-0">
        <div className="grid grid-cols-3 gap-1 bg-slate-100 rounded-2xl p-1">
          {SUB_TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setSubTab(t.id)}
              className={`py-2.5 rounded-xl text-[11px] font-bold transition ${
                subTab === t.id ? "bg-white text-slate-800 shadow-sm" : "text-slate-500"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {subTab === "members" && (
        <AdminMembers
          nickname={nickname}
          users={users}
          onDelete={onDeleteMember}
          onToggleDormant={onToggleDormant}
          onBulkPromote={onBulkPromote}
          onBulkSetInstrument={onBulkSetInstrument}
          onUpdateMemberFields={onUpdateMemberFields}
        />
      )}
      {subTab === "reservations" && (
        <AdminReservations
          users={users}
          reservations={reservations}
          onCancel={onCancelReservation}
          onCancelSeries={onCancelSeriesReservation}
        />
      )}
      {subTab === "admins" && (
        <AdminAdmins
          nickname={nickname}
          users={users}
          admins={admins}
          onGrant={onGrantAdmin}
          onRevoke={onRevokeAdmin}
        />
      )}
      {subTab === "resets" && (
        <AdminResetRequests
          requests={resetRequests}
          users={users}
          onClear={onClearResetRequest}
        />
      )}
      {subTab === "closures" && (
        <AdminClosures closures={closures} onAdd={onAddClosure} onDelete={onDeleteClosure} />
      )}
      {subTab === "schedule" && (
        <AdminBookingSchedule config={bookingOpenConfig} onSave={onUpdateBookingOpenConfig} />
      )}
      {subTab === "stats" && <AdminStats reservations={reservations} users={users} />}
      {subTab === "support" && (
        <AdminSupportMessages messages={supportMessages} onClear={onClearSupportMessage} onReply={onReplySupportMessage} />
      )}
      {subTab === "bugs" && (
        <AdminSupportMessages
          messages={bugReports}
          onClear={onClearBugReport}
          onReply={onReplyBugReport}
          emptyIcon={<Construction size={28} className="text-slate-300" />}
          emptyTitle="접수된 버그 제보가 없어요"
          emptyDesc="회원이 도움말 위젯에서 버그를 제보하면 여기에 나타나요."
        />
      )}
    </div>
  );
}

// 비밀번호 재설정 요청 목록 (본인확인은 이미 통과한 상태 — 관리자가 실제 비밀번호를 바꿔준 뒤 처리 완료로 지움)
function AdminResetRequests({ requests, users, onClear }) {
  const list = useMemo(() => {
    return Object.entries(requests || {})
      .map(([username, r]) => ({ username, ...r, profile: users?.[r.uid] }))
      .sort((a, b) => (b.requestedAt || 0) - (a.requestedAt || 0));
  }, [requests, users]);

  if (list.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto px-4 py-3">
        <EmptyState
          icon={<Lock size={28} className="text-slate-300" />}
          title="재설정 요청이 없어요"
          desc="회원이 비밀번호 찾기에서 본인확인을 마치면 여기에 나타나요."
        />
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3">
      <p className="text-[11px] text-slate-400 px-1 mb-2 leading-relaxed">
        본인확인은 이미 통과했어요. 새 비밀번호를 지정해준 뒤 "처리 완료"를 눌러주세요.
      </p>
      <div className="flex flex-col gap-2">
        {list.map((r) => (
          <div key={r.username} className="flex items-center justify-between bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200">
            <div>
              <p className="text-sm font-bold text-slate-800">
                {r.username} {r.profile?.name && <span className="text-slate-400 font-semibold">· {r.profile.name}</span>}
              </p>
              <p className="text-xs text-slate-500 mt-0.5">
                {r.requestedAt ? new Date(r.requestedAt).toLocaleString() : ""}
              </p>
            </div>
            <button
              onClick={() => onClear(r.username)}
              className="text-xs font-bold text-emerald-600 bg-emerald-50 px-3 py-2 rounded-xl active:scale-95"
            >
              처리 완료
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// 도움말 위젯을 통해 접수된 문의 목록
function AdminSupportMessages({
  messages,
  onClear,
  onReply,
  emptyIcon = <MessageCircle size={28} className="text-slate-300" />,
  emptyTitle = "접수된 문의가 없어요",
  emptyDesc = "회원이 도움말 위젯에서 메시지를 보내면 여기에 나타나요.",
}) {
  const [drafts, setDrafts] = useState({}); // id -> 입력 중인 답변 텍스트
  const [sendingId, setSendingId] = useState(null);

  const list = useMemo(() => {
    return Object.entries(messages || {})
      .map(([id, m]) => ({ id, ...m }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }, [messages]);

  if (list.length === 0) {
    return <EmptyState icon={emptyIcon} title={emptyTitle} desc={emptyDesc} />;
  }

  const handleReply = async (id) => {
    const text = (drafts[id] || "").trim();
    if (!text) return;
    setSendingId(id);
    await onReply(id, text);
    setSendingId(null);
    setDrafts((d) => ({ ...d, [id]: "" }));
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3">
      <div className="flex flex-col gap-2">
        {list.map((m) => (
          <div key={m.id} className="bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200">
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-sm font-bold text-slate-800">{m.from || "익명"}</p>
              <p className="text-[11px] text-slate-400">
                {m.createdAt ? new Date(m.createdAt).toLocaleString() : ""}
              </p>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-wrap">{m.message}</p>

            {m.reply && (
              <div className="mt-2 bg-indigo-50 rounded-xl px-3 py-2">
                <p className="text-[11px] font-bold text-indigo-600 mb-0.5">보낸 답변</p>
                <p className="text-xs text-indigo-700 whitespace-pre-wrap">{m.reply}</p>
              </div>
            )}

            <div className="mt-2.5 flex items-center gap-2">
              <input
                value={drafts[m.id] || ""}
                onChange={(e) => setDrafts((d) => ({ ...d, [m.id]: e.target.value }))}
                placeholder={m.reply ? "답변 수정하기" : "답변 입력"}
                className="flex-1 bg-slate-50 rounded-lg px-3 py-2 text-xs ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
              />
              <button
                onClick={() => handleReply(m.id)}
                disabled={!drafts[m.id]?.trim() || sendingId === m.id}
                className={`text-xs font-bold px-3 py-2 rounded-lg shrink-0 ${
                  !drafts[m.id]?.trim() || sendingId === m.id
                    ? "bg-slate-200 text-slate-400"
                    : "bg-indigo-600 text-white active:scale-95"
                }`}
              >
                답변 보내기
              </button>
            </div>

            <button
              onClick={() => onClear(m.id)}
              className="mt-2.5 text-xs font-bold text-emerald-600 bg-emerald-50 px-3 py-1.5 rounded-lg active:scale-95"
            >
              처리 완료
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

// 휴관 관리: 방(전체/특정)·기간·사유를 지정해 예약을 차단
function AdminClosures({ closures, onAdd, onDelete }) {
  const todayKey = toDateKey(new Date());
  const [roomId, setRoomId] = useState("all");
  const [startDate, setStartDate] = useState(todayKey);
  const [endDate, setEndDate] = useState(todayKey);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);

  const list = useMemo(() => {
    return Object.entries(closures || {})
      .map(([id, c]) => ({ id, ...c }))
      .sort((a, b) => (b.startDate || "").localeCompare(a.startDate || ""));
  }, [closures]);

  const handleAdd = async () => {
    setError("");
    if (!startDate || !endDate) {
      setError("시작일과 종료일을 입력해주세요.");
      return;
    }
    if (endDate < startDate) {
      setError("종료일이 시작일보다 빠를 수 없어요.");
      return;
    }
    setSubmitting(true);
    try {
      await onAdd({ roomId, startDate, endDate, reason: reason.trim() });
      setReason("");
    } catch (e) {
      setError("휴관 등록에 실패했어요.");
    }
    setSubmitting(false);
  };

  const selectCls =
    "flex-1 bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400";

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3">
      {/* 새 휴관 등록 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">새 휴관 등록</p>
      <div className="bg-white rounded-2xl p-4 ring-1 ring-slate-200 flex flex-col gap-2.5 mb-5">
        <select value={roomId} onChange={(e) => setRoomId(e.target.value)} className={selectCls}>
          <option value="all">전체 방</option>
          {ROOMS.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>

        <div className="flex items-center gap-2">
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="flex-1 bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
          />
          <span className="text-slate-400 text-sm">~</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="flex-1 bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
          />
        </div>

        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="사유 (예: 동아리 전체 행사, 방 공사 등)"
          maxLength={60}
          className="bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
        />

        {error && <p className="text-xs text-rose-500 px-1">{error}</p>}

        <button
          onClick={handleAdd}
          disabled={submitting}
          className={`flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-bold ${
            submitting ? "bg-slate-200 text-slate-400" : "bg-rose-600 text-white active:scale-[0.98]"
          }`}
        >
          {submitting ? <Loader2 size={16} className="animate-spin" /> : (
            <>
              <Construction size={15} /> 휴관 등록
            </>
          )}
        </button>
      </div>

      {/* 등록된 휴관 목록 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">등록된 휴관 ({list.length}건)</p>
      {list.length === 0 ? (
        <p className="text-xs text-slate-400 px-1">등록된 휴관이 없어요.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {list.map((c) => {
            const roomLabel = c.roomId === "all" ? "전체 방" : ROOMS.find((r) => r.id === c.roomId)?.name || c.roomId;
            const isPast = c.endDate < todayKey;
            return (
              <div
                key={c.id}
                className={`flex items-center justify-between rounded-2xl px-4 py-3.5 ring-1 ${
                  isPast ? "bg-slate-50 ring-slate-100 opacity-60" : "bg-white ring-slate-200"
                }`}
              >
                <div>
                  <p className="text-sm font-bold text-slate-800">
                    {roomLabel} <span className="text-slate-400 font-semibold">· {c.startDate} ~ {c.endDate}</span>
                  </p>
                  {c.reason && <p className="text-xs text-slate-500 mt-0.5">{c.reason}</p>}
                </div>
                <button
                  onClick={() => setPendingDelete(c)}
                  className="shrink-0 text-rose-500 bg-rose-50 p-2 rounded-xl active:scale-95"
                  aria-label="휴관 삭제"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmSheet
        open={!!pendingDelete}
        title="이 휴관을 해제할까요?"
        desc={
          pendingDelete
            ? `${pendingDelete.roomId === "all" ? "전체 방" : ROOMS.find((r) => r.id === pendingDelete.roomId)?.name} · ${pendingDelete.startDate} ~ ${pendingDelete.endDate}`
            : ""
        }
        confirmLabel="휴관 해제"
        onConfirm={() => {
          onDelete(pendingDelete.id);
          setPendingDelete(null);
        }}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}

// 예약 오픈 규칙(요일·시각) 설정
function AdminBookingSchedule({ config, onSave }) {
  const [weekday, setWeekday] = useState(config?.weekday ?? DEFAULT_BOOKING_OPEN.weekday);
  const [hour, setHour] = useState(config?.hour ?? DEFAULT_BOOKING_OPEN.hour);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState("");

  useEffect(() => {
    if (config) {
      setWeekday(config.weekday);
      setHour(config.hour);
    }
  }, [config]);

  const dirty = weekday !== config?.weekday || hour !== config?.hour;

  const handleSave = async () => {
    setSaving(true);
    await onSave({ weekday, hour });
    setSaving(false);
    setSavedMsg("저장됐어요");
    setTimeout(() => setSavedMsg(""), 1500);
  };

  const selectCls =
    "flex-1 bg-white rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400";

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3">
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">예약 오픈 시점</p>
      <div className="bg-white rounded-2xl p-4 ring-1 ring-slate-200 flex flex-col gap-3">
        <p className="text-xs text-slate-500 leading-relaxed">
          매주 아래 요일·시각이 되면, 그 주의 다음 한 주(월~일) 예약이 한꺼번에 열려요.
        </p>
        <div className="flex gap-2">
          <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))} className={selectCls}>
            {WEEKDAYS.map((w, i) => (
              <option key={w} value={i}>{w}요일</option>
            ))}
          </select>
          <select value={hour} onChange={(e) => setHour(Number(e.target.value))} className={selectCls}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>{ampmHourLabel(h)}</option>
            ))}
          </select>
        </div>

        <div className="bg-indigo-50 rounded-xl px-3 py-2.5">
          <p className="text-xs font-semibold text-indigo-700">
            현재 설정: 매주 {WEEKDAYS[weekday]}요일 {ampmHourLabel(hour)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleSave}
            disabled={!dirty || saving}
            className={`flex-1 py-2.5 rounded-xl text-sm font-bold transition ${
              !dirty || saving ? "bg-slate-200 text-slate-400" : "bg-indigo-600 text-white active:scale-[0.98]"
            }`}
          >
            {saving ? <Loader2 size={16} className="animate-spin mx-auto" /> : "저장"}
          </button>
          {savedMsg && <span className="text-xs font-bold text-emerald-600">{savedMsg}</span>}
        </div>
        <p className="text-[11px] text-slate-400">
          변경하면 모든 회원의 예약 화면에 실시간으로 반영돼요. 이미 오픈된 주는 그대로 유지돼요.
        </p>
      </div>
    </div>
  );
}

// 이용 통계: 방별/시간대별/요일별/사유별/회원별 예약 현황 (기존 예약 데이터로 집계, 별도 저장 없음)
function AdminStats({ reservations, users }) {
  const stats = useMemo(() => {
    const roomCounts = {};
    ROOMS.forEach((r) => (roomCounts[r.id] = 0));
    const hourCounts = {};
    SLOTS.forEach((s) => (hourCounts[s.start] = 0));
    const weekdayCounts = [0, 0, 0, 0, 0, 0, 0]; // WEEKDAYS 순서(일~토)와 동일 인덱스
    const reasonCounts = {};
    REASONS.forEach((r) => (reasonCounts[r.id] = 0));
    const memberCounts = {}; // uid -> { username, count }
    let total = 0;
    let recurringCount = 0;

    Object.entries(reservations || {}).forEach(([roomId, byDate]) => {
      Object.entries(byDate || {}).forEach(([dateKey, bySlot]) => {
        Object.entries(bySlot || {}).forEach(([slotId, res]) => {
          total++;
          if (roomCounts[roomId] !== undefined) roomCounts[roomId]++;
          const slot = SLOTS.find((s) => s.id === slotId);
          if (slot) hourCounts[slot.start] = (hourCounts[slot.start] || 0) + 1;
          const weekday = new Date(`${dateKey}T00:00:00`).getDay();
          weekdayCounts[weekday]++;
          // reasonOf가 옛 사유 id까지 정리해주므로 통계에서도 그대로 쓴다
          const reasonId = reasonOf(res.reason).id;
          reasonCounts[reasonId] = (reasonCounts[reasonId] || 0) + 1;
          if (res.recurring) recurringCount++;
          const key = res.ownerUid || res.owner || "unknown";
          if (!memberCounts[key]) memberCounts[key] = { uid: res.ownerUid, username: res.owner, count: 0 };
          memberCounts[key].count++;
        });
      });
    });

    const topMembers = Object.values(memberCounts)
      .map((m) => ({ ...m, name: m.uid ? users?.[m.uid]?.name : null }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    return {
      total,
      roomCounts,
      hourCounts,
      weekdayCounts,
      reasonCounts,
      topMembers,
      recurringCount,
      activeMembers: Object.keys(memberCounts).length,
    };
  }, [reservations, users]);

  if (stats.total === 0) {
    return (
      <EmptyState
        icon={<ClipboardList size={28} className="text-slate-300" />}
        title="아직 예약 데이터가 없어요"
        desc="예약이 쌓이면 여기에 통계가 표시돼요."
      />
    );
  }

  const BarRow = ({ label, count, max, color = "bg-indigo-500" }) => (
    <div className="flex items-center gap-3">
      <span className="text-xs font-semibold text-slate-500 w-16 shrink-0 text-right">{label}</span>
      <div className="flex-1 h-5 bg-slate-100 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full ${color}`}
          style={{ width: max > 0 ? `${Math.max((count / max) * 100, count > 0 ? 4 : 0)}%` : "0%" }}
        />
      </div>
      <span className="text-xs font-bold text-slate-600 w-6 text-right shrink-0">{count}</span>
    </div>
  );

  const maxRoom = Math.max(1, ...ROOMS.map((r) => stats.roomCounts[r.id] || 0));
  const maxHour = Math.max(1, ...SLOTS.map((s) => stats.hourCounts[s.start] || 0));
  const maxWeekday = Math.max(1, ...stats.weekdayCounts);
  const maxReason = Math.max(1, ...REASONS.map((r) => stats.reasonCounts[r.id] || 0));

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3">
      {/* 요약 카드 */}
      <div className="grid grid-cols-3 gap-2 mb-5">
        <div className="bg-white rounded-2xl p-3 ring-1 ring-slate-200 text-center">
          <p className="text-xl font-black text-slate-800">{stats.total}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">총 예약</p>
        </div>
        <div className="bg-white rounded-2xl p-3 ring-1 ring-slate-200 text-center">
          <p className="text-xl font-black text-slate-800">{stats.activeMembers}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">이용 회원 수</p>
        </div>
        <div className="bg-white rounded-2xl p-3 ring-1 ring-slate-200 text-center">
          <p className="text-xl font-black text-slate-800">{stats.recurringCount}</p>
          <p className="text-[11px] text-slate-400 mt-0.5">정기 예약</p>
        </div>
      </div>

      {/* 방별 이용 현황 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">방별 이용 현황</p>
      <div className="bg-white rounded-2xl p-4 ring-1 ring-slate-200 flex flex-col gap-2.5 mb-5">
        {ROOMS.map((r) => (
          <BarRow key={r.id} label={r.name} count={stats.roomCounts[r.id] || 0} max={maxRoom} color="bg-indigo-500" />
        ))}
      </div>

      {/* 요일별 인기 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">요일별 이용 현황</p>
      <div className="bg-white rounded-2xl p-4 ring-1 ring-slate-200 flex flex-col gap-2 mb-5">
        {WEEKDAYS.map((w, i) => (
          <BarRow key={w} label={`${w}요일`} count={stats.weekdayCounts[i]} max={maxWeekday} color="bg-violet-500" />
        ))}
      </div>

      {/* 시간대별 인기 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">시간대별 이용 현황</p>
      <div className="bg-white rounded-2xl p-4 ring-1 ring-slate-200 flex flex-col gap-2 mb-5">
        {SLOTS.map((s) => (
          <BarRow key={s.id} label={`${s.start}시`} count={stats.hourCounts[s.start] || 0} max={maxHour} color="bg-emerald-500" />
        ))}
      </div>

      {/* 사유별 비율 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">예약 사유 비율</p>
      <div className="bg-white rounded-2xl p-4 ring-1 ring-slate-200 flex flex-col gap-2.5 mb-5">
        {REASONS.map((r) => (
          <BarRow
            key={r.id}
            label={r.label}
            count={stats.reasonCounts[r.id] || 0}
            max={maxReason}
            color={r.dot}
          />
        ))}
      </div>

      {/* 회원별 이용 랭킹 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">회원별 이용 랭킹 (상위 10명)</p>
      <div className="bg-white rounded-2xl ring-1 ring-slate-200 divide-y divide-slate-100 mb-3">
        {stats.topMembers.map((m, i) => (
          <div key={m.uid || m.username || i} className="flex items-center gap-3 px-4 py-2.5">
            <span
              className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${
                i === 0
                  ? "bg-amber-100 text-amber-700"
                  : i === 1
                  ? "bg-slate-200 text-slate-600"
                  : i === 2
                  ? "bg-orange-100 text-orange-700"
                  : "bg-slate-50 text-slate-400"
              }`}
            >
              {i + 1}
            </span>
            <span className="text-sm font-semibold text-slate-700 flex-1 min-w-0 truncate">
              {m.username}
              {m.name && <span className="text-slate-400 font-normal"> ({m.name})</span>}
            </span>
            <span className="text-sm font-black text-slate-800">{m.count}건</span>
          </div>
        ))}
      </div>
    </div>
  );
}


// 회원 명단: 아이디·이름·학년·악기
function AdminMembers({ nickname, users, onDelete, onToggleDormant, onBulkPromote, onBulkSetInstrument, onUpdateMemberFields }) {
  // sortKey: grade-asc | grade-desc | instrument
  const [sortKey, setSortKey] = useState("grade-asc");
  // mode: normal | gradeAdjust | instrumentPick
  const [mode, setMode] = useState("normal");
  const [selectedUids, setSelectedUids] = useState(() => new Set());
  const [bulkInstrument, setBulkInstrument] = useState(INSTRUMENTS[0]);
  const [confirm, setConfirm] = useState(null); // { type: 'delete'|'dormant'|'promote', user? }
  const [detailMember, setDetailMember] = useState(null); // 개별 상세 팝업 대상

  const list = useMemo(() => {
    const arr = Object.entries(users || {}).map(([uid, u]) => ({ uid, ...u }));
    const gradeIdx = (g) => {
      const i = GRADES.indexOf(g);
      return i === -1 ? 999 : i;
    };
    const instIdx = (ins) => {
      const i = INSTRUMENTS.indexOf(ins);
      return i === -1 ? 999 : i;
    };
    arr.sort((a, b) => {
      // 휴면 계정은 항상 최하단
      if (!!a.dormant !== !!b.dormant) return a.dormant ? 1 : -1;
      if (sortKey === "instrument") {
        const ii = instIdx(a.instrument) - instIdx(b.instrument);
        if (ii !== 0) return ii;
        return (a.name || "").localeCompare(b.name || "");
      }
      const gi = gradeIdx(a.grade) - gradeIdx(b.grade);
      const dir = sortKey === "grade-desc" ? -1 : 1;
      if (gi !== 0) return gi * dir;
      return (a.name || "").localeCompare(b.name || "");
    });
    return arr;
  }, [users, sortKey]);

  const toggleSelect = (uid) => {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const enterGradeAdjust = () => {
    // 휴면이 아닌 전원을 기본 선택 상태로 시작 (체크 해제로 제외 가능)
    setSelectedUids(new Set(list.filter((u) => !u.dormant).map((u) => u.uid)));
    setMode("gradeAdjust");
  };
  const enterInstrumentPick = () => {
    setSelectedUids(new Set());
    setMode("instrumentPick");
  };
  const exitMode = () => {
    setMode("normal");
    setSelectedUids(new Set());
  };

  // 진급 시 실제로 무슨 일이 벌어지는지 미리 계산 (본과4학년은 자동 휴면)
  const promotePreview = useMemo(() => {
    let advance = 0;
    let graduate = 0;
    selectedUids.forEach((uid) => {
      const u = users?.[uid];
      if (!u || u.dormant) return;
      const idx = GRADES.indexOf(u.grade);
      if (idx === -1) return;
      if (idx === GRADES.length - 1) graduate++;
      else advance++;
    });
    return { advance, graduate };
  }, [selectedUids, users]);

  const handleApplyInstrument = () => {
    if (selectedUids.size === 0) return;
    onBulkSetInstrument(Array.from(selectedUids), bulkInstrument);
    exitMode();
  };

  if (list.length === 0) {
    return (
      <EmptyState
        icon={<GraduationCap size={28} className="text-slate-300" />}
        title="가입한 회원이 없어요"
        desc="회원가입을 하면 여기에 이름·학년·악기가 표시돼요."
      />
    );
  }

  const SORTS = [
    { id: "grade-asc", label: "학년↑" },
    { id: "grade-desc", label: "학년↓" },
    { id: "instrument", label: "악기순" },
  ];

  const pickMode = mode !== "normal";

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3 pb-24">
      {/* 전체 학년 일괄 조정 / 악기 일괄 변경 진입 버튼 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">일괄 관리</p>
      <div className="flex gap-2 mb-4">
        {mode === "normal" ? (
          <>
            <button
              onClick={enterGradeAdjust}
              className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-bold bg-white ring-1 ring-slate-200 text-slate-700 active:scale-[0.98]"
            >
              <GraduationCap size={15} className="text-indigo-500" /> 전체 진급
            </button>
            <button
              onClick={enterInstrumentPick}
              className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-bold bg-white ring-1 ring-slate-200 text-slate-700 active:scale-[0.98]"
            >
              <Music size={15} className="text-indigo-500" /> 악기 일괄 변경
            </button>
          </>
        ) : (
          <button
            onClick={exitMode}
            className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-bold bg-rose-50 text-rose-500 active:scale-[0.98]"
          >
            <X size={15} /> {mode === "gradeAdjust" ? "진급 취소" : "선택 취소"}
          </button>
        )}
      </div>

      {/* 정렬 컨트롤 */}
      <div className="flex items-center gap-1.5 mb-3">
        <span className="text-[11px] text-slate-400 mr-1">정렬</span>
        {SORTS.map((s) => (
          <button
            key={s.id}
            onClick={() => setSortKey(s.id)}
            className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition ${
              sortKey === s.id ? "bg-indigo-600 text-white" : "bg-white text-slate-500 ring-1 ring-slate-200"
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {mode === "gradeAdjust" && (
        <p className="text-[11px] text-indigo-600 font-semibold px-1 mb-2">
          진급 대상에서 빼려면 체크를 해제하세요. 본과4학년은 진급 대상이 되면 자동으로 휴면 처리돼요.
        </p>
      )}
      <p className="text-[11px] text-slate-400 px-1 mb-2">
        {pickMode ? `${selectedUids.size}명 선택됨` : `총 ${list.length}명`}
      </p>

      <div className="flex flex-col gap-2">
        {list.map((u) => {
          const dormant = !!u.dormant;
          const checked = selectedUids.has(u.uid);
          // gradeAdjust 모드에서 휴면 계정은 대상에서 제외(선택 불가)
          const disabledForGrade = mode === "gradeAdjust" && dormant;
          const rowClickable = pickMode ? !disabledForGrade : true;

          return (
            <div
              key={u.uid}
              onClick={() => {
                if (!rowClickable) return;
                if (pickMode) toggleSelect(u.uid);
                else setDetailMember(u);
              }}
              className={`flex items-center gap-3 rounded-2xl px-4 py-3 ring-1 transition ${
                dormant ? "bg-slate-100 ring-slate-200 opacity-70" : "bg-white ring-slate-200"
              } ${rowClickable ? "cursor-pointer active:scale-[0.99]" : ""} ${
                checked ? "ring-2 ring-indigo-400 bg-indigo-50/40" : ""
              }`}
            >
              {pickMode ? (
                disabledForGrade ? (
                  <div className="w-6 h-6 rounded-lg shrink-0 flex items-center justify-center bg-slate-100">
                    <Lock size={12} className="text-slate-300" />
                  </div>
                ) : (
                  <div
                    className={`w-6 h-6 rounded-lg shrink-0 flex items-center justify-center ${
                      checked ? "bg-indigo-600" : "bg-slate-100 ring-1 ring-slate-300"
                    }`}
                  >
                    {checked && <Check size={14} className="text-white" />}
                  </div>
                )
              ) : (
                <div
                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                    dormant ? "bg-slate-200" : "bg-indigo-50"
                  }`}
                >
                  <User size={18} className={dormant ? "text-slate-400" : "text-indigo-500"} />
                </div>
              )}
              <div className="flex-1 min-w-0">
                <p className={`text-sm font-bold ${dormant ? "text-slate-500" : "text-slate-800"}`}>
                  {u.name} <span className="text-slate-400 font-semibold">· {u.username}</span>
                  {dormant && (
                    <span className="ml-1 text-[10px] font-bold text-slate-500 bg-slate-200 px-1.5 py-0.5 rounded-md">휴면</span>
                  )}
                </p>
                {/* 휴면이면 학년 숨김 → 악기만 표시 */}
                <p className="text-xs text-slate-500 mt-0.5">
                  {dormant ? u.instrument : `${u.grade} · ${u.instrument}`}
                </p>
              </div>
              {mode === "normal" && <ChevronRight size={16} className="text-slate-300 shrink-0" />}
            </div>
          );
        })}
      </div>

      {/* 악기 일괄 변경 하단 고정 바 */}
      {mode === "instrumentPick" && (
        <div className="fixed bottom-0 left-0 right-0 mx-auto max-w-[430px] bg-white border-t border-slate-200 px-4 py-3 flex items-center gap-2 shadow-[0_-4px_16px_rgba(0,0,0,0.06)]">
          <select
            value={bulkInstrument}
            onChange={(e) => setBulkInstrument(e.target.value)}
            className="flex-1 bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
          >
            {INSTRUMENTS.map((i) => (
              <option key={i} value={i}>{i}</option>
            ))}
          </select>
          <button
            onClick={handleApplyInstrument}
            disabled={selectedUids.size === 0}
            className={`px-4 py-2.5 rounded-xl text-sm font-bold ${
              selectedUids.size === 0 ? "bg-slate-200 text-slate-400" : "bg-indigo-600 text-white active:scale-[0.98]"
            }`}
          >
            {selectedUids.size}명에 적용
          </button>
        </div>
      )}

      {/* 전체 진급 하단 고정 바 */}
      {mode === "gradeAdjust" && (
        <div className="fixed bottom-0 left-0 right-0 mx-auto max-w-[430px] bg-white border-t border-slate-200 px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.06)]">
          <button
            onClick={() => setConfirm({ type: "promote" })}
            disabled={selectedUids.size === 0}
            className={`w-full py-3 rounded-xl text-sm font-bold ${
              selectedUids.size === 0 ? "bg-slate-200 text-slate-400" : "bg-indigo-600 text-white active:scale-[0.98]"
            }`}
          >
            {selectedUids.size}명 진급 적용
          </button>
        </div>
      )}

      {/* 개별 회원 상세 팝업: 학년/악기 수정 + 휴면/삭제 */}
      {detailMember && (
        <MemberDetailSheet
          member={detailMember}
          nickname={nickname}
          onSaveFields={(fields) => onUpdateMemberFields(detailMember.uid, fields)}
          onRequestDormant={() => setConfirm({ type: "dormant", user: detailMember })}
          onRequestDelete={() => setConfirm({ type: "delete", user: detailMember })}
          onClose={() => setDetailMember(null)}
        />
      )}

      <ConfirmSheet
        open={!!confirm}
        title={
          confirm?.type === "delete"
            ? confirm?.user?.username === nickname
              ? "내 계정을 삭제할까요?"
              : "이 회원을 삭제할까요?"
            : confirm?.type === "dormant"
            ? confirm?.user?.dormant
              ? "휴면을 해제할까요?"
              : "휴면 처리할까요?"
            : "선택한 인원을 진급시킬까요?"
        }
        desc={
          confirm?.type === "delete"
            ? confirm.user.username === nickname
              ? "내 회원 정보가 삭제되고 바로 로그아웃돼요."
              : `${confirm.user.name}(${confirm.user.username})님의 회원 정보가 삭제돼요.`
            : confirm?.type === "dormant"
            ? confirm.user.dormant
              ? `${confirm.user.name}님을 다시 활동 상태로 되돌려요.`
              : `${confirm.user.name}님을 휴면 처리해요. 예약하기는 막히고 명단 최하단으로 내려가요.`
            : confirm?.type === "promote"
            ? `${promotePreview.advance}명은 학년이 한 단계 올라가고, ${promotePreview.graduate}명(본과4학년)은 자동으로 휴면 처리돼요.`
            : ""
        }
        confirmLabel={
          confirm?.type === "delete"
            ? "삭제"
            : confirm?.type === "dormant"
            ? confirm?.user?.dormant
              ? "휴면 해제"
              : "휴면 처리"
            : "진급 적용"
        }
        onConfirm={() => {
          if (confirm.type === "delete") {
            onDelete(confirm.user);
            setDetailMember(null);
          } else if (confirm.type === "dormant") {
            onToggleDormant(confirm.user);
            setDetailMember(null);
          } else if (confirm.type === "promote") {
            onBulkPromote(Array.from(selectedUids));
            exitMode();
          }
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}

// 개별 회원 상세 팝업: 학년·악기 수정 + 휴면/삭제 버튼
function MemberDetailSheet({ member, nickname, onSaveFields, onRequestDormant, onRequestDelete, onClose }) {
  const [grade, setGrade] = useState(member.grade || GRADES[0]);
  const [instrument, setInstrument] = useState(member.instrument || INSTRUMENTS[0]);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState("");
  const dormant = !!member.dormant;
  const isMe = member.username === nickname;

  const dirty = grade !== member.grade || instrument !== member.instrument;

  const handleSave = async () => {
    setSaving(true);
    await onSaveFields({ grade, instrument });
    setSaving(false);
    setSavedMsg("저장됐어요");
    setTimeout(() => setSavedMsg(""), 1200);
  };

  return (
    <div className="absolute inset-0 z-20 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div
        className="w-full bg-white rounded-t-3xl px-6 pt-6 pb-8 animate-[slideUp_.2s_ease]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />

        <div className="flex items-center gap-3 mb-5">
          <div className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${dormant ? "bg-slate-200" : "bg-indigo-50"}`}>
            <User size={22} className={dormant ? "text-slate-400" : "text-indigo-500"} />
          </div>
          <div>
            <p className="text-base font-black text-slate-800">
              {member.name} {isMe && <span className="text-[10px] font-bold text-indigo-500 bg-indigo-50 px-1.5 py-0.5 rounded-md ml-1">나</span>}
            </p>
            <p className="text-xs text-slate-400">{member.username}</p>
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          <div className="flex gap-2">
            <select
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
              className="flex-1 bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
            >
              {GRADES.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
            <select
              value={instrument}
              onChange={(e) => setInstrument(e.target.value)}
              className="flex-1 bg-slate-50 rounded-xl px-3 py-2.5 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
            >
              {INSTRUMENTS.map((i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleSave}
              disabled={!dirty || saving}
              className={`flex-1 py-3 rounded-xl text-sm font-bold ${
                !dirty || saving ? "bg-slate-200 text-slate-400" : "bg-indigo-600 text-white active:scale-[0.98]"
              }`}
            >
              {saving ? <Loader2 size={16} className="animate-spin mx-auto" /> : "학년·악기 저장"}
            </button>
            {savedMsg && <span className="text-xs font-bold text-emerald-600 shrink-0">{savedMsg}</span>}
          </div>
        </div>

        <div className="h-px bg-slate-100 my-4" />

        <div className="flex gap-2">
          <button
            onClick={onRequestDormant}
            className={`flex-1 flex items-center justify-center gap-1.5 py-3 rounded-xl text-sm font-bold ${
              dormant ? "bg-emerald-50 text-emerald-600" : "bg-slate-100 text-slate-600"
            }`}
          >
            {dormant ? "휴면 해제" : "휴면 처리"}
          </button>
          <button
            onClick={onRequestDelete}
            className="flex-1 flex items-center justify-center gap-1.5 py-3 rounded-xl text-sm font-bold bg-rose-50 text-rose-500"
          >
            <Trash2 size={14} /> 회원 삭제
          </button>
        </div>

        <button
          onClick={onClose}
          className="w-full mt-3 py-2.5 rounded-xl text-sm font-bold text-slate-400"
        >
          닫기
        </button>
      </div>
    </div>
  );
}

// 전체 예약 관리: 날짜를 골라 모든 방·모든 사람의 예약을 보고 취소
function AdminReservations({ users, reservations, onCancel, onCancelSeries }) {
  const [date, setDate] = useState(() => new Date());
  const [pendingCancel, setPendingCancel] = useState(null);
  const [pendingCancelSeries, setPendingCancelSeries] = useState(null); // 정기예약 전체 취소 확인용
  const [detailItem, setDetailItem] = useState(null); // 상세 팝업 대상

  const dateKey = toDateKey(date);

  const list = useMemo(() => {
    const out = [];
    ROOMS.forEach((room) => {
      const map = reservations?.[room.id]?.[dateKey];
      if (!map) return;
      Object.entries(map).forEach(([slotId, res]) => {
        const slot = SLOTS.find((s) => s.id === slotId);
        if (!slot) return;
        const profile = res.ownerUid ? users?.[res.ownerUid] : null;
        out.push({
          key: `${room.id}-${slotId}`,
          roomId: room.id,
          roomName: room.name,
          slotId,
          slotLabel: slot.label,
          start: slot.start,
          owner: res.owner,
          reason: res.reason || "etc",
          recurring: !!res.recurring,
          seriesId: res.seriesId || null,
          createdAt: res.createdAt || null,
          realName: profile?.name || null,
          grade: profile?.grade || null,
          instrument: profile?.instrument || null,
          dormant: !!profile?.dormant,
        });
      });
    });
    return out.sort((a, b) => a.start - b.start);
  }, [reservations, users, dateKey]);

  return (
    <div className="flex flex-col h-full">
      {/* 날짜 이동 */}
      <div className="px-4 pb-2 shrink-0">
        <div className="flex items-center justify-between bg-white rounded-2xl px-2 py-2 ring-1 ring-slate-200">
          <button
            onClick={() => setDate((d) => addDays(d, -1))}
            aria-label="이전 날짜"
            className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100"
          >
            <ChevronLeft size={20} />
          </button>
          <span className="text-base font-bold text-slate-800">{formatHeaderDate(date)}</span>
          <button
            onClick={() => setDate((d) => addDays(d, 1))}
            aria-label="다음 날짜"
            className="w-10 h-10 flex items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100"
          >
            <ChevronRight size={20} />
          </button>
        </div>
        {dateKey !== toDateKey(new Date()) && (
          <button
            onClick={() => setDate(new Date())}
            className="mt-2 w-full py-2 rounded-xl text-xs font-bold text-indigo-600 bg-indigo-50 active:scale-[0.98]"
          >
            오늘로 이동
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 pb-4">
        {list.length === 0 ? (
          <p className="text-sm text-slate-400 text-center py-10">이 날엔 예약이 없어요</p>
        ) : (
          <div className="flex flex-col gap-2">
            {list.map((item) => {
              const rs = reasonOf(item.reason);
              return (
                <button
                  key={item.key}
                  onClick={() => setDetailItem(item)}
                  className="flex items-center justify-between bg-white rounded-2xl px-4 py-3.5 ring-1 ring-slate-200 text-left active:scale-[0.99] transition"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${rs.dot}`} aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-slate-800 truncate">
                        {item.roomName} · {item.slotLabel}
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5 truncate">
                        {item.owner}
                        {item.realName && <span className="text-slate-400"> ({item.realName})</span>}
                        {item.recurring && <span className="text-indigo-500 font-bold"> (정기)</span>}
                      </p>
                    </div>
                  </div>
                  <ChevronRight size={16} className="text-slate-300 shrink-0" />
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* 예약 상세 팝업 */}
      {detailItem && (
        <div
          className="absolute inset-0 z-20 flex items-end justify-center bg-black/40"
          onClick={() => setDetailItem(null)}
        >
          <div
            className="w-full bg-white rounded-t-3xl px-6 pt-6 pb-8 animate-[slideUp_.2s_ease]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto mb-5" />

            <div className="flex items-center gap-3 mb-5">
              <div className="w-12 h-12 rounded-2xl bg-indigo-50 flex items-center justify-center shrink-0">
                <User size={22} className="text-indigo-500" />
              </div>
              <div>
                <p className="text-base font-black text-slate-800">
                  {detailItem.realName || detailItem.owner}
                  {detailItem.dormant && (
                    <span className="ml-1.5 text-[10px] font-bold text-slate-500 bg-slate-200 px-1.5 py-0.5 rounded-md">휴면</span>
                  )}
                </p>
                <p className="text-xs text-slate-400">{detailItem.owner}</p>
              </div>
            </div>

            <div className="flex flex-col gap-2 bg-slate-50 rounded-2xl p-4 text-sm">
              <Row label="동아리방" value={detailItem.roomName} />
              <Row label="날짜" value={formatHeaderDate(date)} />
              <Row label="시간" value={detailItem.slotLabel} />
              <Row
                label="사유"
                value={
                  <span className="inline-flex items-center gap-1.5">
                    <span className={`w-2 h-2 rounded-full ${reasonOf(detailItem.reason).dot}`} aria-hidden="true" />
                    {reasonOf(detailItem.reason).label}
                  </span>
                }
              />
              {detailItem.grade && <Row label="학년" value={detailItem.grade} />}
              {detailItem.instrument && <Row label="악기" value={detailItem.instrument} />}
              {detailItem.recurring && <Row label="유형" value="매주 반복 예약(정기)" />}
              {detailItem.createdAt && (
                <Row label="예약 시각" value={new Date(detailItem.createdAt).toLocaleString()} />
              )}
            </div>

            <button
              onClick={() => {
                setPendingCancel(detailItem);
                setDetailItem(null);
              }}
              className="w-full mt-4 flex items-center justify-center gap-1.5 py-3.5 rounded-2xl bg-rose-50 text-rose-600 font-bold text-sm active:scale-[0.98]"
            >
              <Trash2 size={15} /> {detailItem.recurring ? "이 날짜만 취소" : "이 예약 취소"}
            </button>
            {detailItem.recurring && detailItem.seriesId && (
              <button
                onClick={() => {
                  setPendingCancelSeries(detailItem);
                  setDetailItem(null);
                }}
                className="w-full mt-2 flex items-center justify-center gap-1.5 py-3.5 rounded-2xl bg-rose-100 text-rose-700 font-bold text-sm active:scale-[0.98]"
              >
                <Trash2 size={15} /> 정기예약 전체 취소 (4주)
              </button>
            )}
            <button
              onClick={() => setDetailItem(null)}
              className="w-full mt-2 py-2.5 rounded-xl text-sm font-bold text-slate-400"
            >
              닫기
            </button>
          </div>
        </div>
      )}

      <ConfirmSheet
        open={!!pendingCancel}
        title="이 예약을 취소할까요?"
        desc={pendingCancel ? `${pendingCancel.roomName} · ${formatHeaderDate(date)} · ${pendingCancel.slotLabel} · ${pendingCancel.owner}` : ""}
        confirmLabel="예약 취소"
        onConfirm={() => {
          onCancel(pendingCancel.roomId, dateKey, pendingCancel.slotId);
          setPendingCancel(null);
        }}
        onClose={() => setPendingCancel(null)}
      />

      <ConfirmSheet
        open={!!pendingCancelSeries}
        title="정기예약 전체를 취소할까요?"
        desc={
          pendingCancelSeries
            ? `${pendingCancelSeries.roomName} · ${pendingCancelSeries.slotLabel} · ${pendingCancelSeries.owner}님의 4주치 정기예약이 모두 취소돼요.`
            : ""
        }
        confirmLabel="전체 취소"
        onConfirm={() => {
          onCancelSeries(pendingCancelSeries.seriesId);
          setPendingCancelSeries(null);
        }}
        onClose={() => setPendingCancelSeries(null)}
      />
    </div>
  );
}

// 관리자 관리: 현재 관리자 목록 + 새 관리자 추가/제거
function AdminAdmins({ nickname, users, admins, onGrant, onRevoke }) {
  const [selectedUid, setSelectedUid] = useState("");
  const [pendingRevoke, setPendingRevoke] = useState(null);

  const userList = useMemo(
    () => Object.entries(users || {}).map(([uid, u]) => ({ uid, ...u })),
    [users]
  );

  const adminList = useMemo(() => {
    return Object.keys(admins || {}).map((uid) => {
      const profile = users?.[uid];
      return { uid, username: profile?.username || uid.slice(0, 8), name: profile?.name || "" };
    });
  }, [admins, users]);

  const nonAdminUsers = userList.filter((u) => !admins?.[u.uid]);
  const canRevoke = adminList.length > 1; // 최소 1명은 남겨둠

  const handleGrant = () => {
    if (!selectedUid) return;
    onGrant(selectedUid);
    setSelectedUid("");
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3">
      {/* 관리자 추가 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">관리자 추가</p>
      <div className="flex gap-2 mb-5">
        <select
          value={selectedUid}
          onChange={(e) => setSelectedUid(e.target.value)}
          className="flex-1 bg-white rounded-xl px-3 py-3 text-sm ring-1 ring-slate-200 outline-none focus:ring-2 focus:ring-indigo-400"
        >
          <option value="">회원을 선택하세요</option>
          {nonAdminUsers.map((u) => (
            <option key={u.uid} value={u.uid}>
              {u.username} ({u.name})
            </option>
          ))}
        </select>
        <button
          onClick={handleGrant}
          disabled={!selectedUid}
          className={`px-4 rounded-xl text-sm font-bold ${
            selectedUid ? "bg-indigo-600 text-white active:scale-[0.98]" : "bg-slate-200 text-slate-400"
          }`}
        >
          추가
        </button>
      </div>

      {/* 현재 관리자 목록 */}
      <p className="text-xs font-bold text-slate-500 px-1 mb-2">현재 관리자 ({adminList.length}명)</p>
      <div className="flex flex-col gap-2">
        {adminList.map((a) => (
          <div key={a.uid} className="flex items-center justify-between bg-white rounded-2xl px-4 py-3 ring-1 ring-slate-200">
            <div className="flex items-center gap-2">
              <ShieldCheck size={16} className="text-indigo-500" />
              <span className="text-sm font-bold text-slate-800">{a.username}</span>
              {a.name && <span className="text-xs text-slate-400">({a.name})</span>}
              {a.username === nickname && (
                <span className="text-[10px] font-bold text-indigo-500 bg-indigo-50 px-1.5 py-0.5 rounded-md">나</span>
              )}
            </div>
            <button
              onClick={() => canRevoke && setPendingRevoke(a)}
              disabled={!canRevoke}
              className={`flex items-center gap-1 text-xs font-bold px-3 py-2 rounded-xl active:scale-95 ${
                canRevoke ? "text-rose-500 bg-rose-50" : "text-slate-300 bg-slate-50"
              }`}
            >
              <Trash2 size={13} /> 해제
            </button>
          </div>
        ))}
      </div>
      {!canRevoke && (
        <p className="text-[11px] text-slate-400 mt-2 px-1">관리자가 한 명뿐이면 해제할 수 없어요.</p>
      )}

      <ConfirmSheet
        open={!!pendingRevoke}
        title="관리자 권한을 해제할까요?"
        desc={pendingRevoke ? `${pendingRevoke.username}님의 관리자 권한이 사라져요.` : ""}
        confirmLabel="권한 해제"
        onConfirm={() => {
          onRevoke(pendingRevoke.uid);
          setPendingRevoke(null);
        }}
        onClose={() => setPendingRevoke(null)}
      />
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
  // 휴관(임시 예약 차단) 목록 — 로그인한 사람이면 누구나 조회 가능(예약 화면에 이유 표시용)
  const [closures, setClosures] = useState({});
  // 지금 동방에 있다고 알린 사람들 { roomId: { uid: {...} } }
  const [presence, setPresence] = useState({});
  // 내가 관리자인지 여부
  const [isAdmin, setIsAdmin] = useState(false);
  // 내 프로필 (휴면 여부 등)
  const [myProfile, setMyProfile] = useState(null);
  const [profileLoaded, setProfileLoaded] = useState(false); // 첫 스냅샷이 실제로 도착했는지(로딩중 vs 진짜 삭제됨 구분용)
  const isDormant = !!myProfile?.dormant;
  // 회원 프로필 { uid: { username, name, grade, instrument } } — 관리자만 전체 조회 가능
  const [users, setUsers] = useState({});
  // 현재 관리자 목록 { uid: true } — 관리자만 전체 조회 가능
  const [admins, setAdmins] = useState({});
  // 비밀번호 재설정 요청 목록 — 관리자만 조회 가능
  const [resetRequests, setResetRequests] = useState({});
  // 도움말 위젯을 통한 문의 목록 — 관리자만 조회 가능
  const [supportMessages, setSupportMessages] = useState({});
  // 도움말 위젯을 통한 버그 제보 목록 — 관리자만 조회 가능
  const [bugReports, setBugReports] = useState({});
  // 예약 오픈 규칙(요일·시각) — 관리자가 바꿀 수 있음, 기본값은 일요일 11시
  const [bookingOpenConfig, setBookingOpenConfig] = useState(DEFAULT_BOOKING_OPEN);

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

  useEffect(() => {
    const configRef = ref(db, "clubRoomScheduler/settings/bookingOpen");
    const unsub = onValue(configRef, (snap) => {
      const val = snap.val();
      setBookingOpenConfig(val && typeof val.weekday === "number" && typeof val.hour === "number" ? val : DEFAULT_BOOKING_OPEN);
    });
    return unsub;
  }, []);

  useEffect(() => {
    const closuresRef = ref(db, "clubRoomScheduler/roomClosures");
    const unsub = onValue(closuresRef, (snap) => {
      setClosures(snap.val() || {});
    });
    return unsub;
  }, []);

  // 동방 입장 기록. 남의 기록은 지울 권한이 없으므로 화면에서 걸러 보여주고,
  // 내 기록만 이용 시간이 지났으면 이 자리에서 정리한다.
  useEffect(() => {
    const presenceRef = ref(db, "clubRoomScheduler/roomPresence");
    const unsub = onValue(presenceRef, (snap) => {
      const val = snap.val() || {};
      setPresence(val);
      const uid = auth.currentUser?.uid;
      if (!uid) return;
      ROOMS.forEach((r) => {
        const mine = val?.[r.id]?.[uid];
        if (mine && (!mine.endAt || mine.endAt <= Date.now())) {
          remove(ref(db, `clubRoomScheduler/roomPresence/${r.id}/${uid}`)).catch(() => {});
        }
      });
    });
    return unsub;
  }, []);

  // 내 관리자 여부 확인 (본인 uid 노드만 읽음 — 일반 사용자도 허용된 경로)
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const unsub = onValue(ref(db, `clubRoomScheduler/admins/${uid}`), (snap) => {
      setIsAdmin(!!snap.val());
    });
    return unsub;
  }, []);

  // 내 프로필 구독 (본인 노드만 읽음 → 휴면 여부 파악)
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const unsub = onValue(ref(db, `clubRoomScheduler/users/${uid}`), (snap) => {
      setMyProfile(snap.val() || null);
      setProfileLoaded(true);
    });
    return unsub;
  }, []);

  // 프로필이 사라진 상태(관리자가 삭제함)면 즉시 로그아웃 + 이 기기에 저장된 로그인 정보도 삭제
  // (profileLoaded로 "아직 로딩중"과 "정말로 삭제됨"을 구분해서, 로딩 중에 오작동하지 않게 함)
  const selfDeletingRef = useRef(false); // 본인이 스스로 탈퇴한 경우 중복 알림/로그아웃 방지용
  useEffect(() => {
    if (profileLoaded && myProfile === null) {
      if (selfDeletingRef.current) {
        selfDeletingRef.current = false; // 이미 본인 탈퇴 흐름에서 로그아웃 처리 중 — 여기선 건너뜀
        return;
      }
      clearRememberedLogin();
      alert("계정 정보를 찾을 수 없어요. 관리자에 의해 삭제됐을 수 있어요. 로그아웃할게요.");
      onLogout();
    }
  }, [profileLoaded, myProfile, onLogout]);

  // 관리자일 때만 전체 회원·전체 관리자 목록을 구독 (보안 규칙상 관리자만 읽기 허용)
  useEffect(() => {
    if (!isAdmin) return;
    const unsubUsers = onValue(ref(db, "clubRoomScheduler/users"), (snap) => {
      setUsers(snap.val() || {});
    });
    const unsubAdmins = onValue(ref(db, "clubRoomScheduler/admins"), (snap) => {
      setAdmins(snap.val() || {});
    });
    const unsubReset = onValue(ref(db, "clubRoomScheduler/passwordResetRequests"), (snap) => {
      setResetRequests(snap.val() || {});
    });
    const unsubSupport = onValue(ref(db, "clubRoomScheduler/supportMessages"), (snap) => {
      setSupportMessages(snap.val() || {});
    });
    const unsubBugs = onValue(ref(db, "clubRoomScheduler/bugReports"), (snap) => {
      setBugReports(snap.val() || {});
    });
    return () => {
      unsubUsers();
      unsubAdmins();
      unsubReset();
      unsubSupport();
      unsubBugs();
    };
  }, [isAdmin]);

  // 재설정 요청 처리 완료 표시(삭제)
  const clearResetRequest = useCallback(async (username) => {
    await remove(ref(db, `clubRoomScheduler/passwordResetRequests/${username}`));
  }, []);

  // 문의 처리 완료 표시(삭제)
  const clearSupportMessage = useCallback(async (id) => {
    await remove(ref(db, `clubRoomScheduler/supportMessages/${id}`));
  }, []);

  // 문의에 답변 달기(처리완료 전까지 목록에 계속 남음)
  const replySupportMessage = useCallback(async (id, replyText) => {
    await update(ref(db, `clubRoomScheduler/supportMessages/${id}`), {
      reply: replyText,
      repliedAt: Date.now(),
    });
  }, []);

  // 버그 제보 처리 완료 표시(삭제)
  const clearBugReport = useCallback(async (id) => {
    await remove(ref(db, `clubRoomScheduler/bugReports/${id}`));
  }, []);

  // 버그 제보에 답변 달기
  const replyBugReport = useCallback(async (id, replyText) => {
    await update(ref(db, `clubRoomScheduler/bugReports/${id}`), {
      reply: replyText,
      repliedAt: Date.now(),
    });
  }, []);

  const reserve = useCallback(
    async (roomId, dateKey, slotId, reason, extra = {}, opts = {}) => {
      const uid = auth.currentUser?.uid;
      if (!uid) return { committed: false };
      if (isDormant) {
        if (!opts.silent) alert("휴면 계정은 예약할 수 없어요.");
        return { committed: false };
      }
      const slotRef = ref(db, `clubRoomScheduler/reservations/${roomId}/${dateKey}/${slotId}`);
      const result = await runTransaction(slotRef, (current) => {
        if (current) return;
        return {
          owner: nickname,
          ownerUid: uid,
          // 다른 회원 화면에서 "이름 (학년)"으로 보여주기 위한 비정규화 저장
          // (일반 회원은 남의 프로필을 읽을 수 없어서 예약에 함께 담아둠)
          ...(myProfile?.name ? { ownerName: myProfile.name, ownerGrade: myProfile.grade || "" } : {}),
          avatar: "🧑‍💻",
          reason: reason || "etc",
          createdAt: Date.now(),
          ...extra,
        };
      });
      if (!result.committed && !opts.silent) {
        const conflictOwnerUid = result.snapshot?.val()?.ownerUid;
        if (conflictOwnerUid && conflictOwnerUid === uid) {
          alert("이미 이 시간에 예약하신 상태예요.");
        } else {
          alert("방금 다른 분이 먼저 예약했어요. 다른 시간을 골라주세요.");
        }
      }
      return result;
    },
    [nickname, isDormant, myProfile]
  );

  const cancel = useCallback(async (roomId, dateKey, slotId) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const slotRef = ref(db, `clubRoomScheduler/reservations/${roomId}/${dateKey}/${slotId}`);
    await remove(slotRef);
  }, []);

  // 동방 입장 기록 남기기 — 한 사람은 한 방에만 있을 수 있으므로 다른 방 기록은 지운다
  const enterRoom = useCallback(
    async (roomId, end) => {
      const uid = auth.currentUser?.uid;
      if (!uid) return;
      if (isDormant) {
        alert("휴면 계정은 동방 입장을 기록할 수 없어요.");
        return;
      }
      try {
        await set(ref(db, `clubRoomScheduler/roomPresence/${roomId}/${uid}`), {
          owner: nickname,
          name: myProfile?.name || "",
          grade: myProfile?.grade || "",
          startAt: Date.now(),
          endAt: end.getTime(),
        });
        for (const r of ROOMS) {
          if (r.id !== roomId) await remove(ref(db, `clubRoomScheduler/roomPresence/${r.id}/${uid}`));
        }
      } catch {
        alert("입장 기록을 저장하지 못했어요. 잠시 뒤 다시 시도해주세요.");
      }
    },
    [nickname, myProfile, isDormant]
  );

  // 퇴실 — 모든 방에서 내 기록을 지운다
  const leaveRoom = useCallback(async () => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    for (const r of ROOMS) {
      await remove(ref(db, `clubRoomScheduler/roomPresence/${r.id}/${uid}`));
    }
  }, []);

  // 예약을 옮기지 않고 사유만 바꿀 때 (내 예약 수정 시트에서 사용)
  const updateReservationReason = useCallback(async (roomId, dateKey, slotId, reason) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    await update(ref(db, `clubRoomScheduler/reservations/${roomId}/${dateKey}/${slotId}`), {
      reason: reason || "etc",
    });
  }, []);

  // 정기예약 전체(같은 seriesId) 취소 — 관리자 전용
  const cancelSeries = useCallback(
    async (seriesId) => {
      if (!seriesId) return;
      const updates = {};
      Object.entries(reservations || {}).forEach(([roomId, byDate]) => {
        Object.entries(byDate || {}).forEach(([dateKey, bySlot]) => {
          Object.entries(bySlot || {}).forEach(([slotId, res]) => {
            if (res.seriesId === seriesId) {
              updates[`${roomId}/${dateKey}/${slotId}`] = null;
            }
          });
        });
      });
      if (Object.keys(updates).length === 0) return;
      await update(ref(db, "clubRoomScheduler/reservations"), updates);
    },
    [reservations]
  );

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

  // 휴관(임시 예약 차단) 추가/삭제 — 관리자만 쓰기 가능(보안 규칙)
  const addClosure = useCallback(
    async ({ roomId, startDate, endDate, reason }) => {
      const closuresRef = ref(db, "clubRoomScheduler/roomClosures");
      await push(closuresRef, {
        roomId,
        startDate,
        endDate,
        reason: reason || "",
        createdBy: nickname,
        createdAt: Date.now(),
      });
    },
    [nickname]
  );
  const deleteClosure = useCallback(async (closureId) => {
    await remove(ref(db, `clubRoomScheduler/roomClosures/${closureId}`));
  }, []);

  // 예약 오픈 규칙(요일·시각) 변경 — 관리자만 쓰기 가능(보안 규칙)
  const updateBookingOpenConfig = useCallback(async ({ weekday, hour }) => {
    await set(ref(db, "clubRoomScheduler/settings/bookingOpen"), { weekday, hour });
  }, []);

  // 관리자 추가/제거 (본인도 관리자여야 규칙상 허용됨)
  const grantAdmin = useCallback(async (uid) => {
    await set(ref(db, `clubRoomScheduler/admins/${uid}`), true);
  }, []);
  const revokeAdmin = useCallback(async (uid) => {
    await remove(ref(db, `clubRoomScheduler/admins/${uid}`));
  }, []);

  // 특정 uid의 모든 예약 기록을 한 번에 삭제 (캘린더 행사·시험은 손대지 않음)
  const removeAllReservationsForUid = useCallback(
    async (uid) => {
      const updates = {};
      Object.entries(reservations || {}).forEach(([roomId, byDate]) => {
        Object.entries(byDate || {}).forEach(([dateKey, bySlot]) => {
          Object.entries(bySlot || {}).forEach(([slotId, res]) => {
            if (res.ownerUid === uid) {
              updates[`${roomId}/${dateKey}/${slotId}`] = null;
            }
          });
        });
      });
      if (Object.keys(updates).length === 0) return;
      await update(ref(db, "clubRoomScheduler/reservations"), updates);
    },
    [reservations]
  );

  // 본인이 스스로 계정을 완전히 삭제 (비밀번호 재인증 필요) — Firebase 계정 자체까지 삭제되는 유일한 경로
  const selfDeleteAccount = useCallback(
    async (currentPassword) => {
      const user = auth.currentUser;
      if (!user) throw new Error("로그인이 필요해요.");

      // 1) 비밀번호 재인증 먼저 — 틀리면 아무 데이터도 건드리지 않고 여기서 중단
      try {
        const cred = EmailAuthProvider.credential(user.email, currentPassword);
        await reauthenticateWithCredential(user, cred);
      } catch (e) {
        if (e.code === "auth/wrong-password" || e.code === "auth/invalid-credential")
          throw new Error("비밀번호가 일치하지 않아요.");
        throw e;
      }

      // 2) 여기서부터는 되돌릴 수 없는 실제 삭제
      selfDeletingRef.current = true;
      const uid = user.uid;
      await removeAllReservationsForUid(uid);
      if (isAdmin) {
        try {
          await remove(ref(db, `clubRoomScheduler/admins/${uid}`));
        } catch {
          /* 무시 */
        }
      }
      const username = myProfile?.username;
      if (username) {
        try {
          await remove(ref(db, `clubRoomScheduler/usernameIndex/${username}`));
        } catch {
          /* 무시 */
        }
        try {
          await remove(ref(db, `clubRoomScheduler/resetVerify/${username}`));
        } catch {
          /* 무시 */
        }
      }
      try {
        await remove(ref(db, `clubRoomScheduler/users/${uid}`));
      } catch {
        /* 무시 */
      }

      clearRememberedLogin();
      await deleteUser(user); // Firebase 로그인 계정 자체를 완전히 삭제 (이 즉시 인증 상태가 로그아웃으로 바뀜)
    },
    [isAdmin, myProfile, removeAllReservationsForUid]
  );

  // 회원 삭제: users에서 제거. 본인 계정이면 삭제 후 로그아웃. 예약 내역도 함께 삭제.
  const deleteMember = useCallback(
    async (member) => {
      const isSelf = member.uid === auth.currentUser?.uid;
      if (isSelf) selfDeletingRef.current = true;
      await remove(ref(db, `clubRoomScheduler/users/${member.uid}`));
      await remove(ref(db, `clubRoomScheduler/admins/${member.uid}`)); // 관리자였다면 함께 정리
      await removeAllReservationsForUid(member.uid); // 예약 내역 전체 삭제 (캘린더 행사·시험은 제외)
      // 아이디 색인·본인확인 색인도 함께 정리(단, 실제 Firebase 계정 자체는 이걸로 안 지워짐 — 아래 안내 참고)
      if (member.username) {
        try {
          await remove(ref(db, `clubRoomScheduler/usernameIndex/${member.username}`));
        } catch {
          /* 무시 */
        }
        try {
          await remove(ref(db, `clubRoomScheduler/resetVerify/${member.username}`));
        } catch {
          /* 무시 */
        }
      }
      if (isSelf) {
        await onLogout();
      }
    },
    [onLogout, removeAllReservationsForUid]
  );

  // 휴면 토글: users/{uid}/dormant 값을 반전. 휴면 처리(false→true) 시 예약 내역도 함께 삭제.
  const toggleDormant = useCallback(
    async (member) => {
      const becomingDormant = !member.dormant;
      await update(ref(db, `clubRoomScheduler/users/${member.uid}`), {
        dormant: becomingDormant,
      });
      if (becomingDormant) {
        await removeAllReservationsForUid(member.uid);
      }
    },
    [removeAllReservationsForUid]
  );

  // 내 프로필 수정 (이름·학년·악기, 알림 설정 등) — 본인 노드만 쓰므로 규칙 변경 불필요
  const updateMyProfile = useCallback(async (data) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    await update(ref(db, `clubRoomScheduler/users/${uid}`), data);
  }, []);

  // 선택된 인원 일괄 진급: 본과4학년(마지막 학년)은 진급 대상이면 자동으로 휴면 처리
  const bulkPromote = useCallback(
    async (uids) => {
      const updates = {};
      const verifyUpdates = {};
      const graduatingUids = []; // 최고 학년 졸업(자동 휴면) 대상 — 예약도 함께 삭제
      uids.forEach((uid) => {
        const u = users?.[uid];
        if (!u || u.dormant) return;
        const idx = GRADES.indexOf(u.grade);
        if (idx === -1) return;
        if (idx === GRADES.length - 1) {
          updates[`${uid}/dormant`] = true; // 최고 학년 진급 대상 → 졸업 처리(휴면)
          graduatingUids.push(uid);
        } else {
          const newGrade = GRADES[idx + 1];
          updates[`${uid}/grade`] = newGrade;
          if (u.username) verifyUpdates[`${u.username}/grade`] = newGrade;
        }
      });
      if (Object.keys(updates).length === 0) return;
      await update(ref(db, "clubRoomScheduler/users"), updates);
      if (Object.keys(verifyUpdates).length > 0) {
        try {
          await update(ref(db, "clubRoomScheduler/resetVerify"), verifyUpdates);
        } catch {
          /* 본인확인 색인 동기화 실패는 무시(다음 로그인 때 자동 복구됨) */
        }
      }
      for (const uid of graduatingUids) {
        await removeAllReservationsForUid(uid);
      }
    },
    [users, removeAllReservationsForUid]
  );

  // 개별 회원의 학년·악기를 관리자가 직접 수정
  const updateMemberFields = useCallback(
    async (uid, fields) => {
      await update(ref(db, `clubRoomScheduler/users/${uid}`), fields);
      const username = users?.[uid]?.username;
      if (username) {
        const verifyPatch = {};
        if (fields.grade !== undefined) verifyPatch.grade = fields.grade;
        if (fields.instrument !== undefined) verifyPatch.instrument = fields.instrument;
        if (Object.keys(verifyPatch).length > 0) {
          try {
            await update(ref(db, `clubRoomScheduler/resetVerify/${username}`), verifyPatch);
          } catch {
            /* 무시 */
          }
        }
      }
    },
    [users]
  );

  // 선택한 특정 회원들의 악기를 한 번에 변경
  const bulkSetInstrument = useCallback(
    async (uids, instrument) => {
      const updates = {};
      const verifyUpdates = {};
      uids.forEach((uid) => {
        updates[`${uid}/instrument`] = instrument;
        const username = users?.[uid]?.username;
        if (username) verifyUpdates[`${username}/instrument`] = instrument;
      });
      if (Object.keys(updates).length === 0) return;
      await update(ref(db, "clubRoomScheduler/users"), updates);
      if (Object.keys(verifyUpdates).length > 0) {
        try {
          await update(ref(db, "clubRoomScheduler/resetVerify"), verifyUpdates);
        } catch {
          /* 무시 */
        }
      }
    },
    [users]
  );

  // 헤더: 화면별 제목과 뒤로가기 동작
  const HEADER = {
    home: { title: null, back: null },
    pickDay: { title: "예약할 요일 고르기", back: "home" },
    slots: { title: formatHeaderDate(selectedDate), back: "pickDay" },
    mine: { title: "예약 확인", back: "home" },
    calendar: { title: "캘린더", back: "home" },
    admin: { title: "관리자 페이지", back: "home" },
    noti: { title: "알림", back: "home" },
    profile: { title: "내 정보", back: "home" },
    password: { title: "비밀번호 변경", back: "profile" },
    deleteAccount: { title: "계정 삭제", back: "profile" },
  }[nav];

  return (
    <div className="flex flex-col h-full" style={{ background: APP_BG }}>
      {/* 헤더 */}
      <header className="shrink-0 px-4 pb-3 bg-white border-b border-slate-100" style={{ paddingTop: "max(1.25rem, env(safe-area-inset-top))" }}>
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
              <img src="/logo-mark.png" alt="" className="w-6 h-6 object-contain" />
            </div>
          )}
          <h1 className="text-lg font-black text-slate-800 flex-1">
            {HEADER.title || APP_NAME}
          </h1>
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 bg-slate-100 px-2.5 py-1.5 rounded-xl">
            <span className="text-sm">🧑‍💻</span>
            {nameWithGrade(myProfile?.name, myProfile?.grade, nickname)}
          </div>
        </div>
      </header>

      {/* 본문 — 각 화면이 flex-1/shrink-0으로 높이를 나눠 갖고 자기 안에서 스크롤하므로
          여기가 반드시 세로 flex 컨테이너여야 한다 (아니면 화면이 잘려 나감) */}
      <main className="flex-1 relative overflow-hidden flex flex-col">
        {nav === "home" && (
          <MenuScreen
            nickname={nickname}
            myProfile={myProfile}
            isAdmin={isAdmin}
            isDormant={isDormant}
            presence={presence}
            reservations={reservations}
            closures={closures}
            onEnterRoom={enterRoom}
            onLeaveRoom={leaveRoom}
            onReserve={() => {
              if (isDormant) {
                alert("휴면 계정은 예약할 수 없어요. 관리자에게 문의해 휴면을 해제해주세요.");
                return;
              }
              setNav("pickDay");
            }}
            onCheck={() => setNav("mine")}
            onCalendar={() => setNav("calendar")}
            onNoti={() => setNav("noti")}
            onProfile={() => setNav("profile")}
            onAdmin={() => setNav("admin")}
          />
        )}
        {nav === "pickDay" && (
          <WeekDayPicker
            nickname={nickname}
            isAdmin={isAdmin}
            reservations={reservations}
            closures={closures}
            bookingOpenConfig={bookingOpenConfig}
            onPickDay={(d) => {
              setSelectedDate(d);
              setNav("slots");
            }}
          />
        )}
        {nav === "slots" && (
          <ReserveSlots
            nickname={nickname}
            isAdmin={isAdmin}
            reservations={reservations}
            closures={closures}
            bookingOpenConfig={bookingOpenConfig}
            onReserve={reserve}
            onCancel={cancel}
            onCancelSeries={cancelSeries}
            date={selectedDate}
            setDate={setSelectedDate}
            onBack={() => setNav("pickDay")}
          />
        )}
        {nav === "mine" && (
          <MyReservationsTab
            nickname={nickname}
            reservations={reservations}
            closures={closures}
            onReserve={reserve}
            onCancel={cancel}
            onCancelSeries={cancelSeries}
            onUpdateReason={updateReservationReason}
          />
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
        {nav === "admin" && (
          <AdminPage
            nickname={nickname}
            users={users}
            admins={admins}
            reservations={reservations}
            resetRequests={resetRequests}
            closures={closures}
            supportMessages={supportMessages}
            bugReports={bugReports}
            onCancelReservation={cancel}
            onCancelSeriesReservation={cancelSeries}
            onGrantAdmin={grantAdmin}
            onRevokeAdmin={revokeAdmin}
            onDeleteMember={deleteMember}
            onToggleDormant={toggleDormant}
            onBulkPromote={bulkPromote}
            onBulkSetInstrument={bulkSetInstrument}
            onUpdateMemberFields={updateMemberFields}
            onClearResetRequest={clearResetRequest}
            onClearSupportMessage={clearSupportMessage}
            onReplySupportMessage={replySupportMessage}
            onClearBugReport={clearBugReport}
            onReplyBugReport={replyBugReport}
            onAddClosure={addClosure}
            onDeleteClosure={deleteClosure}
            bookingOpenConfig={bookingOpenConfig}
            onUpdateBookingOpenConfig={updateBookingOpenConfig}
          />
        )}
        {nav === "noti" && (
          <NotificationsTab
            nickname={nickname}
            reservations={reservations}
            calendarEvents={calendarEvents}
            myProfile={myProfile}
            onGoProfile={() => setNav("profile")}
          />
        )}
        {nav === "profile" && (
          <ProfileTab
            nickname={nickname}
            myProfile={myProfile}
            onUpdateProfile={updateMyProfile}
            onLogout={onLogout}
            onGoPasswordChange={() => setNav("password")}
            onGoDeleteAccount={() => setNav("deleteAccount")}
          />
        )}
        {nav === "password" && (
          <PasswordChangeScreen onDone={() => setNav("profile")} />
        )}
        {nav === "deleteAccount" && (
          <AccountDeleteScreen onDelete={selfDeleteAccount} />
        )}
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
  const [forgotUsername, setForgotUsername] = useState(""); // 로그인 화면에서 넘어올 때 입력해둔 아이디

  // 로그인 상태를 Firebase가 관리 → 로그인 화면은 생략하지 않고,
  // 대신 로그인 화면에서 "정보 기억하기"로 아이디·비밀번호만 자동 입력됨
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

  // 데스크톱에서 목업 카드 주변까지 같은 바탕색. 카드는 그림자로 구분된다
  return (
    <div
      className="w-full min-h-[100dvh] sm:min-h-screen flex items-center justify-center sm:py-6"
      style={{ background: APP_BG }}
    >
      <style>{`@keyframes slideUp { from { transform: translateY(100%); } to { transform: translateY(0); } }`}</style>
      {/* 모바일: 화면 전체를 꽉 채움 / 데스크톱(sm 이상): 휴대폰 목업처럼 카드로 표시 */}
      <div
        className="relative overflow-hidden w-full h-[100dvh] rounded-none shadow-none sm:w-full sm:max-w-[430px] sm:h-[820px] sm:rounded-[28px] sm:shadow-2xl"
        style={{ background: APP_BG }}
      >
        {screen === "splash" && <SplashScreen onNext={() => setScreen("login")} />}
        {screen === "login" && (
          <LoginScreen
            onLogin={handleLogin}
            onGoSignup={() => setScreen("signup")}
            onGoForgotPassword={(typedUsername) => {
              setForgotUsername(typedUsername);
              setScreen("forgotPassword");
            }}
          />
        )}
        {screen === "signup" && (
          <SignupScreen onSignedUp={handleLogin} onGoLogin={() => setScreen("login")} />
        )}
        {screen === "forgotPassword" && (
          <ForgotPasswordScreen initialUsername={forgotUsername} onGoLogin={() => setScreen("login")} />
        )}
        {screen === "home" && <HomeShell nickname={nickname} onLogout={handleLogout} />}
      </div>
    </div>
  );
}

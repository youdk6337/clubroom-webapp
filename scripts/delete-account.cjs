/**
 * delete-account.cjs
 * ------------------------------------------------------------
 * 관리자 페이지에서 회원을 "삭제"해도, 그건 프로필 정보(이름·학년·악기 등)만
 * 지우는 것이고 Firebase Authentication에 등록된 로그인 계정 자체는 남아있습니다.
 * 이 스크립트는 그 아이디를 실제로 다시 쓸 수 있게, 옛 계정을 Admin SDK 권한으로
 * 완전히 삭제합니다.
 *
 * ============ 준비물 ============
 * 1) Firebase 콘솔 → 프로젝트 설정 → 서비스 계정 탭 → "새 비공개 키 생성"으로
 *    받은 JSON을 이 스크립트와 같은 폴더에 serviceAccountKey.json 으로 둡니다.
 * 2) 터미널에서 한 번만: npm install firebase-admin
 *
 * ============ 사용법 ============
 *   node delete-account.cjs <아이디>
 *
 * 예시:
 *   node delete-account.cjs minji2024
 * ------------------------------------------------------------
 */

const { initializeApp, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getDatabase } = require("firebase-admin/database");
const path = require("path");

const serviceAccount = require(path.join(__dirname, "serviceAccountKey.json"));

// 본인 프로젝트의 Realtime Database 주소로 바꿔주세요.
const DATABASE_URL = "https://check4practice-default-rtdb.asia-southeast1.firebasedatabase.app/";

const app = initializeApp({
  credential: cert(serviceAccount),
  databaseURL: DATABASE_URL,
});
const auth = getAuth(app);
const db = getDatabase(app);

// 앱 코드(hashNickname)와 완전히 동일한 해시 함수 — 아이디로 이메일을 그대로 재계산합니다.
function hashNickname(nickname) {
  const normalized = String(nickname || "").trim().normalize("NFKC");
  let hash = 2166136261;
  for (const ch of Array.from(normalized)) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
function emailForNickname(nickname) {
  return `u-${hashNickname(nickname)}@users.clubroom.app`;
}

async function main() {
  const [, , username] = process.argv;

  if (!username) {
    console.error("사용법: node delete-account.cjs <아이디>");
    process.exit(1);
  }

  const email = emailForNickname(username);

  let userRecord;
  try {
    userRecord = await auth.getUserByEmail(email);
  } catch (e) {
    console.error(`"${username}" 아이디의 계정을 찾을 수 없어요. 이미 지워졌거나 가입된 적이 없을 수 있어요.`);
    process.exit(1);
  }

  await auth.deleteUser(userRecord.uid);

  // 혹시 앱에서 미처 못 지운 색인이 남아있다면 함께 정리
  await db.ref(`clubRoomScheduler/usernameIndex/${username}`).remove().catch(() => {});
  await db.ref(`clubRoomScheduler/resetVerify/${username}`).remove().catch(() => {});
  await db.ref(`clubRoomScheduler/users/${userRecord.uid}`).remove().catch(() => {});
  await db.ref(`clubRoomScheduler/admins/${userRecord.uid}`).remove().catch(() => {});

  console.log(`✅ "${username}" 계정을 완전히 삭제했어요. 이제 같은 아이디로 다시 가입할 수 있어요.`);
  process.exit(0);
}

main().catch((err) => {
  console.error("오류가 발생했어요:", err.message || err);
  process.exit(1);
});

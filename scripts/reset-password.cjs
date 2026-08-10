/**
 * reset-password.cjs
 * ------------------------------------------------------------
 * 회원이 "비밀번호 찾기"에서 본인확인(이름·학년·악기)을 마치고
 * 관리자 페이지의 "재설정" 탭에 요청이 뜨면, 관리자가 이 스크립트를
 * 본인 컴퓨터에서 한 번 실행해 실제 비밀번호를 바꿔줍니다.
 *
 * Firebase 클라이언트 SDK는 로그인 안 된(비밀번호를 모르는) 계정의
 * 비밀번호를 직접 바꿀 수 없어서, 이 작업만큼은 Admin SDK로 해야 합니다.
 *
 * ============ 준비물 ============
 * 1) Firebase 콘솔 → 프로젝트 설정 → 서비스 계정 탭 → "새 비공개 키 생성"으로
 *    받은 JSON을 이 스크립트와 같은 폴더에 serviceAccountKey.json 으로 둡니다.
 *    (delete-account.cjs 때 이미 만들어두셨다면 그대로 재사용하면 됩니다.)
 * 2) 터미널에서 한 번만: npm install firebase-admin
 *
 * ============ 사용법 ============
 *   node reset-password.cjs <아이디> <새비밀번호>
 *
 * 예시:
 *   node reset-password.cjs minji2024 newPassword123
 * ------------------------------------------------------------
 */

const { initializeApp, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getDatabase } = require("firebase-admin/database");
const path = require("path");

const serviceAccount = require(path.join(__dirname, "serviceAccountKey.json"));

// 본인 프로젝트의 Realtime Database 주소로 바꿔주세요.
// Firebase 콘솔 → Realtime Database 페이지 맨 위에 적힌 주소를 그대로 복사하세요.
const DATABASE_URL = "https://check4practice-default-rtdb.asia-southeast1.firebasedatabase.app/";

const app = initializeApp({
  credential: cert(serviceAccount),
  databaseURL: DATABASE_URL,
});
const auth = getAuth(app);
const db = getDatabase(app);

async function main() {
  const [, , username, newPassword] = process.argv;

  if (!username || !newPassword) {
    console.error("사용법: node reset-password.cjs <아이디> <새비밀번호>");
    process.exit(1);
  }
  if (newPassword.length < 6) {
    console.error("새 비밀번호는 6자 이상이어야 해요.");
    process.exit(1);
  }

  // 1) 아이디 → 이메일 매핑을 찾는다 (앱의 usernameIndex와 동일한 구조)
  const indexSnap = await db.ref(`clubRoomScheduler/usernameIndex/${username}`).get();
  if (!indexSnap.exists()) {
    console.error(`"${username}" 아이디를 usernameIndex에서 찾을 수 없어요. 아이디 철자를 확인해주세요.`);
    process.exit(1);
  }
  const email = indexSnap.val();

  // 2) 그 이메일로 가입된 Firebase Auth 계정을 찾아 비밀번호를 강제로 바꾼다
  const userRecord = await auth.getUserByEmail(email);
  await auth.updateUser(userRecord.uid, { password: newPassword });

  console.log(`✅ "${username}" 계정의 비밀번호를 변경했어요.`);
  console.log("이제 관리자 페이지의 재설정 탭에서 '처리 완료'를 눌러 요청을 지워주세요.");
  process.exit(0);
}

main().catch((err) => {
  console.error("오류가 발생했어요:", err.message || err);
  process.exit(1);
});

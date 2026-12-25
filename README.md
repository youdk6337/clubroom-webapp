# 동방IN — 관현악단·파르벤 동방 예약/입장 앱 (ClubIN)

## 1. 프로젝트 개요

대학 관현악단 동아리를 위한 동아리방 예약·입장 웹앱(PWA).
React + Vite로 만든 프론트엔드와 Firebase(Authentication + Realtime Database)를 백엔드로 사용하는 단일 페이지 앱이다.
전체 로직은 `src/ClubRoomScheduler.jsx` 한 파일에 들어있고, 휴대폰에 설치해 네이티브 앱처럼 쓸 수 있다(PWA).

## 2. 기술 스택

- React (JS) + Vite
- vite-plugin-pwa (PWA 매니페스트·서비스워커 자동 생성)
- Tailwind CSS v4 (@tailwindcss/vite 플러그인)
- lucide-react (아이콘)
- Firebase Authentication (이메일/비밀번호 방식, 실제 이메일이 아닌 아이디 기반 가짜 이메일 사용)
- Firebase Realtime Database (예약/캘린더/회원/관리자 데이터 저장)
- Firebase Hosting (배포)
- Node.js + firebase-admin (관리자용 로컬 스크립트 2종)

## 3. 주요 기능

### 3-1. 회원가입 / 로그인

- 아이디 + 비밀번호로 가입 및 로그인 (이메일 사용 안 함)
- 가입 시 이름, 학년(예과1학년~본과4학년), 악기(1Vn~Tpt) 입력
- 아이디는 영문/숫자 4~20자, 비밀번호는 6~30자
- 회원가입/로그인 화면 모두에 "로그인 정보 기억하기" 체크박스
  - 체크 시 이 기기에 아이디·비밀번호가 저장되어 다음 로그인 화면에 자동으로 채워짐 (로그인 화면 자체를 건너뛰지는 않음)
- 로그인 2회 이상 실패 시 "비밀번호를 잊어버리셨나요?" 링크 노출
- 삭제된 계정으로 로그인 시도 시, 인증은 되더라도 프로필이 없으면 그 자리에서 즉시 재로그아웃되어 로그인 화면을 벗어나지 못함
- 이미 로그인해서 쓰던 중 관리자가 계정을 삭제하면 실시간으로 감지해 즉시 강제 로그아웃 + 저장된 로그인 정보 삭제

### 3-2. 비밀번호 찾기

- 아이디 입력 → 가입 여부 확인
- 이름 + 학년 + 악기를 정확히 입력/선택해야 본인확인 통과 (이름은 해시로만 저장/비교, 평문 노출 안 함)
- 통과 시 관리자에게 "재설정 요청"이 접수됨
- 실제 비밀번호 교체는 관리자가 로컬 스크립트(`reset-password.cjs`)로 수동 처리 (Firebase 정책상 클라이언트만으로는 완전 자동화 불가)

### 3-3. 동방 입장하기 (현장 이용)

- 메인 화면 최상단 버튼. 예약 없이 지금 바로 동방을 쓰면서 "내가 여기 있다"고 알리는 장치
  (예약이 아니라 현재 이용 상태 표시이며, 별도 노드 `roomPresence`에 저장됨)
- 방(관현악단/파르벤)을 고르고 이용 시간을 1/2/3/4시간 버튼으로 선택
  - 입장 시각부터 계산되며 각 버튼에 종료 예정 시각이 함께 표시됨
  - 마감 시각(22시)을 넘지 않도록 자동으로 잘림
- 방 선택 화면에 각 방의 현재 상태 표시 (비어 있음 / N명 이용 중 / 예약 중 / 휴관 중)
  및 지금 그 방에 있는 사람 목록(이름(학년) · 종료 시각)
- 예약과 겹칠 때
  - 그 시간에 이미 예약이 있으면 팝업으로 알리고, 예약 10분 전까지만 이용하도록 안내
  - 예약 시작 10분 전이 이미 지났으면 입장 불가
  - 남의 예약이 진행 중인 시간대에는 입장 불가 (본인 예약 시간이면 입장 가능)
- 휴관 중이거나 운영 시간(09~22시) 밖이면 입장 불가
- 입장 중에는 버튼이 "동방 이용 중 · 방 이름 · 종료 시각"으로 바뀌고, 시트에서 퇴실하거나
  이용 시간을 다시 선택해 변경 가능
- 한 사람은 한 방에만 입장 가능 (다른 방으로 입장하면 이전 기록은 자동 삭제)
- 이용 시간이 지난 기록은 화면에서 자동으로 걸러지고, 본인 기록은 앱 접속 시 정리됨

### 3-4. 예약하기

- 첫 화면: 월~일 요일을 세로 목록으로 표시, 그날 예약 내역을 사유별 색 칩으로 미리보기 (정기예약은 "(정기)" 표시 추가)
- 휴관 처리된 날은 "전체 휴관" / "일부 휴관" 뱃지 표시
- 방 선택: 관현악단 / 파르벤 2개 방
- 시간 슬롯: 09:00~22:00 1시간 단위
  - 상태: 예약가능 / 내예약 / 마감 / 오픈전 / 휴관 / 지난시간
  - 예약 시 사유를 라디오 버튼(단일 선택)으로 지정
    (악기 레슨 / 단체 스터디 / 동아리 회의·행사 준비 / 기타)
    사유별 색: 파랑 / 주황 / 보라 / 회색
  - "매 주 이 시간 예약하기" 체크박스로 반복 예약 가능
    - 체크 시 경고 확인창 후 이번 주 포함 4주치를 한 번에 예약
    - 일부 주차가 이미 찬 경우, 그게 본인 예약인지 타인 예약인지 구분해서 안내
- 예약 오픈 규칙: 기본은 매주 일요일 오전 11시에 다음 한 주(월~일) 오픈, 관리자 페이지에서 요일·시각을 직접 변경 가능
- 예약 취소 시 확인창을 거침. 정기예약을 취소하면 그 자리에서 바로 "정기예약 전체(4주)"가 함께 취소됨(개별 취소 아님)
- 관리자 계정은 오픈 전 기간에도 미리 예약 가능 (휴관 처리된 기간은 관리자도 예외 없이 막힘)
- 일반 회원은 약 5주 앞까지, 관리자는 약 6개월 앞까지 탐색 가능

### 3-5. 예약 확인 (내 예약)

- 내가 잡은 예약을 목록으로 확인, 하루 단위로 취소 가능 (정기예약이어도 여기서는 그 하루만 취소됨)
- 목록에 예약 사유가 색 칩으로 함께 표시됨
- "수정" 버튼으로 예약 수정 팝업을 열어 동아리방·시간·사유를 변경 가능
  - 같은 날짜 안에서만 옮길 수 있음 (날짜 변경은 취소 후 재예약으로 안내)
  - 이미 찬 시간, 휴관 중인 방, 지난 시간은 선택 불가로 표시됨
  - 정기예약은 아직 지나지 않은 날짜 전체에 한 번에 적용
  - 자리를 옮길 때 새 자리를 먼저 잡고 성공한 뒤에 원래 자리를 지우므로,
    도중에 실패해도 예약이 사라지지 않음
  - 이미 지난 예약에는 수정 버튼이 나오지 않음

### 3-6. 캘린더 보기

- 월간 캘린더에 행사(초록) / 시험(청록) / 예약(빨강)을 색으로 구분
  (예약 사유 색인 파랑·주황·보라·회색과 겹치지 않게 고름)
- 날짜 클릭 시 팝업으로 그날의 모든 일정 표시
- 팝업 내 "수정하기"로 행사/시험 추가·수정·삭제 가능 (예약은 캘린더에서 수정 불가, 예약 화면에서만 가능)
- 시험 등록 시 대상 학년을 드롭다운으로 선택

### 3-7. 알림 탭

- 오늘부터 예정된 내 예약을 시간순으로 표시 (오늘 항목은 강조)
- 앞으로 2주 안의 행사/시험을 함께 표시
- 항목을 누르면 팝업으로 세부 내용 확인 가능
- 알림 리마인더 수신이 꺼져있으면 안내 배너 노출 (※ 실제 푸시 발송은 미구현, 인앱 알림 피드만 제공)

### 3-8. 내 정보

- 프로필 수정: 이름은 고정(변경 불가), 아이디/학년/악기 변경 가능
  - 아이디 변경 시 현재 비밀번호 확인 필요, 성공 시 자동 로그아웃
- 비밀번호 변경: 별도 페이지에서 현재 비밀번호 확인 후 변경
- 계정 삭제: 별도 페이지에서 비밀번호 확인 + 최종 경고 후 완전 삭제
  - 본인이 직접 삭제하는 경우이므로 Firebase 로그인 계정 자체까지 완전히 삭제됨 (관리자 삭제와 달리 터미널 스크립트 불필요)
  - 삭제 시 본인 예약 내역도 함께 자동 삭제
- 알림 설정: 예약 리마인더 수신 여부 토글
- 로그아웃

### 3-9. 관리자 페이지 (관리자 계정에만 메뉴 노출)

**탭 1. 회원 명단**
- 학년순(오름/내림), 악기순 정렬
- 전체 진급: 체크박스로 대상 선택/해제 후 일괄 진급 (본과4학년이 진급 대상이면 자동으로 휴면 처리 = 졸업 처리)
- 악기 일괄 변경: 여러 명 선택 후 한 번에 악기 변경
- 회원 클릭 시 상세 팝업: 학년/악기 개별 수정 + 휴면 처리/해제 + 회원 삭제 (본인 삭제 시 자동 로그아웃)
- 회원 삭제 또는 휴면 처리 시 그 회원의 예약 내역이 전부 자동 삭제됨 (캘린더 행사·시험은 그대로 유지)
- 휴면 회원은 명단 최하단에 회색으로 표시, 학년 비공개

**탭 2. 예약 관리**
- 날짜별로 모든 방의 예약을 조회, "오늘로 이동" 버튼으로 빠른 복귀
- 예약 항목 클릭 시 팝업으로 예약자 실명/아이디/학년/악기/사유/예약시각 확인
- 관리자 권한으로 아무 예약이나 취소 가능
- 정기예약이면 "이 날짜만 취소" 또는 "정기예약 전체 취소(4주)" 중 선택 가능

**탭 3. 관리자**
- 현재 관리자 목록 확인, 회원 중에서 선택해 관리자 추가
- 관리자 해제 (단, 최소 1명은 유지되도록 막음)

**탭 4. 재설정**
- 비밀번호 재설정 요청 목록 확인, 처리 완료 표시

**탭 5. 휴관 관리**
- 전체 방 또는 특정 방을 기간 지정해 예약 차단, 사유 입력
- 등록된 휴관 목록 확인 및 해제(삭제)

**탭 6. 예약 설정**
- 예약이 열리는 요일·시각을 직접 지정(기본: 매주 일요일 11시)
- 저장 즉시 모든 회원 화면에 실시간 반영

**탭 7. 이용 통계**
- 총 예약 건수, 이용 회원 수, 정기 예약 건수 요약
- 방별/요일별/시간대별 이용 현황 막대그래프
- 예약 사유 비율, 회원별 이용 랭킹 상위 10명

## 4. 데이터 모델 (Firebase Realtime Database)

```text
clubRoomScheduler/
  reservations/{roomId}/{dateKey}/{slotId}
      = { owner, ownerUid, ownerName?, ownerGrade?, avatar, reason,
          createdAt, recurring?, seriesId? }
      ※ ownerName/ownerGrade는 다른 회원 화면에 "이름(예2)" 형태로
        보여주기 위한 비정규화 필드 (일반 회원은 남의 프로필 조회 불가)
      ※ reason 값: lesson | study | event | etc
        (옛 값 practice→lesson, exam→study, meeting→event 는
         코드에서 자동 변환해 표시)
  calendarEvents/{id}
      = { title, type(event|exam), grade?, date, createdBy, createdAt }
  users/{uid}
      = { username, name, grade, instrument, dormant?,
          notifyReservation?, createdAt }
  admins/{uid} = true
  usernameIndex/{username} = 실제 로그인용 이메일 문자열
  resetVerify/{username} = { uid, nameHash, grade, instrument }
  passwordResetRequests/{username} = { uid, requestedAt }
  roomClosures/{closureId}
      = { roomId(all|roomId), startDate, endDate, reason,
          createdBy, createdAt }
  roomPresence/{roomId}/{uid}
      = { owner, name, grade, startAt, endAt }
      ※ 동방 입장(현장 이용) 기록. 예약과 별개이며 endAt이 지나면
        화면에서 걸러지고 본인 접속 시 자동 삭제됨
  settings/bookingOpen = { weekday(0~6, 0=일), hour(0~23) }
```

## 5. 보안 규칙 요약

- `reservations`: 로그인한 사람 누구나 읽기, 쓰기는 본인 예약이거나 관리자만 가능
- `calendarEvents`: 로그인한 사람 누구나 읽기/쓰기
- `users`: 본인 프로필은 본인만, 전체 조회는 관리자만
- `admins`: 본인이 관리자인지는 누구나 확인 가능, 전체 목록/수정은 관리자만
- `usernameIndex`: 누구나 읽기 가능, 쓰기는 본인 이메일로만 가능하도록 제한(아이디 탈취 방지), 삭제는 본인 또는 관리자
- `resetVerify`: 누구나 읽기 가능, 쓰기·삭제는 본인 또는 관리자만
- `passwordResetRequests`: 쓰기는 누구나 가능(로그인 전 상태에서도 요청 남겨야 하므로), 읽기는 관리자만
- `roomClosures`: 로그인한 사람 누구나 읽기, 쓰기는 관리자만
- `settings/bookingOpen`: 로그인한 사람 누구나 읽기, 쓰기는 관리자만
- `roomPresence`: 로그인한 사람 누구나 읽기, 쓰기는 본인 uid 노드이거나 관리자만

  ※ **동방 입장하기 기능을 쓰려면 Firebase 콘솔의 규칙에 아래를 추가해야 함**
  (규칙이 없으면 입장 기록 저장이 거부됨)

  ```json
  "roomPresence": {
    ".read": "auth != null",
    "$roomId": {
      "$uid": {
        ".write": "auth != null && (auth.uid === $uid || root.child('clubRoomScheduler/admins').child(auth.uid).exists())"
      }
    }
  }
  ```

## 6. PWA (홈 화면 설치)

- vite-plugin-pwa로 manifest.webmanifest·서비스워커 자동 생성
- 아이콘: 동아리 자체 로고(J자 형태 + 바이올린 f홀 + 관악기 + 뱀 모티프) 기반, 192/512/마스커블/애플터치/파비콘 전 사이즈 대응
- registerType: autoUpdate — 새 배포 감지 시 자동 새로고침으로 갱신
- 모바일 실제 화면에서는 전체화면으로, 데스크톱 넓은 화면에서는 휴대폰 목업 카드 형태로 반응형 표시
- iOS 노치·하단 인디케이터 대응(viewport-fit=cover, 안전영역 패딩)
- iOS PWA 러버밴드 바운스 방지(overscroll-behavior 처리)

## 7. 로컬 관리 스크립트 (scripts 폴더, 관리자 PC에서 실행)

- `reset-password.cjs`: 비밀번호 재설정 요청이 온 계정의 실제 비밀번호를 Admin SDK로 강제 변경
- `delete-account.cjs`: 관리자가 앱에서 삭제한 회원의 Firebase Authentication 계정 자체를 완전 삭제(아이디 재사용 가능하게 함)
- 둘 다 firebase-admin 필요, `serviceAccountKey.json`(서비스 계정 키) 필요, `.cjs` 확장자 사용(프로젝트 package.json이 `"type": "module"`이라 `.js`로는 require 문법이 동작하지 않음)
- 본인이 스스로 "계정 삭제"를 하는 경우는 클라이언트에서 바로 완전 삭제되므로 스크립트가 필요 없음(관리자가 대신 지우는 경우에만 스크립트로 마무리)

## 8. 알려진 제약사항

- 아이디는 로그인용 이메일과 분리되어 있음(usernameIndex로 매핑). 아이디를 바꿔도 내부 이메일 자체는 바뀌지 않음
- 비밀번호 재설정은 본인확인까지만 자동, 실제 비밀번호 교체는 관리자가 로컬 스크립트를 실행해야 완료됨
- 관리자가 회원을 삭제해도 Firebase Authentication 계정 자체는 남아있어(클라이언트 권한 제약), 완전 재사용하려면 관리자가 `delete-account.cjs`를 한 번 더 실행해야 함
- 실제 푸시 알림 발송 기능 없음 (알림 탭은 인앱 피드만 제공)
- 회원가입 후 승인 절차 없이 바로 예약 가능 (가입 승인제 미구현)

## 9. 다음 구현 후보 (우선순위 순)

1. 가입 승인제 (관리자 승인 전까지 예약 차단)
2. 관리자 활동 로그 (누가 언제 무엇을 삭제/수정했는지 기록)
3. 1인당 주간 예약 한도 설정
4. 실제 푸시 알림 발송 (FCM + Cloud Functions)
5. 비밀번호 재설정 완전 자동화 (Cloud Functions)
6. CI/CD 자동 배포 (GitHub Actions)

---

## 부록: 개발 템플릿 정보 (React + Vite)

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

### React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

### Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.

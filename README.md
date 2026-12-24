# AI 비서실 대시보드

대표님 + 뮤즈 · 피클 · 록비서가 모이는 웹 채팅방 (정적 HTML/JS, GitHub Pages).

- Google 로그인 게이트 — 세션 토큰은 `sessionStorage`에만 저장, 401이면 로그인 화면으로.
- 참가자 토글(포함/제외), 1:1 버튼, 전체 회의 버튼.
- 회의 턴 4/6/8/12/20/30 선택(기본 8), 회의 중 +4턴 연장 버튼.
- 피드 5초 폴링(탭이 안 보이면 멈추고, 연결이 실패하면 최대 30초 간격으로 다시 시도). 바뀐 말풍선만 새로 그림.
- 회의 n/N 배지, 390px 모바일 대응.
- 🗂️ 세션 관리(오른쪽 탭): 지금 대화를 주제별 세션으로 저장(이 브라우저 localStorage, 로그인 이메일별)하고 대화창을 새로 시작. 저장한 세션은 다시 보기·파일 저장·삭제 가능. 빈 대화창엔 "어떤 생각을 하고 계신가요?".
- 말풍선: 대표님 오른쪽 노랑(#FEE500), 뮤즈 연보라, 피클 민트, 록비서 하늘색.

## 배포 전 설정

`config.js`의 두 값을 교체하세요. 비밀값은 절대 넣지 않습니다.

- `RELAY_URL` — Render 릴레이 주소
- `GOOGLE_CLIENT_ID` — Google OAuth 클라이언트 ID (공개 값)

GitHub Pages: 저장소 Settings → Pages → Branch `main` / root.
대시보드 주소(`https://nabdeuk-ai.github.io/ai-office-web`)를
Google OAuth 승인된 JavaScript 원본과 릴레이 `ALLOWED_ORIGINS`에 등록해야 합니다.

# 메모

웹에서 남긴 메모·사진·파일을 로그인한 모든 기기에서 바로 보는 개인용 웹앱입니다.

- 앱 주소: https://skullmk2.github.io/memo/
- 뒷단은 할일 앱(https://github.com/skullmk2/todo)과 같이 씀: Firebase 프로젝트 `todo-6caa4`, Apps Script `apps-script/Code.gs` 맨 아래 '메모 앱' 부분

## 파일
| 경로 | 내용 |
|---|---|
| `index.html`, `app.js` | 앱 화면 |
| `fb.bundle.js` | Firebase 연결 (`source/src/fb.js` 빌드 결과물) |
| `sw.js` | 푸시 받기 + 오프라인 열기 |
| `source/` | 빌드용 원본 (`npm i && npm run build`) |

## 구조
- 메모 `users/{uid}/memos/{id}`: `text, created, by, dev, push, files[], todo, deletedAt`
- 모양: 붙임쪽지·말풍선·줄노트. `index.html` 의 `[data-look=...]` 스타일, 고른 값은 기기마다 localStorage `memo_look`
- 설정 `meta/memoState`, 푸시 기기 `meta/memoPush` (할일 푸시와 별개)
- 파일: 조각으로 `uploads/` 에 올림 → Apps Script 가 드라이브 '메모 파일' 폴더로 옮기고 조각은 지움. 열 때도 Apps Script 가 꺼내줌
- 삭제: `deletedAt` 표시 → 30일 뒤 Apps Script 가 메모와 파일을 정리
- 할일로 보내기: 할일 앱 항목(`items`)을 하나 만듦
- 할일 앱과 같은 사이트라 Firebase 앱 이름(`memo`)과 푸시 토큰 저장소 이름을 따로 둠 (`source/build.mjs`)

# JS-Deck 아키텍처

폰을 PC용 프로그래머블 버튼 패드로 쓰는 앱입니다. 단축키, 앱 실행, 미디어 제어 같은 PC 작업을 폰 화면의 버튼 하나로 실행합니다.

## 구성

```
┌──────────────── Phone (Flutter: iOS / Android) ────────────────┐
│ HomeScreen   저장된 PC / mDNS로 찾은 PC / QR 스캔 / IP 입력      │
│ DeckScreen   rows×cols 버튼 그리드, 터치하는 순간 press 전송      │
│ DeckConnection  WebSocket, 페어링, 자동 재연결, 레이아웃 상태      │
└──────────────────────────────┬──────────────────────────────────┘
                               │ Wi-Fi (같은 LAN)
                               │ mDNS _jsdeck._tcp  +  ws://ip:47800
┌──────────────────────────────▼──── PC (Electron: Windows)──────┐
│ DeckServer     WebSocket 서버, 세션별 페이지 스택, 인증           │
│ PairingManager 6자리 코드(5분), 토큰 발급(sha256만 저장)          │
│ ActionRunner   hotkey / text / open / media / page / back / multi │
│ InputDriver    SendInput(koffi)로 단축키, nut-js로 입력·클립보드   │
│ LiveManager    시계·타이머·스톱워치·사용량·스피커/마이크 (1초 갱신)│
│ ConfigStore    userData/config.json (프로필, 기기 목록)           │
│ Discovery      bonjour-service로 mDNS 광고                         │
│ Renderer UI    버튼 편집기(드래그, 녹화, 이미지), QR/코드, 기기 관리│
└──────────────────────────────────────────────────────────────────┘
```

### 핵심 설계 결정

1. **설정의 원본은 PC.** 프로필·버튼 편집은 PC 앱에서 하고, 폰은 화면에 표시만 합니다. 여러 폰을 연결해도 설정이 같고, 액션 정의(경로, 단축키)가 폰으로 넘어가지 않습니다. 편집하면 연결된 폰에 즉시 반영됩니다.
2. **세션마다 페이지 상태를 따로 둡니다.** 폴더 이동은 서버가 처리하므로, 폰 두 대가 각자 다른 페이지를 보고 있을 수 있습니다.
3. **press는 touch-down 시점에 보냅니다.** 체감 지연을 줄이려고 손가락을 떼기 전에 실행합니다. 서버는 기기별 큐로 순서를 보장합니다.
4. **연결 수단은 세 가지입니다.** mDNS 자동 탐색(편함), QR(주소와 코드를 한 번에), IP 직접 입력(mDNS가 막힌 공유기·사내망용).
5. **USB는 범위 밖입니다(추후).** 전송 계층이 WebSocket 하나라서, 나중에 Android는 `adb reverse tcp:47800 tcp:47800`, iOS는 usbmuxd 터널로 `ws://127.0.0.1`을 붙이면 프로토콜을 바꾸지 않고 확장할 수 있습니다.

## 디렉터리

```
desktop/                 PC 컴패니언 (Electron + TypeScript)
  src/core/protocol.ts   공용 타입 = 프로토콜 정의
  src/core/server.ts     DeckServer (세션, 그림 캐시, 토글 상태, 실시간 키 전송)
  src/core/actions.ts    ActionRunner
  src/core/input.ts      nut-js 키 매핑 (mod = Cmd/Ctrl)
  src/core/win-sendinput.ts  Windows SendInput (단축키를 한 번에 보내 UIPI 문제 회피)
  src/core/win-windows.ts    이미 열린 창 찾기 / 앞으로 가져오기
  src/core/command.ts    "경로 + 옵션" 실행
  src/core/live.ts       실시간 키 (시계, 타이머, 스톱워치, CPU·메모리·GPU)
  src/core/win-pdh.ts    Windows 성능 카운터(PDH)를 앱 안에서 직접 읽기 (GPU 사용량, 별도 프로세스 없음)
  src/core/audio.ts      스피커·마이크 상태 (상주 PowerShell 보조 프로세스, 앱과 함께 종료, 계속 죽으면 재시작 간격을 늘림)
  src/core/config.ts     ConfigStore, 기본 프로필, 프로필 검사
  src/core/pairing.ts    페어링 코드 / 토큰
  src/core/discovery.ts  mDNS
  src/fileinfo.ts        파일·바로가기 아이콘 추출 (256px)
  src/main.ts            Electron 메인(트레이, IPC)
  src/autostart.ts       로그인 시 자동 실행 (작업 스케줄러 로그온 작업, 실패하면 Run 레지스트리)
  build/installer.nsh    제거할 때 자동 실행 작업도 삭제
  src/headless.ts        UI 없이 서버만 실행 (개발/테스트)
  renderer/app.js        편집기 UI (순수 HTML/JS): 드래그 교체, 다중 선택, 복사·붙여넣기, 되돌리기, 기본 아이콘
  renderer/colorpicker.js  불투명도 있는 색 선택 창
  scripts/test-client.mjs  프로토콜 E2E 테스트
  scripts/test-images.mjs  그림 캐시 테스트
  scripts/editor-test/   편집기 UI 테스트 (실제 Electron, 실제 마우스·키 입력)
  scripts/soak.mjs       장시간 부하·재연결 테스트 (연결이 남거나 메모리가 늘면 실패)
  scripts/test-config.mjs  설정 파일 손상·쓰기 실패 대비 테스트
mobile/                  Flutter 앱
  lib/protocol/          메시지 모델
  lib/services/          DeckConnection, DiscoveryService, Storage, ImageStore, Haptics
  lib/screens/           Home / Deck / Scan
  lib/widgets/deck_key.dart
  test/                  프로토콜, 색 파싱, 화면 크기 12종 × 격자 5종 × 글자 크기 2종 레이아웃 테스트
  tool/patch_platforms.mjs  권한(Info.plist / AndroidManifest) 자동 추가
docs/
```

## 보안

| 항목 | 내용 |
|---|---|
| 동작 정의는 PC에만 | 폰은 "몇 번 키를 눌렀다"만 보냅니다. 실행할 명령·경로·단축키는 PC 설정에만 있으므로, 연결된 기기라도 PC에 정해 두지 않은 동작은 실행할 수 없습니다. |
| 페어링 | 6자리 코드(5분마다 바뀜). **PC에서 JS-Deck 창이 화면에 떠 있을 때만** 페어링할 수 있습니다(트레이에 있을 때는 불가). 연결 하나당 5번, 전체 합쳐 잘못된 코드 10번이면 페어링을 1분 막고 코드를 바꿉니다(반복되면 최대 30분). |
| 인증 토큰 | 페어링하면 32바이트 무작위 토큰을 받고, PC에는 해시(SHA-256)만 저장합니다. 비교는 시간 일정 비교. PC 앱의 "등록된 기기"에서 제거하면 바로 끊깁니다. |
| 웹 페이지 차단 | 브라우저는 항상 Origin 헤더를 보내므로, Origin이 있는 연결은 거부합니다(폰 앱은 보내지 않음). 다른 기기에서 연 웹 페이지가 덱에 접속할 수 없습니다. |
| 편집기 창 | contextIsolation·sandbox 켬, nodeIntegration 끔, CSP, 새 창·페이지 이동 차단. |
| 알려진 한계 | 같은 LAN 안의 통신은 암호화하지 않습니다(`ws://`). 같은 Wi-Fi에서 패킷을 엿볼 수 있는 사람은 키 이름과 토큰을 볼 수 있습니다. 공용 Wi-Fi에서는 쓰지 말고, 필요해지면 `wss://`+인증서 고정으로 확장합니다. 폰의 토큰은 앱 저장소(SharedPreferences)에 들어 있습니다. |
| 비밀값 관리 | Android 서명 키와 비밀번호는 저장소에 없고 GitHub Secrets와 저장소 밖 폴더(비공개 백업 저장소)에만 있습니다. 커밋 작성자 이메일은 GitHub noreply 주소입니다. |

## 플랫폼별 주의점

| 플랫폼 | 내용 |
|---|---|
| macOS (PC) | **지원 범위에서 제외.** 코드에는 macOS 대응(손쉬운 사용 권한 요청 등)이 남아 있지만 빌드·테스트하지 않습니다. |
| Windows (PC) | 처음 실행할 때 방화벽 허용 창이 뜨면 **개인 네트워크**를 허용해야 합니다. 관리자 권한으로 실행 중인 창에는 키 입력이 전달되지 않습니다(UIPI). |
| iOS | `NSLocalNetworkUsageDescription`, `NSBonjourServices(_jsdeck._tcp)`가 없으면 탐색과 연결이 조용히 실패합니다. 백그라운드로 가면 소켓이 끊기므로, 앱이 다시 활성화될 때 재연결합니다. |
| Android | mDNS에 `CHANGE_WIFI_MULTICAST_STATE`가 필요합니다. `dart:io` 소켓은 cleartext 정책의 영향을 받지 않으므로 `ws://`를 그대로 쓸 수 있습니다. |
| 공유기 | AP isolation(게스트 Wi-Fi)이 켜져 있으면 폰에서 PC로 연결할 수 없습니다. 이 경우 일반 네트워크를 쓰도록 안내합니다. |
| 회사망 (실측) | PC는 유선, 폰은 Wi-Fi로 **대역이 달라서 mDNS 자동 탐색은 안 됩니다**. IP 직접 입력이나 QR로는 연결됩니다. Wi-Fi 로그인(캡티브 포털)을 마치지 않으면 PC로 가는 접속이 막힙니다. 확인 방법: 폰 브라우저에서 `http://<PC IP>:47800/info`가 열리는지 봅니다. |
| USB 우회 (개발용) | `adb reverse tcp:47800 tcp:47800`을 실행하고 앱에서 IP를 `127.0.0.1`로 입력하면 네트워크와 관계없이 연결됩니다. 향후 USB 모드의 기반입니다. |

## 로드맵

| 단계 | 내용 |
|---|---|
| **MVP (완료)** | Wi-Fi 연결(mDNS/QR/IP), 페어링, 그리드 편집기, 단축키·텍스트·열기·미디어·폴더·뒤로·멀티 액션, 자동 재연결 |
| **1.5 (완료)** | 시작 시 자동 실행(트레이로 조용히 시작), 멀티 액션 단계 편집기 + 대기 단계, 파일·바로가기·URL 끌어다 놓기로 키 등록(아이콘·이름 자동 추출), 릴리스 자동화 |
| **2 (완료)** | 토글 키(상태는 서버가 공유), 실행 성공 표시, 페이지 넘기기(페이지/폴더 구분), 프로필 가져오기/내보내기, 길게 누르기, 제목 위치·크기, 기본 아이콘 모음 |
| **2.5 (완료)** | 실시간 키: 시계, 타이머, 스톱워치(1/100초), 시스템 사용량(CPU·메모리·GPU), 실제 상태를 보여주는 스피커·마이크 음소거 키. 이미 열린 앱은 창을 앞으로, 폰 배경 이미지, 누르고 있는 동안 반복, 가로 전용 화면, 그림 캐시로 페이지 전환 가속 |
| **2.6 (완료)** | 편집기: 불투명도 있는 색 선택 창(스포이트, 색 값 복사·붙여넣기), Shift 다중 선택으로 모양 일괄 수정, 키 복사·붙여넣기, 되돌리기·다시 실행, 동작에 맞는 기본 아이콘, 드래그 교체 안정화. 폰: 화면 크기 대응(폰·태블릿·폴더블), 배경이 안전 영역 밖까지 채움 |
| **2.7 (완료)** | 안정성: GPU 사용량을 PDH로 직접 읽기(PowerShell 보조 프로세스 제거, CPU 약 10% → 0.2%), 보조 프로세스 재시작 폭주 방지, mDNS·라이브러리 오류로 앱이 죽지 않게, 설정 쓰기 실패 시 아무것도 바뀌지 않게, 잘못된 키 하나가 설정 전체를 지우지 않게, 재연결마다 설정 파일을 다시 쓰지 않게, 네트워크가 바뀌면 mDNS 다시 광고. 폰: 백그라운드·화면 꺼짐이면 연결을 끊고 돌아오면 다시 연결, 연결 중에는 mDNS 검색 중지, PC가 바뀌면 그림 캐시 비움 |
| 보류 | 여러 프로필과 활성 앱에 따른 자동 전환, 웹(PWA) 버전 |
| 취소 | PC·폰 화면 동기화(편집 중 페이지가 바뀌는 문제, 2026-12-11 결정) |
| 제외 | macOS PC 앱, OBS·Discord 등 외부 프로그램 연동, USB 연결 모드 (2026-12-10 결정) |
| 배포 | 개인·동료 공유용(스토어 출시 없음). Windows 설치 파일(서명 없음), 서명된 Android APK, 서명 없는 iOS IPA(Sideloadly, 7일마다 재설치). `v*` 태그를 푸시하면 Release 생성 |

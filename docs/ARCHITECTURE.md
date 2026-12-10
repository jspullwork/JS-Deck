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
│ InputDriver    nut-js(libnut)로 OS 키 입력·클립보드               │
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
  src/core/server.ts     DeckServer
  src/core/actions.ts    ActionRunner
  src/core/input.ts      nut-js 키 매핑 (mod = Cmd/Ctrl)
  src/core/config.ts     ConfigStore, 기본 프로필
  src/core/pairing.ts    페어링 코드 / 토큰
  src/core/discovery.ts  mDNS
  src/main.ts            Electron 메인(트레이, IPC)
  src/headless.ts        UI 없이 서버만 실행 (개발/테스트)
  renderer/              편집기 UI (순수 HTML/JS)
  scripts/test-client.mjs  프로토콜 E2E 테스트
mobile/                  Flutter 앱
  lib/protocol/          메시지 모델
  lib/services/          DeckConnection, DiscoveryService, Storage
  lib/screens/           Home / Deck / Scan
  lib/widgets/deck_key.dart
  tool/patch_platforms.mjs  권한(Info.plist / AndroidManifest) 자동 추가
docs/
```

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
| **2.5 (완료)** | 실시간 키: 시계, 타이머, 스톱워치, 시스템 사용량(CPU·메모리·GPU를 한 키에 세 줄로, GPU는 Windows 성능 카운터). 가로 화면 페이지 막대를 오른쪽에 두고 좌우 여백을 고정 |
| 보류 | 여러 프로필과 활성 앱에 따른 자동 전환 (필요성 낮음으로 판단) |
| 제외 | macOS PC 앱, OBS·Discord 등 외부 프로그램 연동, USB 연결 모드 (2026-12-10 결정) |
| 3 | 동적 키(시계, CPU, 마이크 음소거 상태 등 PC에서 키 이미지를 갱신), OBS·Discord·Spotify 연동, 길게 누르기 액션 |
| 4 | 플러그인 SDK(외부 프로세스가 WebSocket으로 액션 등록), `wss://` + 인증서 핀닝, 인앱 결제/구독 |
| 5 | USB 연결(adb reverse / usbmuxd), 태블릿 대형 그리드, 백업/동기화 |
| 배포 | Electron: electron-builder로 Windows 설치 파일(현재 서명 없음). 모바일: 스토어 심사(로컬 네트워크·카메라 권한 사용 목적 명시) |

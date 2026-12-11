# JS-Deck 통신 프로토콜 (v1)

모바일 앱과 PC 컴패니언은 **같은 LAN 안에서 WebSocket(JSON 텍스트 프레임)** 으로 통신합니다.

| 항목 | 값 |
|---|---|
| 전송 | `ws://<PC IP>:<port>/` (기본 포트 47800, 사용 중이면 47801~47809) |
| 탐색 | mDNS / Bonjour 서비스 타입 `_jsdeck._tcp`, TXT `id=<serverId>`, `v=1` |
| 상태 확인 | `GET http://<PC IP>:<port>/info` → `{"app":"jsdeck","v":1,"serverId":"…","serverName":"…"}` |
| 메시지 최대 크기 | 64KB (클라이언트 → 서버) |
| 연결 유지 | 서버가 15초마다 WS ping을 보내고, 응답이 없으면 연결을 끊음. 클라이언트도 10초마다 ping |

타입 정의의 원본은 `desktop/src/core/protocol.ts`이고, 모바일 쪽은 `mobile/lib/protocol/messages.dart`에 같은 내용이 있습니다.

## 연결 순서

```
Phone                                   PC
  │  ── hello {v, deviceId, token?} ──▶  │
  │  ◀── welcome {serverId, authed} ───  │
  │                                       │
  │  (authed=false 일 때)                 │
  │  ── pair {code:"123456"} ─────────▶  │   PC 화면/QR에 표시된 6자리 코드
  │  ◀── paired {token} ───────────────  │   폰은 token 저장, PC는 sha256(token)만 저장
  │                                       │
  │  ◀── layout {pageId, rows, cols, keys[]}
  │  ── press {pageId, index} ────────▶  │   PC에서 액션 실행
  │  ◀── keyResult {index, ok, error?} ─  │
  │  ◀── layout (폴더 이동·설정 변경 시) │
```

- `hello` 후 5초 안에 다른 메시지가 없으면 서버가 연결을 끊습니다.
- 페어링 코드는 5분마다, 그리고 페어링에 성공할 때마다 새로 바뀝니다. 연결 한 번에 최대 5회까지 시도할 수 있습니다.
- 같은 `deviceId`로 새 연결이 인증되면 기존 연결은 close code `4005`로 종료됩니다.
- 버튼 레이아웃과 액션은 **PC가 원본**입니다. 폰은 표시만 하고, 키를 누르면 인덱스만 보냅니다.
- `press`의 `pageId`가 서버가 알고 있는 현재 페이지와 다르면(누르는 동안 페이지가 바뀐 경우) 액션을 실행하지 않고 현재 `layout`만 다시 보냅니다.

## 메시지

### Client → Server

| type | 필드 | 설명 |
|---|---|---|
| `hello` | `v`, `deviceId`, `deviceName`, `platform`, `token?`, `caps?`, `have?` | 첫 메시지. `caps: ['images']`면 그림을 id로 받습니다. `have`는 폰이 이전 연결에서 받아 둔 그림 id 목록으로, PC는 이 그림들을 다시 보내지 않습니다(id는 그림 내용의 해시라 그림이 바뀌면 id도 바뀝니다). |
| `pair` | `code` | 6자리 숫자 |
| `press` | `pageId`, `index`, `long?` | index는 행 우선(row-major) 0부터. `long: true`면 길게 누르기 동작 실행 |
| `navigate` | `dir`: `next` \| `prev` | 최상위 페이지 넘기기 (폰의 ‹ › 막대) |
| `ping` | `t?` | `pong`으로 같은 `t`를 돌려줌 |

### Server → Client

| type | 필드 |
|---|---|
| `welcome` | `v`, `serverId`, `serverName`, `authed` |
| `paired` | `token` |
| `pairFailed` | `reason`: `badCode` \| `expired` \| `tooManyAttempts` \| `locked`(잘못된 코드가 여러 번 들어와 잠시 막힘) \| `closed`(PC에서 JS-Deck 창이 열려 있지 않음) |
| `layout` | `pageId`, `pageName`, `rows`, `cols`, `canGoBack`, `pageIndex?`, `pageCount?`, `keys: WireKey[]` (폴더 안에서는 `pageIndex` 없음) |
| `keyResult` | `pageId`, `index`, `ok`, `error?` |
| `keys` | `pageId`, `keys: WireKey[]` — 현재 페이지의 일부 키만 교체 (실시간 키, 바뀐 것만 약 1초마다) |
| `settings` | `screenTimeoutMinutes` — PC에서 정한 폰 화면 자동 꺼짐(-1 항상 켜짐, 0 폰 설정, N분). 인증 직후와 값이 바뀔 때 전송 |
| `revoked` | — (폰은 저장된 토큰을 삭제) |
| `error` | `code`, `message` (`version`, `unauthorized`, `badJson`, …) |
| `pong` | `t?` |

`WireKey` = `{ index, title?, icon?, image?(data URL), color?, textColor?, kind, titlePosition?, titleSize?, hasLong?, toggled? }`
- `color`, `textColor`: `#RRGGBB` 또는 불투명도를 붙인 `#RRGGBBAA`. 예전 값 `transparent`는 불투명도 0으로 읽습니다. 글자색은 제목뿐 아니라 시계·타이머 숫자, 사용량 막대, 표시 기호에도 씁니다.
- `kind`: 현재 상태의 액션 종류(`hotkey`, `page` 등). 폴더 표시 같은 UI 힌트로만 씁니다.
- `hasLong`: 길게 누르기 동작이 있는 키. 폰은 이 키에 한해 0.5초를 기다려 짧게/길게를 구분합니다. 나머지 키는 손가락이 닿는 순간 바로 `press`를 보냅니다.
- `progress`: 실시간 키의 0~1 막대(사용량, 타이머 남은 시간).
- `toggled`: 토글 키의 현재 상태. 토글 상태는 서버가 들고 있고, 모든 폰이 공유합니다. 액션이 성공했을 때만 상태가 바뀌고, 해당 페이지를 보고 있는 모든 폰에 `layout`을 다시 보냅니다.
- `keyResult`는 성공·실패 모두 옵니다. 폰은 성공 시 ✓, 실패 시 빨간 테두리를 잠깐 표시합니다. `pageId`가 현재 화면과 다르면(페이지를 이동시킨 키) 무시합니다.

## 페이지와 폴더
- **페이지**: `Profile.pageOrder`에 있는 최상위 화면. 폰 아래쪽 ‹ ● ○ › 막대나 `pageNext`/`pagePrev` 키로 넘깁니다.
- **폴더**: `pageOrder`에 없는 화면. `page` 키로 들어가고 `back` 키로 나옵니다.
- 화면을 밀어서(스와이프) 넘기는 방식은 지원하지 않습니다. 키가 손가락이 닿는 순간 실행되는 구조라, 밀다가 키가 눌리는 사고가 나기 때문입니다.

## Close codes

| code | 의미 |
|---|---|
| 4000 | hello timeout |
| 4001 | 기기 등록 해제됨(revoked) |
| 4002 | 프로토콜 버전 불일치 |
| 4003 | 잘못된 deviceId |
| 4004 | 페어링 시도 초과 |
| 4005 | 같은 기기의 새 연결로 대체됨 |

## QR 코드 형식

```
jsdeck://pair?h=192.168.0.5,10.0.0.2&p=47800&id=<serverId>&n=<PC 이름>&c=<6자리 코드>
```

폰은 `h`의 주소를 순서대로 시도하고, 연결되면 `c`로 바로 페어링합니다.

## 보안 메모 (MVP 한계)

- 같은 LAN을 신뢰한다는 전제입니다. 전송은 평문 `ws://`이므로 같은 네트워크에서 패킷을 볼 수 있으면 토큰을 탈취할 수 있습니다.
- 다음 단계: 자체 서명 인증서 기반 `wss://`와 QR에 인증서 지문을 포함하는 핀닝(certificate pinning), 폰 쪽 토큰을 Keychain/Keystore로 이전.

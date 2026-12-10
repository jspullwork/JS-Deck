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
| `hello` | `v`, `deviceId`, `deviceName`, `platform`, `token?` | 첫 메시지 |
| `pair` | `code` | 6자리 숫자 |
| `press` | `pageId`, `index` | index는 행 우선(row-major) 0부터 |
| `ping` | `t?` | `pong`으로 같은 `t`를 돌려줌 |

### Server → Client

| type | 필드 |
|---|---|
| `welcome` | `v`, `serverId`, `serverName`, `authed` |
| `paired` | `token` |
| `pairFailed` | `reason`: `badCode` \| `expired` \| `tooManyAttempts` |
| `layout` | `pageId`, `pageName`, `rows`, `cols`, `canGoBack`, `keys: WireKey[]` |
| `keyResult` | `pageId`, `index`, `ok`, `error?` |
| `revoked` | — (폰은 저장된 토큰을 삭제) |
| `error` | `code`, `message` (`version`, `unauthorized`, `badJson`, …) |
| `pong` | `t?` |

`WireKey` = `{ index, title?, icon?, image?(data URL), color?, textColor?, kind }`
`kind`는 액션 종류(`hotkey`, `page` 등)이며, 폴더 표시 같은 UI 힌트로만 씁니다.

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

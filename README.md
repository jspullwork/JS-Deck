# JS-Deck

폰(iOS/Android)을 PC(Windows/macOS)용 버튼 패드로 쓰는 앱입니다. 폰과 PC가 같은 Wi-Fi에 있으면 PC를 자동으로 찾아 연결하고, 버튼을 누르면 PC에서 단축키 입력, 앱/URL 열기, 텍스트 입력, 미디어 제어 같은 동작을 실행합니다.

- `desktop/`: PC 컴패니언 (Electron + TypeScript). 서버 역할과 버튼 편집기를 함께 담당합니다.
- `mobile/`: 모바일 앱 (Flutter)
- `docs/ARCHITECTURE.md`: 구조, 설계 결정, 로드맵
- `docs/PROTOCOL.md`: 통신 프로토콜
- `docs/INSTALL.md`: **사용자용 설치 안내** (릴리스 페이지 본문으로도 사용)

## 설치 파일 받기
[Releases](https://github.com/jspullwork/JS-Deck/releases)에서 Windows(.exe), Mac(.dmg), Android(.apk), iPhone(.ipa) 파일을 받을 수 있습니다. 설치 방법은 [docs/INSTALL.md](docs/INSTALL.md)를 참고하세요.

## 새 버전 배포
```bash
git tag v0.2.0 && git push origin v0.2.0
```
태그를 푸시하면 GitHub Actions(`.github/workflows/release.yml`)가 모든 플랫폼을 빌드해서 Release를 만듭니다.
- Android APK는 GitHub Secrets의 `ANDROID_KEYSTORE_*` 키로 서명됩니다. 원본 키는 저장소 밖에 보관합니다. **키를 잃어버리면 기존 설치본 위에 업데이트할 수 없으니 반드시 백업하세요.**
- iOS는 서명하지 않은 `.ipa`를 만듭니다(Sideloadly로 설치).
- `.github/workflows/ios.yml`은 master에 푸시할 때마다 iOS 시뮬레이터에서 PC 서버와 연결하는 E2E 테스트를 돌리고, 스크린샷을 artifact로 남깁니다.

## PC 앱 실행

```bash
cd desktop
npm install
npm start            # 빌드 후 Electron 실행 (트레이에 상주)
```

- 창에 표시되는 **QR 코드 / 6자리 코드**로 폰을 페어링합니다.
- 키를 클릭해 편집하고, 드래그해서 위치를 바꿉니다. 변경 사항은 자동 저장되고 폰에 바로 반영됩니다.
- 창을 닫아도 트레이에서 계속 실행됩니다. 종료하려면 트레이 메뉴에서 Quit을 누르세요.

개발·테스트용:

```bash
JSDECK_DRY_RUN=1 npm start         # 실제 키 입력 대신 로그만 출력
JSDECK_DRY_RUN=1 JSDECK_DATA_DIR=.jsdeck-test npm run headless   # UI 없이 서버만
node scripts/test-client.mjs <페어링코드> [port]                  # 프로토콜 E2E 테스트
```

## 모바일 앱 실행

Flutter SDK(3.47 이상, 검증 버전 3.50.2)가 필요합니다. `android/`, `ios/` 폴더는 이미 생성되어 있고, 필요한 권한(로컬 네트워크, Bonjour, 카메라, 멀티캐스트)도 들어가 있습니다.

```bash
cd mobile
flutter pub get
flutter test
flutter run                  # 연결된 폰에서 실행
flutter build apk --debug    # Android APK
```

- **iOS** 빌드는 macOS + Xcode에서만 가능합니다. Mac에서 `flutter run`으로 실행하고, 서명 팀은 Xcode에서 설정하세요.
- 플랫폼 폴더를 다시 생성했다면 `node tool/patch_platforms.mjs`로 권한을 다시 넣으세요.
- `android/gradle.properties`의 `kotlin.incremental=false`는 지우지 마세요. Windows에서 pub 캐시(C:)와 프로젝트(D:)가 다른 드라이브에 있으면, 이 설정이 없을 때 Kotlin 빌드가 실패합니다.

## 연결 방법

1. PC에서 JS-Deck을 실행합니다. Windows 방화벽 창이 뜨면 **개인 네트워크 허용**을 선택하세요.
2. 폰에서 JS-Deck을 열면 같은 네트워크의 PC가 목록에 나타납니다. PC를 누르고 6자리 코드를 입력하세요.
   - 또는 **QR 코드 스캔**을 누르면 코드 입력 없이 바로 페어링됩니다.
   - 목록에 PC가 안 보이면 **IP 직접 입력**을 사용하세요(PC 창에 주소가 표시됩니다).
3. 한 번 페어링한 PC는 다음부터 자동으로 연결됩니다.

macOS에서는 **시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용**에서 JS-Deck(개발 중에는 Electron)을 허용해야 키 입력이 동작합니다.

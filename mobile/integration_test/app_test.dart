// End-to-end test against a real PC server (headless, dry-run).
// Run by .github/workflows/ios.yml on the iOS simulator:
//   flutter test integration_test/app_test.dart -d <device> \
//     --dart-define=JSDECK_PAIR_CODE=123456 [--dart-define=JSDECK_HOST=127.0.0.1]
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';

import 'package:jsdeck/main.dart' as app;

const pairCode = String.fromEnvironment('JSDECK_PAIR_CODE');
const host = String.fromEnvironment('JSDECK_HOST', defaultValue: '127.0.0.1');

/// The home screen shows a spinner while discovering, so pumpAndSettle would never settle.
/// Poll with real time instead (network I/O needs it).
Future<void> pumpUntil(WidgetTester t, Finder f, {Duration timeout = const Duration(seconds: 30)}) async {
  final end = DateTime.now().add(timeout);
  while (DateTime.now().isBefore(end)) {
    await Future<void>.delayed(const Duration(milliseconds: 200));
    await t.pump();
    if (f.evaluate().isNotEmpty) return;
  }
  throw TestFailure('Timed out waiting for $f\n${diagnostics()}');
}

/// What was on screen and what the connection was doing, for CI logs.
String diagnostics() {
  final texts = find
      .byType(Text)
      .evaluate()
      .map((e) => (e.widget as Text).data ?? (e.widget as Text).textSpan?.toPlainText() ?? '')
      .where((s) => s.trim().isNotEmpty)
      .toSet()
      .join(' | ');
  final c = app.services.connection;
  return 'visible texts: $texts\n'
      'connection: status=${c.status} message=${c.message} server=${c.serverName} '
      'target=${c.target?.hosts}:${c.target?.port}';
}

Future<void> wait(WidgetTester t, Duration d) async {
  final end = DateTime.now().add(d);
  while (DateTime.now().isBefore(end)) {
    await Future<void>.delayed(const Duration(milliseconds: 200));
    await t.pump();
  }
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('connect by IP, pair, press keys, navigate folder', (t) async {
    expect(pairCode, isNotEmpty, reason: 'pass --dart-define=JSDECK_PAIR_CODE=<code>');
    await app.main();

    // Home -> manual IP
    await pumpUntil(t, find.text('IP 직접 입력'));
    await t.tap(find.text('IP 직접 입력'));
    await pumpUntil(t, find.byType(TextField));
    await t.enterText(find.byType(TextField), host);
    await t.tap(find.text('연결'));

    // Pairing dialog
    final pairButton = find.widgetWithText(FilledButton, '페어링');
    await pumpUntil(t, pairButton);
    await t.enterText(find.byType(TextField), pairCode);
    await t.tap(pairButton);

    // Deck
    await pumpUntil(t, find.text('Copy'));
    expect(find.text('Paste'), findsOneWidget);
    await t.tap(find.text('Copy'));
    // Hold on the deck so the workflow can take a simulator screenshot.
    await wait(t, const Duration(seconds: 8));

    // Folder navigation
    await t.tap(find.text('Media'));
    await pumpUntil(t, find.text('Prev'));
    await t.tap(find.text('Back'));
    await pumpUntil(t, find.text('Copy'));
    await wait(t, const Duration(seconds: 1));
  });
}

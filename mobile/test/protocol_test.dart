import 'package:flutter_test/flutter_test.dart';
import 'package:jsdeck/protocol/messages.dart';

void main() {
  test('parses pairing QR uri', () {
    final p = PairingUri.tryParse(
      'jsdeck://pair?h=192.168.0.5%2C10.0.0.2&p=47800&id=abc-123&n=MY-PC&c=012345',
    )!;
    expect(p.hosts, ['192.168.0.5', '10.0.0.2']);
    expect(p.port, 47800);
    expect(p.serverId, 'abc-123');
    expect(p.name, 'MY-PC');
    expect(p.code, '012345');
  });

  test('rejects unrelated QR codes', () {
    expect(PairingUri.tryParse('https://example.com'), isNull);
    expect(PairingUri.tryParse('jsdeck://pair?p=1'), isNull);
  });

  test('parses layout', () {
    final l = DeckLayout.fromJson({
      'type': 'layout',
      'pageId': 'home',
      'pageName': 'Home',
      'rows': 3,
      'cols': 5,
      'canGoBack': false,
      'keys': [
        {'index': 0, 'title': 'Copy', 'icon': 'C', 'color': '#2d6cdf', 'kind': 'hotkey'},
        {'index': 4, 'title': 'Media', 'kind': 'page'},
      ],
    });
    expect(l.rows, 3);
    expect(l.keys[0]!.title, 'Copy');
    expect(l.keys[4]!.kind, 'page');
    expect(l.keys[1], isNull);
  });
}

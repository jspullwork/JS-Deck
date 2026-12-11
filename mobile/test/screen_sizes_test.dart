// The deck must fit every phone / tablet: keys never overflow the screen and nothing inside a
// key overflows, at any size, grid shape or system font size.
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:jsdeck/protocol/messages.dart';
import 'package:jsdeck/screens/deck_screen.dart';
import 'package:jsdeck/widgets/deck_key.dart';

/// Landscape usable areas in logical pixels (safe area already taken off where there is one).
const devices = {
  'iPhone SE (1st gen)': Size(568, 320),
  'iPhone SE 2/3, 8': Size(667, 375),
  'iPhone 15 / 16 Pro': Size(734, 372),
  'iPhone 15 / 16 Pro Max': Size(814, 409),
  'Galaxy S8+': Size(740, 360),
  'Galaxy S24 Ultra': Size(915, 412),
  'Galaxy Z Fold (cover)': Size(904, 344),
  'Galaxy Z Fold (open, almost square)': Size(882, 841),
  'iPad mini': Size(1133, 744),
  'iPad Pro 12.9': Size(1366, 1024),
  'Android tablet': Size(1280, 800),
  'Split screen (tall, narrow window)': Size(400, 700),
};

const grids = [(1, 1), (2, 3), (3, 5), (4, 8), (8, 8)];

/// A mix of everything a key can show.
List<WireKey?> sampleKeys(int count) => [
      for (var i = 0; i < count; i++)
        switch (i % 7) {
          0 => WireKey(index: i, kind: 'hotkey', icon: '📋', title: '아주 긴 제목이 들어간 키 이름 테스트', titleSize: 'large'),
          1 => WireKey(index: i, kind: 'none', icon: '12:34:56', title: '12월 11일 (목)', titlePosition: 'top'),
          2 => WireKey(index: i, kind: 'none', stopwatch: (running: false, elapsedMs: 3723450), title: '스톱워치', hasLong: true),
          3 => WireKey(index: i, kind: 'none', meters: [(label: 'CPU', value: 100), (label: 'MEM', value: 52), (label: 'GPU', value: null)]),
          4 => WireKey(index: i, kind: 'none', icon: '🔊', title: '65%', progress: 0.65, color: '#2d6cdf80'),
          5 => WireKey(index: i, kind: 'page', title: '제목만 있고 아이콘은 없는 아주 긴 키 이름입니다 세 줄 넘게', titlePosition: 'middle'),
          _ => null,
        },
    ];

Widget deck(Size box, int rows, int cols, {double textScale = 1}) {
  final (:size, :gap) = deckKeyGeometry(box, rows, cols);
  final keys = sampleKeys(rows * cols);
  return MaterialApp(
    home: MediaQuery(
      data: MediaQueryData(size: box, textScaler: TextScaler.linear(textScale)),
      child: Scaffold(
        body: Padding(
          padding: const EdgeInsets.symmetric(horizontal: deckSideMargin),
          child: Center(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              for (var r = 0; r < rows; r++)
                Padding(
                  padding: EdgeInsets.only(top: r == 0 ? 0 : gap),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    for (var c = 0; c < cols; c++)
                      Padding(
                        padding: EdgeInsets.only(left: c == 0 ? 0 : gap),
                        child: DeckKey(data: keys[r * cols + c], size: size, onPress: ({required bool long}) {}),
                      ),
                  ]),
                ),
            ]),
          ),
        ),
      ),
    ),
  );
}

void main() {
  test('the key grid fits inside every screen', () {
    for (final MapEntry(key: name, value: box) in devices.entries) {
      for (final (rows, cols) in grids) {
        final (:size, :gap) = deckKeyGeometry(box, rows, cols);
        final w = size * cols + gap * (cols - 1) + deckSideMargin * 2;
        final h = size * rows + gap * (rows - 1);
        expect(w, lessThanOrEqualTo(box.width), reason: '$name $rows x $cols width');
        expect(h, lessThanOrEqualTo(box.height), reason: '$name $rows x $cols height');
        // Even 8 x 8 on the smallest phone leaves keys big enough to hit.
        expect(size, greaterThanOrEqualTo(30), reason: '$name $rows x $cols key size $size');
      }
    }
  });

  for (final MapEntry(key: name, value: box) in devices.entries) {
    for (final textScale in [1.0, 2.0]) {
      testWidgets('$name, font x$textScale: nothing overflows', (tester) async {
        tester.view.physicalSize = box;
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        for (final (rows, cols) in grids) {
          await tester.pumpWidget(deck(box, rows, cols, textScale: textScale));
          // Overflow is reported as an exception and would fail here.
          expect(tester.takeException(), isNull, reason: '$rows x $cols');
        }
      });
    }
  }
}

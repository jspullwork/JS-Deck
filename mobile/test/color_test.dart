import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:jsdeck/widgets/deck_key.dart';

void main() {
  const fallback = Color(0xFF123456);

  test('parses #RRGGBB as opaque', () {
    expect(parseHex('#2d6cdf', fallback), const Color(0xFF2D6CDF));
  });

  test('parses #RRGGBBAA with opacity (CSS order)', () {
    expect(parseHex('#2d6cdf80', fallback), const Color(0x802D6CDF));
    expect(parseHex('#2d6cdf00', fallback).a, 0);
  });

  test('old "transparent" is opacity 0; junk falls back', () {
    expect(parseHex('transparent', fallback).a, 0);
    expect(parseHex('#12', fallback), fallback);
    expect(parseHex(null, fallback), fallback);
  });
}

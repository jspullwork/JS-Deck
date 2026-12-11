import 'package:flutter/services.dart';

/// Key / button vibration through the system haptics on both platforms. On Android this follows
/// the phone's "vibrate on touch" setting (off there = no vibration), on iOS the system haptics.
class Haptics {
  /// Finger down on a key, or a page button.
  static void tap() => HapticFeedback.lightImpact();

  /// Each repeat while a key is held.
  static void tick() => HapticFeedback.selectionClick();

  /// Long press reached.
  static void long() => HapticFeedback.mediumImpact();
}

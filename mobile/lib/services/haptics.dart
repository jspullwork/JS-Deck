import 'dart:io' show Platform;

import 'package:flutter/services.dart';

/// Key vibration.
///
/// iOS: the system haptics (HapticFeedback), which always work.
/// Android: the motor directly (MainActivity.kt). HapticFeedback there obeys the system
/// "vibrate on touch" setting, which is off on many phones, so keys would feel dead.
class Haptics {
  static const _channel = MethodChannel('jsdeck/haptics');
  static final bool _android = Platform.isAndroid;

  /// Finger down on a key.
  static void tap() => _vibrate(14, 140, HapticFeedback.lightImpact);

  /// Each repeat while a key is held.
  static void tick() => _vibrate(8, 90, HapticFeedback.selectionClick);

  /// Long press reached.
  static void long() => _vibrate(28, 220, HapticFeedback.mediumImpact);

  static void _vibrate(int ms, int amplitude, Future<void> Function() fallback) {
    if (!_android) {
      fallback();
      return;
    }
    _channel.invokeMethod('vibrate', {'ms': ms, 'amplitude': amplitude}).catchError((_) => fallback());
  }
}

package com.jsdeck.jsdeck

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/**
 * Key taps vibrate the motor directly. Flutter's HapticFeedback goes through the system
 * "vibrate on touch" setting, which many phones have switched off, so keys felt dead there.
 */
class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "jsdeck/haptics").setMethodCallHandler { call, result ->
            when (call.method) {
                "vibrate" -> {
                    val ms = (call.argument<Int>("ms") ?: 15).toLong().coerceIn(1, 200)
                    val amplitude = (call.argument<Int>("amplitude") ?: 150).coerceIn(1, 255)
                    vibrate(ms, amplitude)
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }

    private fun vibrator(): Vibrator? =
        if (Build.VERSION.SDK_INT >= 31) {
            (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }

    private fun vibrate(ms: Long, amplitude: Int) {
        val v = vibrator() ?: return
        if (!v.hasVibrator()) return
        if (Build.VERSION.SDK_INT >= 26) {
            val amp = if (v.hasAmplitudeControl()) amplitude else VibrationEffect.DEFAULT_AMPLITUDE
            v.vibrate(VibrationEffect.createOneShot(ms, amp))
        } else {
            @Suppress("DEPRECATION")
            v.vibrate(ms)
        }
    }
}

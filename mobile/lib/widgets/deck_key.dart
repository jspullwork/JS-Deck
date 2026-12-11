import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/scheduler.dart' show Ticker;
import 'package:flutter/services.dart';

import '../protocol/messages.dart';

Color parseHex(String? hex, Color fallback) {
  if (hex == null) return fallback;
  if (hex == 'transparent') return const Color(0x00000000);
  final h = hex.replaceFirst('#', '');
  if (h.length != 6 && h.length != 8) return fallback;
  final v = int.tryParse(h, radix: 16);
  if (v == null) return fallback;
  // #RRGGBB, or #RRGGBBAA with opacity (CSS order) -> Flutter's 0xAARRGGBB.
  return h.length == 6 ? Color(0xFF000000 | v) : Color(((v & 0xFF) << 24) | (v >> 8));
}

/// One button on the deck.
///
/// Keys without a long-press action fire on touch-down for the lowest latency, like a
/// physical key. Keys with one wait: release before [longPressDuration] = press,
/// holding past it = long press.
class DeckKey extends StatefulWidget {
  final WireKey? data;
  /// Picture from the shared store (already decoded); falls back to an inline `data.image`.
  final ImageProvider? image;
  final double size;
  final void Function({required bool long}) onPress;

  /// Bumped by the parent when the PC reports a result for this key.
  final int feedbackTick;
  final bool feedbackOk;

  const DeckKey({
    super.key,
    required this.data,
    this.image,
    required this.size,
    required this.onPress,
    this.feedbackTick = 0,
    this.feedbackOk = true,
  });

  @override
  State<DeckKey> createState() => _DeckKeyState();
}

class _DeckKeyState extends State<DeckKey> with SingleTickerProviderStateMixin {
  bool _down = false;
  Uint8List? _imageBytes;
  MemoryImage? _inlineImage; // inline picture (older PCs), decoded once per key
  String? _imageSrc;
  Timer? _longTimer;
  bool _longFired = false;
  Timer? _repeatTimer;
  late final AnimationController _feedback =
      AnimationController(vsync: this, duration: const Duration(milliseconds: 700));

  @override
  void initState() {
    super.initState();
    _decodeImage();
  }

  @override
  void didUpdateWidget(DeckKey old) {
    super.didUpdateWidget(old);
    if (widget.data?.image != _imageSrc) _decodeImage();
    if (widget.feedbackTick != old.feedbackTick) _feedback.forward(from: 0);
  }

  void _decodeImage() {
    _imageSrc = widget.data?.image;
    _imageBytes = widget.data?.imageBytes();
    _inlineImage = _imageBytes == null ? null : MemoryImage(_imageBytes!);
  }

  @override
  void dispose() {
    _longTimer?.cancel();
    _stopRepeat();
    _feedback.dispose();
    super.dispose();
  }

  void _stopRepeat() {
    _repeatTimer?.cancel();
    _repeatTimer = null;
  }

  void _onDown() {
    setState(() => _down = true);
    HapticFeedback.lightImpact();
    final repeatMs = widget.data?.repeatMs;
    if (repeatMs != null && repeatMs > 0) {
      // Once now, then — if still held after repeatDelay — every repeatMs until released.
      widget.onPress(long: false);
      _stopRepeat();
      _repeatTimer = Timer(repeatDelay, () {
        _repeatTimer = Timer.periodic(Duration(milliseconds: repeatMs), (_) {
          HapticFeedback.selectionClick();
          widget.onPress(long: false);
        });
        widget.onPress(long: false);
      });
    } else if (widget.data?.hasLong == true) {
      _longFired = false;
      _longTimer?.cancel();
      _longTimer = Timer(longPressDuration, () {
        _longFired = true;
        HapticFeedback.mediumImpact();
        widget.onPress(long: true);
      });
    } else {
      widget.onPress(long: false);
    }
  }

  void _onUp({required bool cancelled}) {
    setState(() => _down = false);
    _stopRepeat();
    if (widget.data?.hasLong == true) {
      _longTimer?.cancel();
      if (!_longFired && !cancelled) widget.onPress(long: false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.data;
    final s = widget.size;
    final radius = BorderRadius.circular(s * 0.16);

    if (d == null) {
      return SizedBox(
        width: s,
        height: s,
        child: DecoratedBox(decoration: BoxDecoration(color: const Color(0x801A1D23), borderRadius: radius)),
      );
    }

    // Opacity 0 ("transparent" / #RRGGBB00): only the icon/title show, over the deck background.
    final bg = parseHex(d.color, const Color(0xFF262A33));
    final fg = parseHex(d.textColor, Colors.white);
    final hasTitle = (d.title ?? '').isNotEmpty && d.titlePosition != 'hidden';
    final hasIcon = (d.icon ?? '').isNotEmpty;
    final ImageProvider? provider = widget.image ?? _inlineImage;
    final hasImage = provider != null;
    final titleScale = switch (d.titleSize) { 'small' => 0.10, 'large' => 0.17, _ => 0.13 };

    Widget title() => Text(
          d.title!,
          maxLines: hasIcon || hasImage ? 1 : 3,
          overflow: TextOverflow.ellipsis,
          textAlign: TextAlign.center,
          style: TextStyle(
            color: fg,
            fontSize: s * (hasIcon || hasImage ? titleScale : titleScale + 0.03),
            fontWeight: FontWeight.w600,
            shadows: hasImage ? const [Shadow(blurRadius: 3)] : null,
          ),
        );

    final sw = d.stopwatch;
    final iconStyle = TextStyle(color: fg, fontSize: s * 0.40, height: 1.1);
    final iconWidget = sw != null
        ? Flexible(
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: _StopwatchText(running: sw.running, elapsedMs: sw.elapsedMs, style: iconStyle),
            ),
          )
        : !hasImage && hasIcon
            ? Flexible(
                child: FittedBox(fit: BoxFit.scaleDown, child: Text(d.icon!, style: iconStyle)),
              )
            : null;

    // Title over an image sits at the edge; over an emoji it is laid out in a column.
    final Widget body;
    final meters = d.meters;
    if (meters != null && meters.isNotEmpty) {
      body = _Meters(meters: meters, size: s, color: fg);
    } else if (hasImage) {
      body = hasTitle
          ? Align(
              alignment: switch (d.titlePosition) {
                'top' => Alignment.topCenter,
                'middle' => Alignment.center,
                _ => Alignment.bottomCenter,
              },
              child: title(),
            )
          : const SizedBox.shrink();
    } else {
      final children = <Widget>[
        if (hasTitle && d.titlePosition == 'top') title(),
        ?iconWidget,
        if (hasTitle && d.titlePosition != 'top') title(),
      ];
      body = Column(
        mainAxisAlignment: d.titlePosition == 'middle' && !hasIcon
            ? MainAxisAlignment.center
            : (hasIcon ? MainAxisAlignment.center : MainAxisAlignment.end),
        children: children,
      );
    }

    final content = Stack(
      fit: StackFit.expand,
      children: [
        if (hasImage) Image(image: provider, fit: BoxFit.cover, gaplessPlayback: true),
        Padding(padding: EdgeInsets.all(s * 0.06), child: body),
        if (d.kind == 'page')
          Positioned(
            top: s * 0.05,
            right: s * 0.07,
            child: Icon(Icons.folder, size: s * 0.13, color: fg.withValues(alpha: 0.7)),
          ),
        if (d.progress != null)
          Positioned(
            left: s * 0.1,
            right: s * 0.1,
            bottom: s * 0.05,
            height: s * 0.035,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(s * 0.02),
              child: LinearProgressIndicator(
                value: d.progress!.clamp(0.0, 1.0),
                backgroundColor: fg.withValues(alpha: 0.15),
                valueColor: AlwaysStoppedAnimation(fg.withValues(alpha: 0.8)),
              ),
            ),
          ),
        if (d.repeatMs != null)
          Positioned(
            bottom: s * 0.05,
            right: s * 0.07,
            child: Icon(Icons.repeat, size: s * 0.12, color: fg.withValues(alpha: 0.55)),
          ),
        if (d.hasLong && d.progress == null && d.repeatMs == null)
          Positioned(
            bottom: s * 0.05,
            right: s * 0.07,
            child: Icon(Icons.more_horiz, size: s * 0.12, color: fg.withValues(alpha: 0.55)),
          ),
        // Success check mark, fading out.
        AnimatedBuilder(
          animation: _feedback,
          builder: (context, _) {
            if (!widget.feedbackOk || !_feedback.isAnimating) return const SizedBox.shrink();
            return Center(
              child: Opacity(
                opacity: (1 - _feedback.value).clamp(0, 1),
                child: Container(
                  padding: EdgeInsets.all(s * 0.06),
                  decoration: const BoxDecoration(color: Color(0xCC1F8A5B), shape: BoxShape.circle),
                  child: Icon(Icons.check, size: s * 0.28, color: Colors.white),
                ),
              ),
            );
          },
        ),
      ],
    );

    // All text in a key is sized from the key, so the phone's large-font setting would only
    // make it overflow: draw keys at their own scale on every device.
    return MediaQuery.withNoTextScaling(
      child: _listener(content, bg, radius, s),
    );
  }

  Widget _listener(Widget content, Color bg, BorderRadius radius, double s) {
    return Listener(
      onPointerDown: (_) => _onDown(),
      onPointerUp: (_) => _onUp(cancelled: false),
      onPointerCancel: (_) => _onUp(cancelled: true),
      child: AnimatedScale(
        scale: _down ? 0.92 : 1,
        duration: const Duration(milliseconds: 70),
        child: AnimatedBuilder(
          animation: _feedback,
          builder: (context, child) {
            final t = !widget.feedbackOk && _feedback.isAnimating ? 1 - _feedback.value : 0.0;
            return Container(
              width: s,
              height: s,
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                color: Color.lerp(bg, Colors.black, _down ? 0.25 : 0),
                borderRadius: radius,
                border: t > 0 ? Border.all(color: Colors.redAccent.withValues(alpha: t), width: 3) : null,
              ),
              child: child,
            );
          },
          child: content,
        ),
      ),
    );
  }
}

/// System usage key: one row per meter — label, bar, percentage.
class _Meters extends StatelessWidget {
  final List<({String label, double? value})> meters;
  final double size;
  final Color color;

  const _Meters({required this.meters, required this.size, required this.color});

  // Laid out once at this fixed design size, then scaled as a whole to fit the key,
  // so labels never wrap and nothing overflows whatever the key size or orientation.
  static const double _w = 100;
  static const double _rowH = 22;

  @override
  Widget build(BuildContext context) {
    const style = TextStyle(fontSize: 11, fontWeight: FontWeight.w600, height: 1.0);
    return FittedBox(
      fit: BoxFit.contain,
      child: SizedBox(
        width: _w,
        height: _rowH * meters.length,
        child: Column(
          children: [
            for (final m in meters)
              SizedBox(
                height: _rowH,
                child: Row(
                  children: [
                    SizedBox(
                      width: 32,
                      child: Text(
                        m.label,
                        maxLines: 1,
                        softWrap: false,
                        style: style.copyWith(color: color.withValues(alpha: 0.75)),
                      ),
                    ),
                    Expanded(
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(2),
                        child: LinearProgressIndicator(
                          value: ((m.value ?? 0) / 100).clamp(0.0, 1.0),
                          minHeight: 5,
                          backgroundColor: color.withValues(alpha: 0.15),
                          valueColor: AlwaysStoppedAnimation(color.withValues(alpha: 0.85)),
                        ),
                      ),
                    ),
                    SizedBox(
                      width: 30,
                      child: Text(
                        m.value == null ? '--' : '${m.value!.round()}%',
                        maxLines: 1,
                        softWrap: false,
                        textAlign: TextAlign.right,
                        style: style.copyWith(color: color),
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Stopwatch time to the hundredth, redrawn every frame while running. The PC only sends
/// state changes (and a resync about once a second), so this costs no extra network traffic.
class _StopwatchText extends StatefulWidget {
  final bool running;
  final int elapsedMs;
  final TextStyle style;

  const _StopwatchText({required this.running, required this.elapsedMs, required this.style});

  @override
  State<_StopwatchText> createState() => _StopwatchTextState();
}

class _StopwatchTextState extends State<_StopwatchText> with SingleTickerProviderStateMixin {
  late final Ticker _ticker = createTicker((_) => setState(() {}));
  final Stopwatch _sinceUpdate = Stopwatch()..start();

  @override
  void initState() {
    super.initState();
    if (widget.running) _ticker.start();
  }

  @override
  void didUpdateWidget(_StopwatchText old) {
    super.didUpdateWidget(old);
    if (old.elapsedMs != widget.elapsedMs || old.running != widget.running) {
      _sinceUpdate
        ..reset()
        ..start();
    }
    if (widget.running && !_ticker.isActive) _ticker.start();
    if (!widget.running && _ticker.isActive) _ticker.stop();
  }

  @override
  void dispose() {
    _ticker.dispose();
    super.dispose();
  }

  static String _two(int n) => n.toString().padLeft(2, '0');

  String _format(int ms) {
    final total = ms ~/ 10; // hundredths
    final cs = total % 100;
    final s = (total ~/ 100) % 60;
    final m = (total ~/ 6000) % 60;
    final h = total ~/ 360000;
    return h > 0 ? '$h:${_two(m)}:${_two(s)}:${_two(cs)}' : '${_two(m)}:${_two(s)}:${_two(cs)}';
  }

  @override
  Widget build(BuildContext context) {
    final ms = widget.elapsedMs + (widget.running ? _sinceUpdate.elapsedMilliseconds : 0);
    // Tabular figures keep the digits from jiggling as they change.
    return Text(_format(ms), style: widget.style.copyWith(fontFeatures: const [FontFeature.tabularFigures()]));
  }
}

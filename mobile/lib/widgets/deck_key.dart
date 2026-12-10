import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../protocol/messages.dart';

Color parseHex(String? hex, Color fallback) {
  if (hex == null) return fallback;
  final h = hex.replaceFirst('#', '');
  if (h.length != 6) return fallback;
  final v = int.tryParse(h, radix: 16);
  return v == null ? fallback : Color(0xFF000000 | v);
}

/// One button on the deck. Fires on touch-down for the lowest latency, like a physical key.
class DeckKey extends StatefulWidget {
  final WireKey? data;
  final double size;
  final VoidCallback onPress;
  /// Bumped by the parent when the PC reports this key's action failed.
  final int errorTick;

  const DeckKey({super.key, required this.data, required this.size, required this.onPress, this.errorTick = 0});

  @override
  State<DeckKey> createState() => _DeckKeyState();
}

class _DeckKeyState extends State<DeckKey> with SingleTickerProviderStateMixin {
  bool _down = false;
  Uint8List? _imageBytes;
  String? _imageSrc;
  late final AnimationController _error =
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
    if (widget.errorTick != old.errorTick) _error.forward(from: 0);
  }

  void _decodeImage() {
    _imageSrc = widget.data?.image;
    _imageBytes = widget.data?.imageBytes();
  }

  @override
  void dispose() {
    _error.dispose();
    super.dispose();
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
        child: DecoratedBox(decoration: BoxDecoration(color: const Color(0xFF1A1D23), borderRadius: radius)),
      );
    }

    final bg = parseHex(d.color, const Color(0xFF262A33));
    final fg = parseHex(d.textColor, Colors.white);
    final hasTitle = (d.title ?? '').isNotEmpty;
    final hasIcon = (d.icon ?? '').isNotEmpty;

    final content = Stack(
      fit: StackFit.expand,
      children: [
        if (_imageBytes != null) Image.memory(_imageBytes!, fit: BoxFit.cover, gaplessPlayback: true),
        Padding(
          padding: EdgeInsets.all(s * 0.06),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              if (_imageBytes == null && hasIcon)
                Flexible(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    child: Text(d.icon!, style: TextStyle(fontSize: s * 0.40, height: 1.1)),
                  ),
                ),
              if (_imageBytes != null && hasTitle) const Spacer(),
              if (hasTitle)
                Text(
                  d.title!,
                  maxLines: hasIcon || _imageBytes != null ? 1 : 3,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    color: fg,
                    fontSize: s * (hasIcon ? 0.13 : 0.16),
                    fontWeight: FontWeight.w600,
                    shadows: _imageBytes != null ? const [Shadow(blurRadius: 3)] : null,
                  ),
                ),
            ],
          ),
        ),
        if (d.kind == 'page')
          Positioned(
            top: s * 0.05,
            right: s * 0.07,
            child: Icon(Icons.folder, size: s * 0.13, color: fg.withValues(alpha: 0.7)),
          ),
      ],
    );

    return Listener(
      onPointerDown: (_) {
        setState(() => _down = true);
        HapticFeedback.lightImpact();
        widget.onPress();
      },
      onPointerUp: (_) => setState(() => _down = false),
      onPointerCancel: (_) => setState(() => _down = false),
      child: AnimatedScale(
        scale: _down ? 0.92 : 1,
        duration: const Duration(milliseconds: 70),
        child: AnimatedBuilder(
          animation: _error,
          builder: (context, child) {
            final t = _error.isAnimating ? 1 - _error.value : 0.0;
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

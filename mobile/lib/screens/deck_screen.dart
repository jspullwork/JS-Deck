import 'dart:async';
import 'dart:math';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import '../main.dart';
import '../protocol/messages.dart';
import '../services/deck_connection.dart';
import '../services/image_store.dart';
import '../widgets/deck_key.dart';

/// Full-screen button grid for the connected PC.
class DeckScreen extends StatefulWidget {
  const DeckScreen({super.key});

  @override
  State<DeckScreen> createState() => _DeckScreenState();
}

class _DeckScreenState extends State<DeckScreen> with WidgetsBindingObserver {
  DeckConnection get conn => services.connection;
  final Map<int, int> _feedbackTicks = {};
  final Map<int, bool> _feedbackOk = {};
  bool _pairDialogOpen = false;

  // ---- screen timeout: keep the screen on while in use, go dark after N idle minutes ----
  Timer? _idleTimer;
  bool _dark = false;

  /// -1 = always on, 0 = follow the phone's setting, N = dark after N idle minutes.
  int get _timeoutMinutes => conn.screenTimeout.value;

  void _onActivity() {
    if (_dark) return; // the overlay handles waking up
    _idleTimer?.cancel();
    final m = _timeoutMinutes;
    if (m > 0) _idleTimer = Timer(Duration(minutes: m), _goDark);
  }

  void _applyWakelock() {
    if (_timeoutMinutes == 0 || _dark) {
      WakelockPlus.disable();
    } else {
      WakelockPlus.enable();
    }
  }

  /// Black overlay (OLED pixels off) and let the phone's own timeout turn the screen off.
  void _goDark() {
    if (!mounted) return;
    setState(() => _dark = true);
    _applyWakelock();
  }

  /// The PC changed the timeout: apply it right away (and wake up if it is now "always on").
  void _onTimeoutSetting() {
    if (!mounted) return;
    if (_dark && _timeoutMinutes <= 0) {
      _wake();
      return;
    }
    _applyWakelock();
    _onActivity();
  }

  void _wake() {
    setState(() => _dark = false);
    _applyWakelock();
    _onActivity();
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
    _applyWakelock();
    _onActivity();
    conn.addListener(_onConn);
    conn.flashes.addListener(_onFlash);
    conn.screenTimeout.addListener(_onTimeoutSetting);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _onConn();
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    conn.removeListener(_onConn);
    conn.flashes.removeListener(_onFlash);
    conn.screenTimeout.removeListener(_onTimeoutSetting);
    _idleTimer?.cancel();
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    WakelockPlus.disable();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      conn.onResume();
      // Coming back (e.g. after the phone screen turned off): start fresh, not dark.
      if (_dark) _wake();
    }
  }

  void _onConn() {
    if (conn.status == ConnStatus.needsPairing && !_pairDialogOpen) {
      _askPairCode();
    }
  }

  void _onFlash() {
    final f = conn.flashes.value;
    if (f == null) return;
    // Navigation keys already show their effect (the page changes); no check mark for them.
    if (f.ok && (conn.layout?.keys[f.index]?.isNavigation ?? true)) return;
    setState(() {
      _feedbackTicks[f.index] = (_feedbackTicks[f.index] ?? 0) + 1;
      _feedbackOk[f.index] = f.ok;
    });
    if (f.error != null) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text('실행 실패: ${f.error}'), duration: const Duration(seconds: 2)));
    }
  }

  Future<void> _askPairCode() async {
    _pairDialogOpen = true;
    final controller = TextEditingController();
    final code = await showDialog<String>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => ListenableBuilder(
        listenable: conn,
        builder: (ctx, _) => AlertDialog(
          title: Text('${conn.serverName ?? 'PC'}와 페어링'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('PC의 JS-Deck 창에 표시된 6자리 코드를 입력하세요.'),
              const SizedBox(height: 12),
              TextField(
                controller: controller,
                autofocus: true,
                keyboardType: TextInputType.number,
                maxLength: 6,
                textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 28, letterSpacing: 8),
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                onSubmitted: (v) => Navigator.pop(ctx, v),
              ),
              if (conn.message != null)
                Text(conn.message!, style: TextStyle(color: Theme.of(ctx).colorScheme.error)),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('취소')),
            FilledButton(onPressed: () => Navigator.pop(ctx, controller.text), child: const Text('페어링')),
          ],
        ),
      ),
    );
    _pairDialogOpen = false;
    if (!mounted) return;
    if (code == null) {
      Navigator.of(context).pop();
      return;
    }
    conn.pair(code);
  }

  @override
  Widget build(BuildContext context) {
    // Every touch counts as activity (Listener doesn't take the touch away from the keys).
    return Listener(
      onPointerDown: (_) => _onActivity(),
      child: Stack(
        children: [
          _deck(context),
          // Dark mode: an opaque layer swallows the first tap so it wakes the screen
          // without pressing whatever key is underneath.
          if (_dark)
            Positioned.fill(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: _wake,
                child: const ColoredBox(color: Colors.black),
              ),
            ),
        ],
      ),
    );
  }

  // Inline background (older PCs): decoded once, reused while it doesn't change.
  String? _inlineBgSrc;
  MemoryImage? _inlineBg;

  ImageProvider? _background(DeckLayout l) {
    if (l.backgroundImageId != null) return conn.images.get(l.backgroundImageId!);
    final src = l.backgroundImage;
    if (src == null) return null;
    if (src != _inlineBgSrc) {
      _inlineBgSrc = src;
      final bytes = decodeDataUrl(src);
      _inlineBg = bytes == null ? null : MemoryImage(bytes);
    }
    return _inlineBg;
  }

  Widget _deck(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      body: SafeArea(
        child: ListenableBuilder(
          listenable: conn,
          builder: (context, _) {
            final layout = conn.layout;
            // Landscape: height is the scarce dimension, so the page bar goes on the right.
            final side = MediaQuery.sizeOf(context).width > MediaQuery.sizeOf(context).height;
            final bg = layout == null ? null : _background(layout);
            return Stack(
              children: [
                if (bg != null) ...[
                  Positioned.fill(child: Image(image: bg, fit: BoxFit.cover, gaplessPlayback: true)),
                  Positioned.fill(child: ColoredBox(color: Colors.black.withValues(alpha: layout!.backgroundDim))),
                ],
                if (layout != null) Positioned.fill(child: _grid(layout, side: side)),
                Positioned(top: 4, left: 4, child: _topBar(layout)),
                if (layout != null && _hasPages(layout))
                  side
                      ? Positioned(top: 0, bottom: 0, right: 0, width: _pageBarSize, child: _pageBar(layout, vertical: true))
                      : Positioned(left: 0, right: 0, bottom: 0, height: _pageBarSize, child: _pageBar(layout, vertical: false)),
                if (conn.status != ConnStatus.connected) Positioned.fill(child: _overlay()),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _topBar(DeckLayout? layout) {
    final color = switch (conn.status) {
      ConnStatus.connected => Colors.greenAccent,
      ConnStatus.connecting || ConnStatus.reconnecting || ConnStatus.needsPairing => Colors.amber,
      _ => Colors.redAccent,
    };
    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => Navigator.of(context).pop(),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.close, size: 16, color: Colors.white38),
            const SizedBox(width: 6),
            Icon(Icons.circle, size: 8, color: color),
            const SizedBox(width: 6),
            Text(
              [conn.serverName, if (layout != null && layout.pageName.isNotEmpty) layout.pageName]
                  .whereType<String>()
                  .join(' · '),
              style: const TextStyle(color: Colors.white38, fontSize: 12),
            ),
          ]),
        ),
      ),
    );
  }

  /// Thickness of the page bar (height at the bottom, width on the right).
  static const double _pageBarSize = 48;

  bool _hasPages(DeckLayout l) => l.pageIndex != null && (l.pageCount ?? 0) > 1;

  /// Page indicator with arrows: on the right (▲ ● ○ ▼) in landscape, at the bottom (‹ ● ○ ›)
  /// in portrait. No swipe on the grid: keys fire on touch-down, so a swipe would press
  /// whatever key it started on.
  Widget _pageBar(DeckLayout l, {required bool vertical}) {
    final i = l.pageIndex!;
    final n = l.pageCount!;
    Widget arrow(IconData icon, bool enabled, bool next) => IconButton(
          onPressed: enabled ? () => conn.navigate(next: next) : null,
          icon: Icon(icon),
          color: Colors.white70,
          disabledColor: Colors.white12,
          iconSize: 32,
          tooltip: next ? '다음 페이지' : '이전 페이지',
        );
    final dots = [
      for (var p = 0; p < n; p++)
        Container(
          width: 8,
          height: 8,
          margin: const EdgeInsets.all(4),
          decoration: BoxDecoration(shape: BoxShape.circle, color: p == i ? Colors.white : Colors.white24),
        ),
    ];
    return vertical
        ? Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              arrow(Icons.keyboard_arrow_up, true, false),
              ...dots,
              arrow(Icons.keyboard_arrow_down, true, true),
            ],
          )
        : Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              arrow(Icons.chevron_left, true, false),
              ...dots,
              arrow(Icons.chevron_right, true, true),
            ],
          );
  }

  /// Lays the grid out to fill the screen. In portrait a wide deck is transposed
  /// (columns become rows) so keys stay large, the way phones are usually held.
  Widget _grid(DeckLayout layout, {required bool side}) {
    return LayoutBuilder(builder: (context, box) {
      const pad = 12.0;
      const topInset = 28.0; // room for the top bar
      final pages = _hasPages(layout);
      final bottomInset = pages && !side ? _pageBarSize : 0.0;
      // Landscape: always keep the same margin on BOTH sides, whether or not the page bar is
      // shown, so the grid stays centred and never shifts when pages are added or a folder opens.
      final sideInset = side ? _pageBarSize : 0.0;
      final portrait = box.maxHeight > box.maxWidth;
      final transpose = portrait && layout.cols > layout.rows;
      final rows = transpose ? layout.cols : layout.rows;
      final cols = transpose ? layout.rows : layout.cols;
      final availW = box.maxWidth - pad * 2 - sideInset * 2;
      final availH = box.maxHeight - pad * 2 - topInset - bottomInset;
      // gap = 10% of key size: size*cols + 0.1*size*(cols-1) = avail
      final size = min(availW / (cols + 0.1 * (cols - 1)), availH / (rows + 0.1 * (rows - 1)));
      final gap = size * 0.1;

      return Padding(
        padding: EdgeInsets.only(top: topInset, bottom: bottomInset, left: sideInset, right: sideInset),
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (var r = 0; r < rows; r++)
                Padding(
                  padding: EdgeInsets.only(top: r == 0 ? 0 : gap),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      for (var c = 0; c < cols; c++)
                        Padding(
                          padding: EdgeInsets.only(left: c == 0 ? 0 : gap),
                          child: _key(layout, transpose ? c * layout.cols + r : r * layout.cols + c, size),
                        ),
                    ],
                  ),
                ),
            ],
          ),
        ),
      );
    });
  }

  Widget _key(DeckLayout layout, int index, double size) {
    return DeckKey(
      key: ValueKey('${layout.pageId}/$index'),
      data: layout.keys[index],
      image: layout.keys[index]?.imageId == null ? null : conn.images.get(layout.keys[index]!.imageId!),
      size: size,
      feedbackTick: _feedbackTicks[index] ?? 0,
      feedbackOk: _feedbackOk[index] ?? true,
      onPress: ({required bool long}) {
        if (layout.keys[index] != null) conn.press(index, long: long);
      },
    );
  }

  Widget _overlay() {
    final status = conn.status;
    final busy = status == ConnStatus.connecting || status == ConnStatus.reconnecting;
    final label = switch (status) {
      ConnStatus.connecting => '${conn.serverName ?? 'PC'}에 연결 중…',
      ConnStatus.reconnecting => '연결이 끊겼습니다. 다시 연결하는 중…',
      ConnStatus.needsPairing => '페어링 대기 중',
      ConnStatus.revoked || ConnStatus.failed => '연결할 수 없습니다',
      _ => '',
    };
    return ColoredBox(
      color: Colors.black.withValues(alpha: conn.layout == null ? 1 : 0.7),
      child: Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            if (busy) const CircularProgressIndicator(),
            const SizedBox(height: 16),
            Text(label, style: const TextStyle(color: Colors.white, fontSize: 16)),
            if (conn.message != null && status != ConnStatus.needsPairing) ...[
              const SizedBox(height: 8),
              Text(conn.message!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white60)),
            ],
            const SizedBox(height: 16),
            if (status == ConnStatus.failed && conn.target != null)
              FilledButton(onPressed: () => conn.connect(conn.target!), child: const Text('다시 시도')),
            TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('PC 목록으로')),
          ]),
        ),
      ),
    );
  }
}

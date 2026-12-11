import 'dart:async';
import 'dart:math';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import '../main.dart';
import '../protocol/messages.dart';
import '../services/deck_connection.dart';
import '../services/haptics.dart';
import '../services/image_store.dart';
import '../widgets/deck_key.dart';

/// Margin kept on both sides of the key grid (close button left, page bar right). The same on
/// both sides whether or not there are pages, so the grid stays centred and never shifts.
const double deckSideMargin = 48;

/// Key size and gap that fit [rows] x [cols] square keys into [box] (the safe area), with
/// [deckSideMargin] left and right and a small padding. Works for any screen size or shape.
({double size, double gap}) deckKeyGeometry(Size box, int rows, int cols) {
  const pad = 8.0;
  final availW = box.width - pad * 2 - deckSideMargin * 2;
  final availH = box.height - pad * 2;
  // gap = 10% of key size: size*cols + 0.1*size*(cols-1) = avail
  final size = max(0.0, min(availW / (cols + 0.1 * (cols - 1)), availH / (rows + 0.1 * (rows - 1))));
  return (size: size, gap: size * 0.1);
}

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
    services.discovery.start(); // back on the PC list
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Background or screen off: drop the connection until the app is used again.
    if (state == AppLifecycleState.paused) conn.suspend();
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
    // Searching the network costs battery: only while the PC can't be reached (it may have a
    // new address), not while connected.
    if (conn.status == ConnStatus.connected) {
      services.discovery.stop();
    } else if (conn.status == ConnStatus.reconnecting || conn.status == ConnStatus.failed) {
      services.discovery.start();
    }
  }

  void _onFlash() {
    final f = conn.flashes.value;
    if (f == null) return;
    // Navigation keys already show their effect (the page changes); no check mark for them.
    final k = conn.layout?.keys[f.index];
    if (f.ok && (k == null || k.isNavigation || k.repeatMs != null)) return;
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
          scrollable: true, // landscape + keyboard leaves little height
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
          // Dark (in-app screen off): nothing animates underneath (running stopwatch etc.).
          TickerMode(enabled: !_dark, child: _deck(context)),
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
      body: ListenableBuilder(
        listenable: conn,
        builder: (context, _) {
          final layout = conn.layout;
          final bg = layout == null ? null : _background(layout);
          return Stack(
            children: [
              // The background fills the whole screen, including the notch / home-bar areas;
              // keys and controls stay inside the safe area so nothing hides behind the notch.
              if (bg != null) ...[
                Positioned.fill(child: Image(image: bg, fit: BoxFit.cover, gaplessPlayback: true)),
                Positioned.fill(child: ColoredBox(color: Colors.black.withValues(alpha: layout!.backgroundDim))),
              ],
              Positioned.fill(
                // Left/right: stay clear of the notch. Top/bottom: the grid is centred on the
                // whole screen height (see _grid), so the gaps above and below are equal even
                // though iPhones reserve room for the home bar at the bottom only.
                child: SafeArea(
                  top: false,
                  bottom: false,
                  // All the height goes to the keys. The side columns hold the controls:
                  // left = close / connection status, right = pages.
                  child: Stack(
                    children: [
                      if (layout != null) Positioned.fill(child: _grid(layout)),
                      Positioned(
                        top: MediaQuery.paddingOf(context).top,
                        left: 0,
                        width: _pageBarSize,
                        child: _closeButton(layout),
                      ),
                      if (layout != null && _hasPages(layout))
                        Positioned(
                          top: _pageBarSize,
                          bottom: _pageBarSize,
                          right: 0,
                          width: _pageBarSize,
                          // Many pages on a short screen: shrink instead of overflowing.
                          child: FittedBox(fit: BoxFit.scaleDown, child: _pageBar(layout)),
                        ),
                    ],
                  ),
                ),
              ),
              if (conn.status != ConnStatus.connected) Positioned.fill(child: _overlay()),
            ],
          );
        },
      ),
    );
  }

  /// Top-left: leave the deck. The dot shows the connection; the tooltip (long press) names
  /// the PC and page. Sits in the side margin so it never takes height from the keys.
  Widget _closeButton(DeckLayout? layout) {
    final color = switch (conn.status) {
      ConnStatus.connected => Colors.greenAccent,
      ConnStatus.connecting || ConnStatus.reconnecting || ConnStatus.needsPairing => Colors.amber,
      _ => Colors.redAccent,
    };
    final name = [conn.serverName, if (layout != null && layout.pageName.isNotEmpty) layout.pageName]
        .whereType<String>()
        .join(' · ');
    return SizedBox(
      height: _pageBarSize,
      child: IconButton(
        tooltip: name.isEmpty ? '닫기' : '$name · 닫기',
        onPressed: () => Navigator.of(context).pop(),
        icon: Stack(clipBehavior: Clip.none, children: [
          const Icon(Icons.close, size: 20, color: Colors.white38),
          Positioned(
            right: -4,
            top: -4,
            child: Icon(Icons.circle, size: 8, color: color),
          ),
        ]),
      ),
    );
  }

  /// Width of the side columns (page bar on the right, close button on the left).
  static const double _pageBarSize = deckSideMargin;

  bool _hasPages(DeckLayout l) => l.pageIndex != null && (l.pageCount ?? 0) > 1;

  /// Page indicator with arrows on the right (▲ ● ○ ▼). No swipe on the grid: keys fire on
  /// touch-down, so a swipe would press whatever key it started on.
  Widget _pageBar(DeckLayout l) {
    final i = l.pageIndex!;
    final n = l.pageCount!;
    Widget arrow(IconData icon, bool enabled, bool next) => IconButton(
          onPressed: enabled
              ? () {
                  Haptics.tap(); // same feel as pressing a key
                  conn.navigate(next: next);
                }
              : null,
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
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        arrow(Icons.keyboard_arrow_up, true, false),
        ...dots,
        arrow(Icons.keyboard_arrow_down, true, true),
      ],
    );
  }

  /// Lays the grid out to fill the (landscape) screen, centred.
  Widget _grid(DeckLayout layout) {
    return LayoutBuilder(builder: (context, box) {
      final rows = layout.rows;
      final cols = layout.cols;
      // Size the keys as if the top/bottom system areas (home bar) were taken off, then centre
      // the grid on the full height: same key size, equal gaps above and below. The keys reach
      // at most half of the home-bar area, still clear of the bar itself.
      final insets = MediaQuery.paddingOf(context);
      final usable = Size(box.maxWidth, max(0.0, box.maxHeight - insets.top - insets.bottom));
      final (:size, :gap) = deckKeyGeometry(usable, rows, cols);

      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: _pageBarSize),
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
                          child: _key(layout, r * layout.cols + c, size),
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

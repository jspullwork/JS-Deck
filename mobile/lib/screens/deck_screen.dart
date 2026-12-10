import 'dart:math';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import '../main.dart';
import '../protocol/messages.dart';
import '../services/deck_connection.dart';
import '../widgets/deck_key.dart';

/// Full-screen button grid for the connected PC.
class DeckScreen extends StatefulWidget {
  const DeckScreen({super.key});

  @override
  State<DeckScreen> createState() => _DeckScreenState();
}

class _DeckScreenState extends State<DeckScreen> with WidgetsBindingObserver {
  DeckConnection get conn => services.connection;
  final Map<int, int> _errorTicks = {};
  bool _pairDialogOpen = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
    WakelockPlus.enable();
    conn.addListener(_onConn);
    conn.flashes.addListener(_onFlash);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _onConn();
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    conn.removeListener(_onConn);
    conn.flashes.removeListener(_onFlash);
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    WakelockPlus.disable();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) conn.onResume();
  }

  void _onConn() {
    if (conn.status == ConnStatus.needsPairing && !_pairDialogOpen) {
      _askPairCode();
    }
  }

  void _onFlash() {
    final f = conn.flashes.value;
    if (f == null) return;
    setState(() => _errorTicks[f.index] = (_errorTicks[f.index] ?? 0) + 1);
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
    return Scaffold(
      backgroundColor: Colors.black,
      body: SafeArea(
        child: ListenableBuilder(
          listenable: conn,
          builder: (context, _) {
            final layout = conn.layout;
            return Stack(
              children: [
                if (layout != null) Positioned.fill(child: _grid(layout)),
                Positioned(top: 4, left: 4, child: _topBar(layout)),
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

  /// Lays the grid out to fill the screen. In portrait a wide deck is transposed
  /// (columns become rows) so keys stay large, the way phones are usually held.
  Widget _grid(DeckLayout layout) {
    return LayoutBuilder(builder: (context, box) {
      const pad = 12.0;
      const topInset = 28.0; // room for the top bar
      final portrait = box.maxHeight > box.maxWidth;
      final transpose = portrait && layout.cols > layout.rows;
      final rows = transpose ? layout.cols : layout.rows;
      final cols = transpose ? layout.rows : layout.cols;
      final availW = box.maxWidth - pad * 2;
      final availH = box.maxHeight - pad * 2 - topInset;
      // gap = 10% of key size: size*cols + 0.1*size*(cols-1) = avail
      final size = min(availW / (cols + 0.1 * (cols - 1)), availH / (rows + 0.1 * (rows - 1)));
      final gap = size * 0.1;

      return Padding(
        padding: const EdgeInsets.only(top: topInset),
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
      size: size,
      errorTick: _errorTicks[index] ?? 0,
      onPress: () {
        if (layout.keys[index] != null) conn.press(index);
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

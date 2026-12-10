import 'package:material_ui/material_ui.dart';

import '../main.dart';
import '../protocol/messages.dart';
import '../services/deck_connection.dart';
import '../services/discovery.dart';
import '../services/storage.dart';
import 'deck_screen.dart';
import 'scan_screen.dart';

/// Lists paired PCs and PCs found on the network; entry point for QR / manual connection.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  bool _autoConnected = false;

  @override
  void initState() {
    super.initState();
    services.discovery.start();
    // Jump straight into the last used deck, like a hardware deck would.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final last = services.storage.lastServerId;
      final saved = last == null ? null : services.storage.server(last);
      if (saved != null && !_autoConnected) {
        _autoConnected = true;
        _openSaved(saved);
      }
    });
  }

  Future<void> _open(ConnectTarget target) async {
    services.connection.connect(target);
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const DeckScreen()));
    // Back from the deck: stop using the connection and refresh the lists.
    await services.connection.disconnect();
    await services.storage.setLastServerId(null);
    if (mounted) setState(() {});
  }

  void _openSaved(SavedServer s) => _open(ConnectTarget(serverId: s.serverId, name: s.name, hosts: s.hosts, port: s.port));

  void _openDiscovered(DiscoveredServer d) =>
      _open(ConnectTarget(serverId: d.serverId, name: d.name, hosts: d.hosts, port: d.port));

  Future<void> _scan() async {
    final result = await Navigator.of(context).push<PairingUri>(MaterialPageRoute(builder: (_) => const ScanScreen()));
    if (result == null) return;
    _open(ConnectTarget(
      serverId: result.serverId,
      name: result.name,
      hosts: result.hosts,
      port: result.port,
      pairCode: result.code,
    ));
  }

  Future<void> _manual() async {
    final controller = TextEditingController();
    final value = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('IP 주소로 연결'),
        content: TextField(
          controller: controller,
          autofocus: true,
          keyboardType: TextInputType.url,
          decoration: const InputDecoration(hintText: '192.168.0.10 또는 192.168.0.10:47800'),
          onSubmitted: (v) => Navigator.pop(ctx, v),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('취소')),
          FilledButton(onPressed: () => Navigator.pop(ctx, controller.text), child: const Text('연결')),
        ],
      ),
    );
    final text = value?.trim() ?? '';
    if (text.isEmpty) return;
    final idx = text.lastIndexOf(':');
    final hasPort = idx > 0 && !text.substring(0, idx).contains(':');
    final host = hasPort ? text.substring(0, idx) : text;
    final port = hasPort ? int.tryParse(text.substring(idx + 1)) ?? defaultPort : defaultPort;
    _open(ConnectTarget(name: host, hosts: [host], port: port));
  }

  static const _timeoutOptions = <(int, String)>[
    (-1, '항상 켜 두기'),
    (1, '1분 동안 안 쓰면 끄기'),
    (5, '5분 동안 안 쓰면 끄기'),
    (10, '10분 동안 안 쓰면 끄기'),
    (30, '30분 동안 안 쓰면 끄기'),
    (0, '폰 설정 따르기'),
  ];

  Future<void> _settings() async {
    final current = services.storage.screenTimeoutMinutes;
    final picked = await showDialog<int>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: const Text('버튼 화면 자동 꺼짐'),
        children: [
          const Padding(
            padding: EdgeInsets.fromLTRB(24, 0, 24, 8),
            child: Text(
              '정한 시간 동안 아무것도 누르지 않으면 화면을 검게 끄고, 폰 설정대로 화면이 꺼지게 합니다. 검은 화면을 한 번 누르면 다시 켜집니다.',
              style: TextStyle(fontSize: 13),
            ),
          ),
          for (final (value, label) in _timeoutOptions)
            SimpleDialogOption(
              onPressed: () => Navigator.pop(ctx, value),
              child: Row(children: [
                Icon(value == current ? Icons.radio_button_checked : Icons.radio_button_unchecked, size: 20),
                const SizedBox(width: 12),
                Text(label),
              ]),
            ),
        ],
      ),
    );
    if (picked != null) await services.storage.setScreenTimeoutMinutes(picked);
  }

  Future<void> _forget(SavedServer s) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('${s.name} 삭제'),
        content: const Text('이 PC와의 페어링 정보를 삭제할까요? 다시 연결하려면 페어링 코드가 필요합니다.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('취소')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('삭제')),
        ],
      ),
    );
    if (ok == true) {
      await services.storage.removeServer(s.serverId);
      setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('JS-Deck'),
        backgroundColor: Colors.transparent,
        actions: [
          IconButton(icon: const Icon(Icons.settings), tooltip: '설정', onPressed: _settings),
        ],
      ),
      body: ListenableBuilder(
        listenable: services.discovery,
        builder: (context, _) {
          final saved = services.storage.servers;
          final savedIds = saved.map((s) => s.serverId).toSet();
          final found = services.discovery.servers.where((d) => !savedIds.contains(d.serverId)).toList();
          final online = services.discovery.servers.map((d) => d.serverId).toSet();
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Row(children: [
                Expanded(
                  child: FilledButton.icon(
                    onPressed: _scan,
                    icon: const Icon(Icons.qr_code_scanner),
                    label: const Text('QR 코드 스캔'),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: _manual,
                    icon: const Icon(Icons.edit),
                    label: const Text('IP 직접 입력'),
                  ),
                ),
              ]),
              const SizedBox(height: 24),
              if (saved.isNotEmpty) ...[
                _sectionTitle(context, '내 PC'),
                for (final s in saved)
                  Card(
                    child: ListTile(
                      leading: Icon(Icons.computer, color: online.contains(s.serverId) ? Colors.greenAccent : null),
                      title: Text(s.name),
                      subtitle: Text(online.contains(s.serverId) ? '네트워크에서 발견됨' : s.hosts.join(', ')),
                      trailing: IconButton(icon: const Icon(Icons.delete_outline), onPressed: () => _forget(s)),
                      onTap: () => _openSaved(s),
                    ),
                  ),
                const SizedBox(height: 16),
              ],
              Row(children: [
                Expanded(child: _sectionTitle(context, '같은 네트워크의 PC')),
                if (services.discovery.running)
                  const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
              ]),
              if (found.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: Text(
                    services.discovery.error != null
                        ? '검색 오류: ${services.discovery.error}'
                        : 'PC에서 JS-Deck을 실행하고 같은 Wi-Fi에 연결하세요.\n찾지 못하면 QR 코드 스캔이나 IP 직접 입력을 사용하세요.',
                    style: TextStyle(color: Theme.of(context).hintColor),
                  ),
                ),
              for (final d in found)
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.wifi),
                    title: Text(d.name),
                    subtitle: Text('${d.hosts.first}:${d.port}'),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => _openDiscovered(d),
                  ),
                ),
            ],
          );
        },
      ),
    );
  }

  Widget _sectionTitle(BuildContext context, String text) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Text(text, style: Theme.of(context).textTheme.titleSmall?.copyWith(color: Theme.of(context).hintColor)),
      );
}

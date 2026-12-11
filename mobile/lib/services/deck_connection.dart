import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/foundation.dart';

import '../protocol/messages.dart';
import 'image_store.dart';
import 'storage.dart';

enum ConnStatus {
  /// Not connected and not trying.
  idle,
  connecting,
  /// Connected but this phone is not paired yet — ask for the 6-digit code.
  needsPairing,
  connected,
  /// Lost the connection; retrying automatically.
  reconnecting,
  /// The PC removed this phone. Must pair again.
  revoked,
  /// Fatal error (e.g. protocol mismatch). See [ConnStatus.error] message.
  failed,
}

/// Where to connect. Built from a saved server, a discovered server, a QR code or a typed IP.
class ConnectTarget {
  final String? serverId; // null for a typed IP until the server tells us
  final String name;
  final List<String> hosts;
  final int port;
  final String? pairCode; // from the QR code

  const ConnectTarget({this.serverId, required this.name, required this.hosts, required this.port, this.pairCode});
}

/// Result of a key press on the PC, so the UI can show a check mark or flash the key red.
class KeyFlash {
  final int index;
  final bool ok;
  final String? error;
  final DateTime at = DateTime.now();
  KeyFlash(this.index, {required this.ok, this.error});
}

/// Owns the WebSocket to one PC: handshake, pairing, layout updates, presses and auto-reconnect.
class DeckConnection extends ChangeNotifier {
  DeckConnection(this._storage, {this.hostResolver});

  final Storage _storage;

  /// Returns fresh addresses for a server id (from mDNS), used when the PC's IP changed.
  final List<String> Function(String serverId)? hostResolver;

  ConnStatus status = ConnStatus.idle;
  String? message; // human readable detail for failed / pairing errors
  DeckLayout? layout;
  ConnectTarget? target;
  String? serverName;
  final ValueNotifier<KeyFlash?> flashes = ValueNotifier(null);

  /// Decoded key pictures, reused across pages.
  final ImageStore images = ImageStore();

  /// Deck screen timeout chosen on the PC (see Storage.screenTimeoutMinutes). Remembered,
  /// so it also applies while the PC is unreachable.
  late final ValueNotifier<int> screenTimeout = ValueNotifier(_storage.screenTimeoutMinutes);

  WebSocket? _ws;
  StreamSubscription? _sub;
  Timer? _retryTimer;
  int _attempt = 0;
  bool _userClosed = false;
  int _generation = 0; // invalidates callbacks from old sockets
  String? _connectedHost;
  String? _pendingPairCode;
  bool _sentToken = false;
  static String? _deviceName;

  bool get isActive => status != ConnStatus.idle;

  Future<void> connect(ConnectTarget t) async {
    await disconnect();
    // Pictures are kept across reconnects to the same PC; another PC sends its own.
    if (target?.serverId == null || target?.serverId != t.serverId) images.clear();
    target = t;
    serverName = t.name;
    _userClosed = false;
    _attempt = 0;
    _pendingPairCode = t.pairCode;
    layout = null;
    message = null;
    await _open(initial: true);
  }

  /// The app went to the background / the screen turned off: close the socket (no live key
  /// updates, no pings, no retries draining the battery) but keep the target. [onResume]
  /// connects again.
  Future<void> suspend() async {
    if (_userClosed || target == null || _suspended) return;
    _suspended = true;
    _retryTimer?.cancel();
    _generation++;
    await _sub?.cancel();
    _sub = null;
    final ws = _ws;
    _ws = null;
    if (ws != null) {
      try {
        await ws.close();
      } catch (_) {}
    }
    _set(ConnStatus.reconnecting);
  }

  bool _suspended = false;

  Future<void> disconnect() async {
    _suspended = false;
    _userClosed = true;
    _retryTimer?.cancel();
    _generation++;
    await _sub?.cancel();
    _sub = null;
    final ws = _ws;
    _ws = null;
    if (ws != null) {
      try {
        await ws.close();
      } catch (_) {}
    }
    _set(ConnStatus.idle);
  }

  /// Call when the app comes back to the foreground: sockets are often dead after iOS suspends us.
  void onResume() {
    if (_userClosed || target == null) return;
    if (_suspended) {
      _suspended = false;
      _retryTimer?.cancel();
      _attempt = 0;
      _open();
      return;
    }
    if (status == ConnStatus.reconnecting || status == ConnStatus.failed) {
      _retryTimer?.cancel();
      _attempt = 0;
      _open();
    } else if (status == ConnStatus.connected) {
      _send({'type': 'ping', 't': DateTime.now().millisecondsSinceEpoch});
    }
  }

  void pair(String code) {
    message = null;
    _send({'type': 'pair', 'code': code.trim()});
  }

  void press(int index, {bool long = false}) {
    final l = layout;
    if (l == null || status != ConnStatus.connected) return;
    _send({'type': 'press', 'pageId': l.pageId, 'index': index, if (long) 'long': true});
  }

  /// Flip to the next / previous top-level page.
  void navigate({required bool next}) {
    if (status != ConnStatus.connected) return;
    _send({'type': 'navigate', 'dir': next ? 'next' : 'prev'});
  }

  // ---------------------------------------------------------------------------

  List<String> _hostsToTry() {
    final t = target!;
    final hosts = <String>[
      ?_connectedHost,
      if (t.serverId != null && hostResolver != null) ...hostResolver!(t.serverId!),
      ...t.hosts,
    ];
    return hosts.toSet().toList();
  }

  Future<void> _open({bool initial = false}) async {
    final gen = ++_generation;
    _set(initial ? ConnStatus.connecting : ConnStatus.reconnecting);
    final t = target!;
    WebSocket? ws;
    Object? lastError;
    for (final host in _hostsToTry()) {
      try {
        ws = await WebSocket.connect('ws://${_hostForUri(host)}:${t.port}').timeout(const Duration(seconds: 3));
        _connectedHost = host;
        break;
      } catch (e) {
        lastError = e;
      }
    }
    if (gen != _generation) {
      ws?.close();
      return;
    }
    if (ws == null) {
      message = _friendlyError(lastError);
      _scheduleRetry();
      return;
    }
    ws.pingInterval = const Duration(seconds: 10);
    _ws = ws;
    _sub = ws.listen(
      (data) {
        if (gen == _generation && data is String) _onMessage(data);
      },
      onDone: () {
        if (gen == _generation) _onClosed(ws!.closeCode);
      },
      onError: (_) {
        if (gen == _generation) _onClosed(null);
      },
      cancelOnError: true,
    );

    final saved = t.serverId != null ? _storage.server(t.serverId!) : null;
    _sentToken = false;
    await _sendHello(saved?.token);
  }

  Future<void> _sendHello(String? token) async {
    if (token != null) _sentToken = true;
    _send({
      'type': 'hello',
      'v': protocolVersion,
      'deviceId': _storage.deviceId,
      'deviceName': await _getDeviceName(),
      'platform': Platform.operatingSystem,
      'token': ?token,
      // Pictures by id: sent once, not with every page (makes page switches fast).
      'caps': ['images'],
      // Pictures kept from the last connection to this PC: no need to send them again
      // (reconnecting after the screen was off is then almost instant).
      if (images.ids.isNotEmpty) 'have': images.ids,
    });
  }

  void _onMessage(String data) {
    final Map<String, dynamic> m;
    try {
      m = jsonDecode(data) as Map<String, dynamic>;
    } catch (_) {
      return;
    }
    switch (m['type']) {
      case 'welcome':
        _onWelcome(m);
      case 'paired':
        _onPaired(m['token'] as String);
      case 'pairFailed':
        message = switch (m['reason']) {
          'expired' => '코드가 만료되었습니다. PC에 표시된 새 코드를 입력하세요.',
          'tooManyAttempts' => '시도 횟수를 초과했습니다. 잠시 후 다시 시도하세요.',
          'locked' => '잘못된 코드가 여러 번 입력되어 잠시 페어링이 막혔습니다. PC 화면의 새 코드로 잠시 후 다시 시도하세요.',
          'closed' => 'PC에서 JS-Deck 창을 열어 둔 상태에서 페어링하세요.',
          _ => '코드가 올바르지 않습니다.',
        };
        _set(ConnStatus.needsPairing);
      case 'layout':
        layout = DeckLayout.fromJson(m);
        _attempt = 0;
        _set(ConnStatus.connected);
      case 'images':
        final imgs = m['images'];
        if (imgs is Map) {
          imgs.forEach((id, url) {
            if (id is String && url is String) images.put(id, url);
          });
          notifyListeners();
        }
      case 'keys':
        final l = layout;
        if (l != null && m['pageId'] == l.pageId) {
          layout = l.withKeys([
            for (final k in (m['keys'] as List? ?? const [])) WireKey.fromJson(k as Map<String, dynamic>),
          ]);
          notifyListeners();
        }
      case 'settings':
        final t = (m['screenTimeoutMinutes'] as num?)?.toInt();
        if (t != null && t != screenTimeout.value) {
          screenTimeout.value = t;
          _storage.setScreenTimeoutMinutes(t);
        }
      case 'keyResult':
        // A result for another page (the key navigated away) would mark the wrong key.
        if (m['pageId'] == layout?.pageId) {
          flashes.value = KeyFlash((m['index'] as num).toInt(), ok: m['ok'] == true, error: m['error'] as String?);
        }
      case 'revoked':
        _onRevoked();
      case 'error':
        debugPrint('[jsdeck] server error: ${m['code']} ${m['message']}');
        if (m['code'] == 'version') {
          message = 'PC 앱과 모바일 앱의 버전이 맞지 않습니다. 둘 다 최신 버전으로 업데이트하세요.';
          _userClosed = true;
          _set(ConnStatus.failed);
        }
      case 'pong':
        break;
    }
  }

  void _onWelcome(Map<String, dynamic> m) {
    final serverId = m['serverId'] as String;
    final t = target!;
    serverName = m['serverName'] as String? ?? t.name;
    if (t.serverId != null && t.serverId != serverId) {
      // A different PC answered at this address (DHCP reassigned the IP).
      debugPrint('[jsdeck] expected server ${t.serverId}, got $serverId');
    }
    target = ConnectTarget(
      serverId: serverId,
      name: serverName!,
      hosts: t.hosts,
      port: t.port,
    );
    if (m['authed'] == true) {
      // Keep the saved addresses fresh; layout follows immediately.
      final saved = _storage.server(serverId);
      if (saved != null) {
        _storage.saveServer(saved.copyWith(name: serverName, hosts: _mergedHosts(saved.hosts), port: t.port));
      }
      _storage.setLastServerId(serverId);
      return;
    }
    // Typed-IP connections don't know the server id up front; if we were paired before, retry with the token.
    final saved = _storage.server(serverId);
    if (saved != null && !_sentToken) {
      _sendHello(saved.token);
      return;
    }
    final code = _pendingPairCode;
    _pendingPairCode = null;
    if (code != null) {
      pair(code);
    } else {
      _set(ConnStatus.needsPairing);
    }
  }

  Future<void> _onPaired(String token) async {
    final t = target!;
    await _storage.saveServer(SavedServer(
      serverId: t.serverId!,
      name: serverName ?? t.name,
      hosts: _mergedHosts(t.hosts),
      port: t.port,
      token: token,
    ));
    await _storage.setLastServerId(t.serverId);
    // Status becomes connected when the layout arrives.
  }

  List<String> _mergedHosts(List<String> hosts) => <String>{?_connectedHost, ...hosts}.take(4).toList();

  Future<void> _onRevoked() async {
    final id = target?.serverId;
    if (id != null) await _storage.removeServer(id);
    _userClosed = true;
    _generation++;
    _ws?.close();
    layout = null;
    message = 'PC에서 이 기기의 등록이 해제되었습니다. 다시 페어링하세요.';
    _set(ConnStatus.revoked);
  }

  void _onClosed(int? code) {
    _sub = null;
    _ws = null;
    if (_userClosed) return;
    if (code == 4005) {
      // Another connection from this same device replaced us; don't fight over it.
      message = '다른 연결이 이 기기를 대신 사용 중입니다.';
      _set(ConnStatus.failed);
      return;
    }
    if (code == 4001) {
      _onRevoked();
      return;
    }
    if (status == ConnStatus.needsPairing && code == 4004) {
      message = '시도 횟수를 초과했습니다. 잠시 후 다시 시도하세요.';
    }
    _scheduleRetry();
  }

  void _scheduleRetry() {
    if (_userClosed || _suspended) return;
    _retryTimer?.cancel();
    final delay = Duration(milliseconds: min(10000, 500 * pow(2, _attempt).toInt()));
    _attempt++;
    _set(ConnStatus.reconnecting);
    _retryTimer = Timer(delay, () => _open());
  }

  void _send(Map<String, dynamic> msg) {
    try {
      _ws?.add(jsonEncode(msg));
    } catch (_) {}
  }

  void _set(ConnStatus s) {
    status = s;
    notifyListeners();
  }

  static String _hostForUri(String host) => host.contains(':') ? '[$host]' : host;

  static String _friendlyError(Object? e) {
    if (e is TimeoutException) return 'PC에 연결할 수 없습니다. 같은 Wi-Fi인지, PC 앱이 실행 중인지 확인하세요.';
    if (e is SocketException) return 'PC에 연결할 수 없습니다 (${e.osError?.message ?? e.message}).';
    return 'PC에 연결할 수 없습니다.';
  }

  static Future<String> _getDeviceName() async {
    if (_deviceName != null) return _deviceName!;
    try {
      final info = DeviceInfoPlugin();
      if (Platform.isIOS) {
        final i = await info.iosInfo;
        _deviceName = i.name;
      } else if (Platform.isAndroid) {
        final a = await info.androidInfo;
        _deviceName = '${a.manufacturer} ${a.model}';
      }
    } catch (_) {}
    return _deviceName ??= Platform.localHostname;
  }

  @override
  void dispose() {
    disconnect();
    flashes.dispose();
    screenTimeout.dispose();
    super.dispose();
  }
}

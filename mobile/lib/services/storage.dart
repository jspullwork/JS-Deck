import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';

/// A PC this phone has paired with.
class SavedServer {
  final String serverId;
  final String name;
  final List<String> hosts;
  final int port;
  final String token;

  const SavedServer({
    required this.serverId,
    required this.name,
    required this.hosts,
    required this.port,
    required this.token,
  });

  SavedServer copyWith({String? name, List<String>? hosts, int? port, String? token}) => SavedServer(
        serverId: serverId,
        name: name ?? this.name,
        hosts: hosts ?? this.hosts,
        port: port ?? this.port,
        token: token ?? this.token,
      );

  Map<String, dynamic> toJson() => {
        'serverId': serverId,
        'name': name,
        'hosts': hosts,
        'port': port,
        'token': token,
      };

  factory SavedServer.fromJson(Map<String, dynamic> j) => SavedServer(
        serverId: j['serverId'] as String,
        name: j['name'] as String,
        hosts: (j['hosts'] as List).cast<String>(),
        port: (j['port'] as num).toInt(),
        token: j['token'] as String,
      );
}

/// Persists the device id and paired servers.
/// TODO(security): move tokens to the Keychain / Keystore (flutter_secure_storage).
class Storage {
  static const _kDeviceId = 'deviceId';
  static const _kServers = 'servers';
  static const _kLast = 'lastServerId';

  final SharedPreferences _prefs;
  Storage._(this._prefs);

  static Future<Storage> open() async => Storage._(await SharedPreferences.getInstance());

  String get deviceId {
    var id = _prefs.getString(_kDeviceId);
    if (id == null) {
      id = const Uuid().v4();
      _prefs.setString(_kDeviceId, id);
    }
    return id;
  }

  List<SavedServer> get servers {
    final raw = _prefs.getString(_kServers);
    if (raw == null) return [];
    try {
      return (jsonDecode(raw) as List).map((e) => SavedServer.fromJson(e as Map<String, dynamic>)).toList();
    } catch (_) {
      return [];
    }
  }

  SavedServer? server(String serverId) {
    for (final s in servers) {
      if (s.serverId == serverId) return s;
    }
    return null;
  }

  Future<void> saveServer(SavedServer server) async {
    final list = servers.where((s) => s.serverId != server.serverId).toList()..insert(0, server);
    await _prefs.setString(_kServers, jsonEncode(list.map((s) => s.toJson()).toList()));
  }

  Future<void> removeServer(String serverId) async {
    final list = servers.where((s) => s.serverId != serverId).toList();
    await _prefs.setString(_kServers, jsonEncode(list.map((s) => s.toJson()).toList()));
    if (lastServerId == serverId) await _prefs.remove(_kLast);
  }

  /// Deck screen timeout in minutes: -1 = always on, 0 = follow the phone's own setting,
  /// N = keep the screen on, then go dark after N idle minutes. Default 5.
  static const _kScreenTimeout = 'screenTimeoutMinutes';
  int get screenTimeoutMinutes => _prefs.getInt(_kScreenTimeout) ?? 5;
  Future<void> setScreenTimeoutMinutes(int minutes) => _prefs.setInt(_kScreenTimeout, minutes);

  String? get lastServerId => _prefs.getString(_kLast);
  Future<void> setLastServerId(String? id) =>
      id == null ? _prefs.remove(_kLast) : _prefs.setString(_kLast, id);
}

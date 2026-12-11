import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:nsd/nsd.dart' as nsd;

import '../protocol/messages.dart';

class DiscoveredServer {
  final String serverId;
  final String name;
  final List<String> hosts;
  final int port;

  const DiscoveredServer({required this.serverId, required this.name, required this.hosts, required this.port});
}

/// Finds JS-Deck PCs on the local network via mDNS / Bonjour (_jsdeck._tcp).
class DiscoveryService extends ChangeNotifier {
  nsd.Discovery? _discovery;
  List<DiscoveredServer> _servers = const [];
  bool _running = false;
  String? error;

  List<DiscoveredServer> get servers => _servers;
  bool get running => _running;

  DiscoveredServer? byId(String serverId) {
    for (final s in _servers) {
      if (s.serverId == serverId) return s;
    }
    return null;
  }

  Future<void> start() async {
    if (_running) return;
    _running = true;
    error = null;
    notifyListeners();
    try {
      final d = await nsd.startDiscovery(serviceType, ipLookupType: nsd.IpLookupType.v4);
      _discovery = d;
      d.addListener(_onChange);
      _onChange();
    } catch (e) {
      error = '$e';
      _running = false;
      notifyListeners();
    }
  }

  Future<void> stop() async {
    if (!_running && _discovery == null) return;
    final d = _discovery;
    _discovery = null;
    _running = false;
    if (d != null) {
      d.removeListener(_onChange);
      try {
        await nsd.stopDiscovery(d);
      } catch (_) {}
    }
    notifyListeners();
  }

  void _onChange() {
    final d = _discovery;
    if (d == null) return;
    final out = <DiscoveredServer>[];
    for (final s in d.services) {
      final port = s.port;
      if (port == null) continue;
      final hosts = <String>[
        ...?s.addresses?.where((a) => a.type == InternetAddressType.IPv4).map((a) => a.address),
        if (s.host != null) s.host!,
      ];
      if (hosts.isEmpty) continue;
      final idBytes = s.txt?['id'];
      final id = idBytes != null ? utf8.decode(idBytes, allowMalformed: true) : (s.name ?? hosts.first);
      var name = s.name ?? hosts.first;
      name = name.replaceAll(RegExp(r'\s*\(JS-Deck\)$'), '');
      out.add(DiscoveredServer(serverId: id, name: name, hosts: hosts.toSet().toList(), port: port));
    }
    _servers = out;
    notifyListeners();
  }

  @override
  void dispose() {
    stop();
    super.dispose();
  }
}

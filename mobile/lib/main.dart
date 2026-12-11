import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import 'screens/home_screen.dart';
import 'services/deck_connection.dart';
import 'services/discovery.dart';
import 'services/storage.dart';

/// App-wide services. Kept deliberately simple (no DI framework).
class Services {
  final Storage storage;
  final DiscoveryService discovery;
  late final DeckConnection connection;

  Services(this.storage, this.discovery) {
    connection = DeckConnection(
      storage,
      hostResolver: (id) => discovery.byId(id)?.hosts ?? const [],
    );
  }
}

late final Services services;

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Landscape only; left/right follow the device (and the user's rotation lock).
  await SystemChrome.setPreferredOrientations([DeviceOrientation.landscapeLeft, DeviceOrientation.landscapeRight]);
  services = Services(await Storage.open(), DiscoveryService());
  runApp(const JsDeckApp());
}

class JsDeckApp extends StatelessWidget {
  const JsDeckApp({super.key});

  @override
  Widget build(BuildContext context) {
    final scheme = ColorScheme.fromSeed(seedColor: const Color(0xFF2D6CDF), brightness: Brightness.dark);
    return MaterialApp(
      title: 'JS-Deck',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: scheme,
        scaffoldBackgroundColor: const Color(0xFF15171C),
        useMaterial3: true,
      ),
      home: const HomeScreen(),
    );
  }
}

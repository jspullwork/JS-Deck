import 'package:material_ui/material_ui.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../protocol/messages.dart';

/// Scans the pairing QR code shown in the PC app and pops with a [PairingUri].
class ScanScreen extends StatefulWidget {
  const ScanScreen({super.key});

  @override
  State<ScanScreen> createState() => _ScanScreenState();
}

class _ScanScreenState extends State<ScanScreen> {
  final _controller = MobileScannerController(formats: const [BarcodeFormat.qrCode]);
  bool _done = false;
  String? _hint;

  void _onDetect(BarcodeCapture capture) {
    if (_done) return;
    for (final b in capture.barcodes) {
      final raw = b.rawValue;
      if (raw == null) continue;
      final parsed = PairingUri.tryParse(raw);
      if (parsed != null) {
        _done = true;
        Navigator.of(context).pop(parsed);
        return;
      }
      setState(() => _hint = 'JS-Deck QR 코드가 아닙니다');
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('QR 코드 스캔')),
      body: Stack(
        fit: StackFit.expand,
        children: [
          MobileScanner(controller: _controller, onDetect: _onDetect),
          Center(
            // Frame fits small phones in landscape as well as tablets.
            child: Container(
              width: (MediaQuery.sizeOf(context).shortestSide * 0.55).clamp(160.0, 320.0),
              height: (MediaQuery.sizeOf(context).shortestSide * 0.55).clamp(160.0, 320.0),
              decoration: BoxDecoration(
                border: Border.all(color: Colors.white70, width: 2),
                borderRadius: BorderRadius.circular(16),
              ),
            ),
          ),
          Positioned(
            left: 24,
            right: 24,
            bottom: 16,
            child: Text(
              _hint ?? 'PC의 JS-Deck 창에 표시된 QR 코드를 비춰주세요',
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white, fontSize: 16, shadows: [Shadow(blurRadius: 6)]),
            ),
          ),
        ],
      ),
    );
  }
}

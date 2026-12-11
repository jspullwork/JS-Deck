// JS-Deck wire protocol v1. Mirrors desktop/src/core/protocol.ts — keep them in sync.
import 'dart:convert';
import 'dart:typed_data';

const int protocolVersion = 1;
const String serviceType = '_jsdeck._tcp';
const int defaultPort = 47800;

/// Hold time that turns a press into a long press (keys with a long action only).
const Duration longPressDuration = Duration(milliseconds: 500);
/// Hold time before a repeating key starts repeating.
const Duration repeatDelay = Duration(milliseconds: 400);

/// A key as rendered on the phone. Actions themselves stay on the PC.
class WireKey {
  final int index;
  final String? title;
  final String? icon;
  final String? image; // data: URL (older PCs, or phones without the 'images' capability)
  /// Picture by id; the picture itself arrives once in an 'images' message (see ImageStore).
  final String? imageId;
  final String? color; // #RRGGBB
  final String? textColor;
  final String kind; // action type of the current state
  final String titlePosition; // top | middle | bottom | hidden
  final String titleSize; // small | medium | large
  /// The key has a long-press action: wait before sending a press.
  final bool hasLong;
  /// Repeat the press every this many ms while held (volume keys etc.).
  final int? repeatMs;
  /// Toggle key in its second state (null = not a toggle key).
  final bool? toggled;
  /// Live keys: 0..1 fill of a bar along the bottom (usage meters, timer remaining).
  final double? progress;
  /// Stopwatch: drawn locally to the hundredth from this state (see DeckKey).
  final ({bool running, int elapsedMs})? stopwatch;
  /// System usage key: rows of label + percentage (null value = not known yet).
  final List<({String label, double? value})>? meters;

  const WireKey({
    required this.index,
    this.title,
    this.icon,
    this.image,
    this.imageId,
    this.color,
    this.textColor,
    required this.kind,
    this.titlePosition = 'bottom',
    this.titleSize = 'medium',
    this.hasLong = false,
    this.repeatMs,
    this.toggled,
    this.progress,
    this.meters,
    this.stopwatch,
  });

  factory WireKey.fromJson(Map<String, dynamic> j) => WireKey(
        index: (j['index'] as num).toInt(),
        title: j['title'] as String?,
        icon: j['icon'] as String?,
        image: j['image'] as String?,
        imageId: j['imageId'] as String?,
        color: j['color'] as String?,
        textColor: j['textColor'] as String?,
        kind: (j['kind'] as String?) ?? 'none',
        titlePosition: (j['titlePosition'] as String?) ?? 'bottom',
        titleSize: (j['titleSize'] as String?) ?? 'medium',
        hasLong: (j['hasLong'] as bool?) ?? false,
        repeatMs: (j['repeatMs'] as num?)?.toInt(),
        toggled: j['toggled'] as bool?,
        progress: (j['progress'] as num?)?.toDouble(),
        meters: (j['meters'] as List?)
            ?.map((m) => (label: (m['label'] as String?) ?? '', value: (m['value'] as num?)?.toDouble()))
            .toList(),
        stopwatch: j['stopwatch'] == null
            ? null
            : (
                running: (j['stopwatch']['running'] as bool?) ?? false,
                elapsedMs: (j['stopwatch']['elapsedMs'] as num?)?.toInt() ?? 0,
              ),
      );

  /// Navigation keys change the page; a success check mark would land on the next page.
  bool get isNavigation => kind == 'page' || kind == 'back' || kind == 'pageNext' || kind == 'pagePrev';

  /// Decodes the image data URL, or null.
  Uint8List? imageBytes() {
    final img = image;
    if (img == null || !img.startsWith('data:')) return null;
    final comma = img.indexOf(',');
    if (comma < 0) return null;
    try {
      return base64Decode(img.substring(comma + 1));
    } catch (_) {
      return null;
    }
  }
}

class DeckLayout {
  final String pageId;
  final String pageName;
  final int rows;
  final int cols;
  final bool canGoBack;
  /// Position among top-level pages; null inside a folder.
  final int? pageIndex;
  final int? pageCount;
  final Map<int, WireKey> keys;
  /// Background picture behind the keys: by id (see ImageStore) or inline data URL.
  final String? backgroundImageId;
  final String? backgroundImage;
  /// 0..0.9 black overlay on the background.
  final double backgroundDim;

  const DeckLayout({
    required this.pageId,
    required this.pageName,
    required this.rows,
    required this.cols,
    required this.canGoBack,
    this.pageIndex,
    this.pageCount,
    required this.keys,
    this.backgroundImageId,
    this.backgroundImage,
    this.backgroundDim = 0,
  });

  /// Applies a partial `keys` update (live keys) to this page.
  DeckLayout withKeys(List<WireKey> updated) => DeckLayout(
        pageId: pageId,
        pageName: pageName,
        rows: rows,
        cols: cols,
        canGoBack: canGoBack,
        pageIndex: pageIndex,
        pageCount: pageCount,
        keys: {...keys, for (final k in updated) k.index: k},
        backgroundImageId: backgroundImageId,
        backgroundImage: backgroundImage,
        backgroundDim: backgroundDim,
      );

  factory DeckLayout.fromJson(Map<String, dynamic> j) {
    final keys = <int, WireKey>{};
    for (final k in (j['keys'] as List? ?? const [])) {
      final key = WireKey.fromJson(k as Map<String, dynamic>);
      keys[key.index] = key;
    }
    return DeckLayout(
      pageId: j['pageId'] as String,
      pageName: (j['pageName'] as String?) ?? '',
      rows: (j['rows'] as num).toInt(),
      cols: (j['cols'] as num).toInt(),
      canGoBack: (j['canGoBack'] as bool?) ?? false,
      pageIndex: (j['pageIndex'] as num?)?.toInt(),
      pageCount: (j['pageCount'] as num?)?.toInt(),
      keys: keys,
      backgroundImageId: (j['background'] as Map?)?['imageId'] as String?,
      backgroundImage: (j['background'] as Map?)?['image'] as String?,
      backgroundDim: ((j['background'] as Map?)?['dim'] as num?)?.toDouble() ?? 0,
    );
  }
}

/// Contents of the pairing QR code shown on the PC:
/// `jsdeck://pair?h=192.168.0.5,10.0.0.2&p=47800&id=<serverId>&n=<name>&c=<code>`
class PairingUri {
  final List<String> hosts;
  final int port;
  final String serverId;
  final String name;
  final String code;

  const PairingUri({
    required this.hosts,
    required this.port,
    required this.serverId,
    required this.name,
    required this.code,
  });

  static PairingUri? tryParse(String raw) {
    final uri = Uri.tryParse(raw.trim());
    if (uri == null || uri.scheme != 'jsdeck' || uri.host != 'pair') return null;
    final q = uri.queryParameters;
    final hosts = (q['h'] ?? '').split(',').map((s) => s.trim()).where((s) => s.isNotEmpty).toList();
    final port = int.tryParse(q['p'] ?? '');
    final id = q['id'];
    final code = q['c'];
    if (hosts.isEmpty || port == null || id == null || code == null) return null;
    return PairingUri(hosts: hosts, port: port, serverId: id, name: q['n'] ?? 'PC', code: code);
  }
}

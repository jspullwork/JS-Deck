import 'dart:convert';
import 'dart:typed_data';

import 'package:material_ui/material_ui.dart';

/// Decodes a `data:` URL into bytes, or null.
Uint8List? decodeDataUrl(String? dataUrl) {
  if (dataUrl == null || !dataUrl.startsWith('data:')) return null;
  final comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  try {
    return base64Decode(dataUrl.substring(comma + 1));
  } catch (_) {
    return null;
  }
}

/// Key pictures received from the PC, by id. Each picture arrives once per connection and is
/// kept as one [MemoryImage] instance, so Flutter decodes it once and every page that shows it
/// (and every later visit) draws straight from the image cache — page switches stay instant.
class ImageStore {
  final Map<String, MemoryImage> _images = {};

  MemoryImage? get(String id) => _images[id];

  /// Ids of the pictures held, to tell the PC on reconnect (it then sends only new ones).
  List<String> get ids => _images.keys.take(2000).toList();

  /// Forget every picture (another PC: its pictures would only take memory).
  void clear() => _images.clear();

  void put(String id, String dataUrl) {
    if (_images.containsKey(id)) return;
    final bytes = decodeDataUrl(dataUrl);
    if (bytes == null) return;
    final image = MemoryImage(bytes);
    _images[id] = image;
    // Start decoding right away (in the background), not when the page is opened.
    image.resolve(ImageConfiguration.empty);
  }
}

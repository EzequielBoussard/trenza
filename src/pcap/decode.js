import { t } from '../i18n.js';

const PCAP_MAGICS = {
  0xa1b2c3d4: { littleEndian: false, precision: 1e6 },
  0xd4c3b2a1: { littleEndian: true, precision: 1e6 },
  0xa1b23c4d: { littleEndian: false, precision: 1e9 },
  0x4d3cb2a1: { littleEndian: true, precision: 1e9 },
};

const PCAPNG_SECTION_HEADER = 0x0a0d0d0a;
const PCAPNG_INTERFACE_DESCRIPTION = 0x00000001;
const PCAPNG_SIMPLE_PACKET = 0x00000003;
const PCAPNG_ENHANCED_PACKET = 0x00000006;

// Lo mínimo que mide cada bloque sin datos ni opciones.
const PCAPNG_MIN_LENGTH = new Map([
  [PCAPNG_SECTION_HEADER, 28],
  [PCAPNG_INTERFACE_DESCRIPTION, 20],
  [PCAPNG_SIMPLE_PACKET, 16],
  [PCAPNG_ENHANCED_PACKET, 32],
]);

function readPcap(view, bytes, { littleEndian: little, precision }) {
  // Los 16 bits de arriba dicen si cada trama trae al final su control de errores.
  const linkType = view.getUint32(20, little) & 0xffff;

  const packets = [];
  let offset = 24;
  while (offset + 16 <= bytes.length) {
    const seconds = view.getUint32(offset, little);
    const fraction = view.getUint32(offset + 4, little);
    const capturedLength = view.getUint32(offset + 8, little);
    const originalLength = view.getUint32(offset + 12, little);
    offset += 16;
    if (capturedLength > bytes.length - offset) break;

    packets.push({
      index: packets.length + 1,
      timestamp: seconds + fraction / precision,
      originalLength,
      linkType,
      bytes: bytes.subarray(offset, offset + capturedLength),
    });
    offset += capturedLength;
  }

  // Bytes sobrantes al final: la captura está truncada.
  return { container: 'pcap', linkType, packets, truncated: bytes.length - offset };
}

function readOptionTimestampResolution(view, bytes, start, end, little) {
  let offset = start;
  while (offset + 4 <= end) {
    const code = view.getUint16(offset, little);
    const length = view.getUint16(offset + 2, little);
    if (code === 0) break;
    if (code === 9 && length >= 1) return bytes[offset + 4];
    offset += 4 + length + ((4 - (length % 4)) % 4);
  }
  return 6;
}

function readPcapng(view, bytes) {
  let little = view.getUint32(8, false) !== 0x1a2b3c4d;
  let interfaces = [];
  let firstLinkType = null;
  const packets = [];
  let offset = 0;

  while (offset + 12 <= bytes.length) {
    const blockType = view.getUint32(offset, little);

    // Cada sección de un pcapng reinicia las interfaces y puede cambiar el orden de bytes.
    if (blockType === PCAPNG_SECTION_HEADER) {
      little = view.getUint32(offset + 8, false) !== 0x1a2b3c4d;
      interfaces = [];
    }

    const blockLength = view.getUint32(offset + 4, little);
    if (blockLength < (PCAPNG_MIN_LENGTH.get(blockType) ?? 12) || offset + blockLength > bytes.length) break;
    const body = offset + 8;

    if (blockType === PCAPNG_INTERFACE_DESCRIPTION) {
      if (firstLinkType === null) firstLinkType = view.getUint16(body, little);
      interfaces.push({
        linkType: view.getUint16(body, little),
        resolution: readOptionTimestampResolution(view, bytes, body + 8, offset + blockLength - 4, little),
      });
    } else if (blockType === PCAPNG_ENHANCED_PACKET) {
      const interfaceId = view.getUint32(body, little);
      const high = view.getUint32(body + 4, little);
      const low = view.getUint32(body + 8, little);
      const capturedLength = view.getUint32(body + 12, little);
      const originalLength = view.getUint32(body + 16, little);
      // Si no, el paquete mostraría como propios los bytes de los bloques que siguen.
      if (capturedLength > blockLength - 32) break;
      const descriptor = interfaces[interfaceId] || { linkType: 1, resolution: 6 };
      const divisor = descriptor.resolution & 0x80
        ? 2 ** (descriptor.resolution & 0x7f)
        : 10 ** descriptor.resolution;

      packets.push({
        index: packets.length + 1,
        timestamp: (high * 2 ** 32 + low) / divisor,
        originalLength,
        linkType: descriptor.linkType,
        bytes: bytes.subarray(body + 20, body + 20 + capturedLength),
      });
    } else if (blockType === PCAPNG_SIMPLE_PACKET) {
      const originalLength = view.getUint32(body, little);
      const descriptor = interfaces[0] || { linkType: 1 };
      const capturedLength = Math.min(originalLength, blockLength - 16);
      packets.push({
        index: packets.length + 1,
        timestamp: 0,
        originalLength,
        linkType: descriptor.linkType,
        bytes: bytes.subarray(body + 4, body + 4 + capturedLength),
      });
    }

    offset += blockLength;
  }

  return {
    container: 'pcapng',
    linkType: firstLinkType ?? 1,
    packets,
    truncated: bytes.length - offset,
  };
}

export function isCapture(bytes) {
  if (bytes.length < 4) return false;
  const magic = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, false);
  return magic === PCAPNG_SECTION_HEADER || magic in PCAP_MAGICS;
}

export function decodeCapture(bytes) {
  if (bytes.length < 24) throw new Error(t('error.captureShort'));
  if (!isCapture(bytes)) throw new Error(t('error.captureMagic'));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = PCAP_MAGICS[view.getUint32(0, false)];
  return format ? readPcap(view, bytes, format) : readPcapng(view, bytes);
}

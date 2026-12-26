// Lo que se lee de los bytes de un paquete. Sin DataView: con 100 mil paquetes serían 100 mil objetos
// para leer unos pocos enteros.
import { ipv6Text } from '../pkt/query.js';

export const hex2 = (value) => value.toString(16).padStart(2, '0');
export const uint16 = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1];

// Leer fuera del arreglo da undefined: un encabezado cortado mostraría direcciones y puertos inventados.
export function requireBytes(bytes, end) {
  if (end > bytes.length) throw new RangeError('encabezado cortado');
}

export function formatMac(bytes, offset) {
  return Array.from(bytes.subarray(offset, offset + 6)).map(hex2).join(':');
}

export function formatIPv4(bytes, offset) {
  return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
}

export function formatIPv6(bytes, offset) {
  return ipv6Text(Array.from({ length: 8 }, (_, index) => uint16(bytes, offset + index * 2)));
}

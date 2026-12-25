import { t } from '../i18n.js';
import { decryptTwofishEax } from './eax.js';

const FILE_KEY = new Uint8Array(16).fill(137);
const FILE_NONCE = new Uint8Array(16).fill(16);

async function inflate(data, format = 'deflate') {
  try {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    // El navegador reporta el error de zlib como error de red ("Failed to fetch").
    throw new Error(t('error.inflate'));
  }
}

// Packet Tracer antepone el tamaño descomprimido en 4 bytes big-endian.
async function inflateWithSizeHeader(data) {
  if (data.length < 5) throw new Error(t('error.truncated'));
  const expected = (data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3];
  const inflated = await inflate(data.subarray(4));
  if (expected >>> 0 !== inflated.length) {
    throw new Error(t('error.size', { actual: inflated.length, expected: expected >>> 0 }));
  }
  return inflated;
}

// Capa exterior: archivo invertido y XOR con un valor que depende de la posición y el
// largo. Se trunca a 8 bits, así que el desborde de 32 bits del original no importa.
function deobfuscateOuter(input) {
  const length = input.length;
  const output = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    output[i] = input[length - 1 - i] ^ (Math.imul(length, 1 - i) & 0xff);
  }
  return output;
}

// Capa interior, sobre el texto ya descifrado.
function deobfuscateInner(input) {
  const length = input.length;
  const output = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    output[i] = input[i] ^ ((length - i) & 0xff);
  }
  return output;
}

async function decodeModern(bytes) {
  const obfuscated = deobfuscateOuter(bytes);
  const decrypted = decryptTwofishEax(obfuscated, FILE_KEY, FILE_NONCE);
  return inflateWithSizeHeader(deobfuscateInner(decrypted));
}

// El formato más viejo no lleva la capa exterior ni el cifrado. Un archivo de 5.3.3 ya viene cifrado.
async function decodeLegacy(bytes) {
  return inflateWithSizeHeader(deobfuscateInner(bytes));
}

const isPackage = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

const uint64 = (view, at) => Number(view.getBigUint64(at, true));

// Tamaño original, tamaño comprimido y posición de una entrada. En un ZIP64, los que valen 0xffffffff
// siguen en 64 bits y en ese orden en el campo extra 1.
function entryFields(view, at) {
  const fields = [24, 20, 42].map((field) => view.getUint32(at + field, true));
  if (!fields.includes(0xffffffff)) return fields;

  let extra = at + 46 + view.getUint16(at + 28, true);
  while (view.getUint16(extra, true) !== 1) extra += 4 + view.getUint16(extra + 2, true);
  extra += 4;
  return fields.map((value) => {
    if (value !== 0xffffffff) return value;
    extra += 8;
    return uint64(view, extra - 8);
  });
}

// Un .pkz es un ZIP con el .pkt adentro, más los archivos que la red tenga incrustados.
// Se busca la primera entrada .pkt o .pka en el directorio central.
function packedNetwork(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (view.getUint32(end, true) !== 0x06054b50) end--;

  let at = view.getUint32(end + 16, true);
  // Un ZIP64 tiene otro cierre, con la posición en 64 bits, y un puntero a él justo antes de éste.
  if (view.getUint32(end - 20, true) === 0x07064b50) at = uint64(view, uint64(view, end - 12) + 48);

  while (view.getUint32(at, true) === 0x02014b50) {
    const method = view.getUint16(at + 10, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));

    if (/\.pk[ta]$/i.test(name) && (method === 0 || method === 8)) {
      const [, size, local] = entryFields(view, at);
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      return { method, data: bytes.subarray(start, start + size) };
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return null;
}

async function unpackPackage(bytes) {
  let entry = null;
  try {
    entry = packedNetwork(bytes);
  } catch {
    // Una posición cae fuera del archivo: el directorio está dañado.
  }
  if (!entry) throw new Error(t('error.package'));
  return entry.method === 0 ? entry.data : inflate(entry.data, 'deflate-raw');
}

export async function decodePacketTracerFile(input) {
  const bytes = isPackage(input) ? await unpackPackage(input) : input;
  const attempts = [
    { variant: 'modern', decode: decodeModern },
    { variant: 'legacy', decode: decodeLegacy },
  ];

  const failures = [];
  for (const attempt of attempts) {
    try {
      const xml = await attempt.decode(bytes);
      return { xml, variant: attempt.variant };
    } catch (error) {
      failures.push(`${attempt.variant}: ${error.message}`);
    }
  }

  console.warn('Trenza:', failures.join(' | '));
  throw new Error(t('error.decrypt'));
}

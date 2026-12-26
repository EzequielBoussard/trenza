// Qué dice lo que viaja dentro de TCP y UDP, cuando va sin cifrar: DNS, DHCP, HTTP y el saludo de TLS.
import { t } from '../i18n.js';
import { formatIPv4, formatIPv6, formatMac, uint16 } from './bytes.js';

const decoder = new TextDecoder();

const clean = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, '\ufffd');

// Casi todo es ASCII, y así sale más barato que pasar cada nombre por TextDecoder.
function readText(bytes, from, to) {
  let text = '';
  for (let at = from; at < to; at++) {
    if (bytes[at] < 0x20 || bytes[at] > 0x7e) return clean(decoder.decode(bytes.subarray(from, to)));
    text += String.fromCharCode(bytes[at]);
  }
  return text;
}

const SHOWN = 3;
const listed = (values) => values.slice(0, SHOWN).join(', ') + (values.length > SHOWN ? ` +${values.length - SHOWN}` : '');

const RECORD_TYPES = {
  1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 41: 'OPT',
  43: 'DS', 46: 'RRSIG', 47: 'NSEC', 48: 'DNSKEY', 64: 'SVCB', 65: 'HTTPS', 255: 'ANY',
};

// Los que responden con otro nombre, y dónde empieza: MX lleva antes la prioridad, y SRV también el peso y el puerto.
const NAME_AT = { 2: 0, 5: 0, 12: 0, 15: 2, 33: 6 };

const DNS_ERRORS = { 2: 'dns.failed', 3: 'dns.missing', 5: 'dns.refused' };

const subjectOf = ({ name, type }) => `${name} (${RECORD_TYPES[type] || `TYPE${type}`})`;

// Un nombre puede seguir en otro que ya apareció en el mensaje. `left` es lo que puede medir, y también
// corta a uno que se señale a sí mismo.
function readName(bytes, start, from, end) {
  const labels = [];
  let next = 0;
  let at = from;
  for (let left = 255; left > 0; left--) {
    const length = bytes[at];
    const pointer = length >= 0xc0;
    const after = at + (pointer ? 2 : 1 + length);
    if (at >= end || after > end || (length > 63 && !pointer)) break;
    if (length === 0) return { name: labels.join('.') || '.', next: next || after };
    if (pointer) {
      next ||= after;
      at = start + (uint16(bytes, at) & 0x3fff);
    } else {
      labels.push(readText(bytes, at + 1, after));
      left -= length;
      at = after;
    }
  }
  throw new RangeError('nombre roto');
}

function recordValue(bytes, start, type, at, length) {
  if (type === 1 && length === 4) return formatIPv4(bytes, at);
  if (type === 28 && length === 16) return formatIPv6(bytes, at);
  if (type === 16) return readText(bytes, at + 1, at + Math.min(length, 1 + bytes[at]));
  return type in NAME_AT ? readName(bytes, start, at + NAME_AT[type], at + length).name : '';
}

function readDns(bytes, start, end) {
  const flags = uint16(bytes, start + 2);
  const asked = uint16(bytes, start + 4);
  const answered = uint16(bytes, start + 6);
  // Los demás códigos de operación no son consultas.
  if (start + 12 > end || flags & 0x7800) return null;

  let at = start + 12;
  const questions = [];
  const answers = [];
  while (questions.length < asked) {
    const { name, next } = readName(bytes, start, at, end);
    questions.push({ name, type: uint16(bytes, next) });
    at = next + 4;
    if (at > end) return null;
  }
  while (answers.length < answered) {
    const { name, next } = readName(bytes, start, at, end);
    const type = uint16(bytes, next);
    const length = uint16(bytes, next + 8);
    at = next + 10 + length;
    if (at > end) return null;
    answers.push({ name, type, value: recordValue(bytes, start, type, next + 10, length) });
  }
  const subject = questions[0] ?? answers[0];
  if (!subject) return null;

  return {
    name: 'DNS',
    fields: () => [
      ...questions.map((question) => [t('field.request'), subjectOf(question)]),
      ...answers.map((answer) => [t('field.reply'), subjectOf(answer) + (answer.value && `: ${answer.value}`)]),
    ],
    summary: flags & 0x8000
      ? `${subjectOf(subject)}: ${dnsOutcome(flags & 0x0f, subject, answers)}`
      : t('dns.query', { names: listed(questions.map(subjectOf)) }),
  };
}

// Si se llegó por otro nombre (CNAME), lo que importa es la dirección del final.
function dnsOutcome(code, { type }, answers) {
  if (code) return DNS_ERRORS[code] ? t(DNS_ERRORS[code]) : t('dns.error', { code });
  const wanted = answers.filter((answer) => answer.type === type);
  const values = (wanted.length > 0 ? wanted : answers).map((answer) => answer.value).filter(Boolean);
  if (values.length > 0) return listed(values);
  return answers.length > 0 ? t('dns.records', { count: answers.length }) : t('dns.empty');
}

const DHCP_TYPES = [undefined, 'Discover', 'Offer', 'Request', 'Decline', 'ACK', 'NAK', 'Release', 'Inform'];
const DHCP_COOKIE = 0x63825363;

const uint32 = (bytes, offset) => uint16(bytes, offset) * 0x10000 + uint16(bytes, offset + 2);

function dhcpOptions(bytes, from, end) {
  const options = new Map();
  for (let at = from; at + 1 < end && bytes[at] !== 255;) {
    if (bytes[at] === 0) {
      at++;
      continue;
    }
    const next = at + 2 + bytes[at + 1];
    options.set(bytes[at], bytes.subarray(at + 2, Math.min(next, end)));
    at = next;
  }
  return options;
}

const addressesIn = (value = []) => Array.from({ length: value.length >> 2 }, (_, index) => formatIPv4(value, index * 4)).join(', ');

const duration = (seconds) => (seconds % 3600 === 0 ? `${seconds / 3600} h` : `${seconds} s`);

function readDhcp(bytes, start, end) {
  if (start + 240 > end || uint32(bytes, start + 236) !== DHCP_COOKIE) return null;
  const options = dhcpOptions(bytes, start + 240, end);
  const type = options.get(53)?.[0];
  const kind = DHCP_TYPES[type];
  if (!kind) return null;

  const given = uint32(bytes, start + 16) ? formatIPv4(bytes, start + 16) : '';
  const requested = addressesIn(options.get(50));
  const name = options.get(12);
  const lease = options.get(51);

  return {
    name: 'DHCP',
    fields: () => [
      [t('field.type'), `${type} (${kind})`],
      [t('field.clientMac'), bytes[start + 2] === 6 && formatMac(bytes, start + 28)],
      [t('field.hostName'), name && readText(name, 0, name.length)],
      [t('field.assignedIp'), given],
      [t('field.requestedIp'), requested],
      [t('table.mask'), addressesIn(options.get(1))],
      [t('panel.gateway'), addressesIn(options.get(3))],
      ['DNS', addressesIn(options.get(6))],
      [t('field.lease'), lease?.length === 4 && duration(uint32(lease, 0))],
      [t('field.server'), addressesIn(options.get(54))],
    ].filter(([, value]) => value),
    // Sin dirección, un ACK responde a un Inform. Al renovar, la que se pide es la que ya se usa.
    summary: `${kind}: ${kind === 'ACK' && !given ? t('dhcp.settings')
      : t(`dhcp.${kind}`, { ip: given || requested || formatIPv4(bytes, start + 12) })}`,
  };
}

const HTTP_STARTS = new Set(['GET ', 'POST', 'HEAD', 'PUT ', 'DELE', 'OPTI', 'PATC', 'CONN', 'TRAC', 'HTTP', 'NOTI', 'M-SE']
  .map((word) => uint32([...word].map((char) => char.charCodeAt(0)), 0)));

// Los encabezados van como vienen, hasta donde llegue el segmento.
function readHttp(bytes, start, end) {
  if (!HTTP_STARTS.has(uint32(bytes, start))) return null;
  let at = start;
  while (at < end && bytes[at] !== 0x0d && bytes[at] !== 0x0a) at++;
  const first = readText(bytes, start, at);
  const reply = /^HTTP\/\d\.\d \d{3}/.test(first);
  if (!reply && !/ HTTP\/\d\.\d$/.test(first)) return null;

  return {
    name: 'HTTP',
    fields: () => {
      const [head] = decoder.decode(bytes.subarray(at, end)).split('\r\n\r\n', 1);
      const headers = head.split('\r\n').map((line) => line.match(/^([^:]+):\s*(.*)$/)).filter(Boolean);
      return [[t(reply ? 'field.reply' : 'field.request'), first], ...headers.map(([, name, value]) => [clean(name), clean(value)])];
    },
    summary: first,
  };
}

// El nombre del sitio va en una extensión del saludo; si quedó en el segmento siguiente, no se sabe.
function serverName(bytes, start, end) {
  let at = start + 1 + bytes[start];
  at += 2 + uint16(bytes, at);
  at += 3 + bytes[at];
  while (at + 9 <= end) {
    if (uint16(bytes, at) === 0) {
      const next = at + 9 + uint16(bytes, at + 7);
      return next <= end ? readText(bytes, at + 9, next) : '';
    }
    at += 4 + uint16(bytes, at + 2);
  }
  return '';
}

function readTls(bytes, start, end) {
  // Un registro de negociación (0x16) con un Client Hello (1) adentro.
  if (bytes[start] !== 0x16 || bytes[start + 1] !== 3 || bytes[start + 5] !== 1 || start + 44 > end) return null;
  const name = serverName(bytes, start + 43, end);
  return {
    name: 'TLS',
    fields: () => [[t('field.type'), 'Client Hello'], [t('field.server'), name]].filter(([, value]) => value),
    summary: name ? t('tls.helloTo', { name }) : t('tls.hello'),
  };
}

const UDP_READERS = { DNS: readDns, mDNS: readDns, LLMNR: readDns, DHCP: readDhcp, SSDP: readHttp };

// null si no se sabe leer o está cortado: queda lo que dice el transporte. Por TCP, a un DNS lo precede su largo.
export function readMessage({ name, service, data }, bytes, end) {
  if (data >= end) return null;
  try {
    if (name === 'UDP') return UDP_READERS[service]?.(bytes, data, end) ?? null;
    if (service === 'DNS') return uint16(bytes, data) === end - data - 2 ? readDns(bytes, data + 2, end) : null;
    return readHttp(bytes, data, end) ?? readTls(bytes, data, end);
  } catch {
    return null;
  }
}

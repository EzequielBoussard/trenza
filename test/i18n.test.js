import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countOf, setLanguage, t, withLanguage } from '../src/i18n.js';

setLanguage('en');

test('una cadena sin marcadores vuelve tal cual', () => {
  assert.equal(t('action.close'), 'Close');
  assert.equal(t('action.close', {}), 'Close');
});

test('la misma plantilla con valores distintos no se contamina', () => {
  // Lo que se cachea es la plantilla partida; el resultado se arma cada vez.
  const first = t('packet.lengths', { source: 51000, destination: 53, length: 40 });
  const second = t('packet.lengths', { source: 40404, destination: 443, length: 8 });

  assert.equal(first, '51000 > 53 len=40');
  assert.equal(second, '40404 > 443 len=8');
  assert.equal(t('packet.lengths', { source: 51000, destination: 53, length: 40 }), first);
});

test('un marcador sin valor se deja a la vista en vez de desaparecer', () => {
  assert.equal(t('packet.lengths', { source: 1 }), '1 > {destination} len={length}');
});

test('el plural sigue al número y al idioma', () => {
  assert.equal(countOf('packets', 1), '1 packet');
  assert.equal(countOf('packets', 2), '2 packets');
  assert.equal(withLanguage('es', () => countOf('packets', 1)), '1 paquete');
  assert.equal(withLanguage('es', () => countOf('packets', 2)), '2 paquetes');
});

test('una clave que no existe se devuelve como está', () => {
  assert.equal(t('no.existe'), 'no.existe');
  assert.equal(t('no.existe', { x: 1 }), 'no.existe');
});

test('el idioma prestado vuelve al de la página, incluso si algo falla', () => {
  assert.equal(withLanguage('es', () => t('action.close')), 'Cerrar');
  assert.equal(t('action.close'), 'Close');

  assert.throws(() => withLanguage('es', () => { throw new Error('x'); }), /x/);
  assert.equal(t('action.close'), 'Close', 'el idioma quedó prestado tras un error');
});

test('un idioma desconocido no cambia nada', () => {
  assert.equal(withLanguage('fr', () => t('action.close')), 'Close');
});

// La página trae el inglés escrito para que nada salte al traducir; si se desfasa del
// diccionario, sin JavaScript o hasta que llega se ve un texto viejo.
test('el inglés de index.html coincide con el diccionario', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const unescape = (text) => text.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const bold = { pkt: '<b>.pkt</b>', pka: '<b>.pka</b>', pkz: '<b>.pkz</b>', pcap: '<b>.pcap</b>', pcapng: '<b>.pcapng</b>' };
  let checked = 0;

  for (const [, key, text] of html.matchAll(/data-i18n="([\w.]+)"[^>]*>([^<]*)</g)) {
    assert.equal(unescape(text), t(key), key);
    checked++;
  }
  for (const [, key, inner] of html.matchAll(/data-i18n-html="([\w.]+)"[^>]*>(.*?)<\/p>/g)) {
    assert.equal(inner, t(key, bold), key);
    checked++;
  }
  for (const [, text, key] of html.matchAll(/alt="([^"]*)" data-i18n-alt="([\w.]+)"/g)) {
    assert.equal(unescape(text), t(key), key);
    checked++;
  }
  assert.ok(checked >= 39, `sólo se revisaron ${checked}`);
});

// Una clave que falta en un idioma se ve en pantalla como su nombre crudo, y un {marcador} mal escrito, tal cual.
test('los 2 diccionarios tienen las mismas claves, con los mismos marcadores', () => {
  const source = readFileSync(new URL('../src/i18n.js', import.meta.url), 'utf8');
  const split = source.indexOf('\n  es: {\n');
  const entries = (part) => [...part.matchAll(/^ {4}'([^']+)':(.*)$/gm)]
    .map(([, key, text]) => [key, ...[...new Set(text.match(/\{\w+\}/g))].sort()].join(' ')).sort();
  const english = entries(source.slice(0, split));
  assert.ok(english.length > 200);
  assert.deepEqual(entries(source.slice(split)), english);
});

test('el aviso de navegador viejo pide las mismas versiones que el README', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const versions = (text) => [...text.matchAll(/(Safari|Chrome|Firefox) (\d+(?:\.\d+)?)/g)].slice(0, 3).map((m) => m.slice(1).join(' '));
  const required = versions(readme.match(/^Safari .*$/m)[0]);
  assert.deepEqual(versions(t('error.oldBrowser')), required);
  assert.deepEqual(versions(withLanguage('es', () => t('error.oldBrowser'))), required);
});

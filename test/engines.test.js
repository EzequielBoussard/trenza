import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { serve } from './support/browser.js';
import { startDriver } from './support/webdriver.js';
import { buildLegacyFile, buildPackage, deviceXml, linkXml, networkXml } from './support/files.js';

// Lo principal también en los motores de Firefox y Safari. Corre si WEBDRIVER dice cuál
// ("firefox" o "safari"): en CI cada uno tiene su trabajo, y en una máquina común se salta.
const engine = process.env.WEBDRIVER;
const skip = engine ? false : 'WEBDRIVER no dice qué navegador probar (firefox o safari)';

let site;
let browser;

before(async () => {
  if (skip) return;
  site = await serve(fileURLToPath(new URL('..', import.meta.url)));
  browser = await startDriver(engine);
  // En inglés, que es lo que comparan las pruebas, aunque el sistema esté en otro idioma.
  await browser.open(`${site.url}/robots.txt`);
  await browser.run("localStorage.setItem('trenza.language', 'en');");
}, { timeout: 120000 });

after(async () => {
  if (skip) return;
  await browser?.quit();
  site?.close();
});

// Lo que falle de acá en adelante queda anotado; lo de antes lo delata que la página no arme.
// Safari anota la CSP al crear un <select>: ese estilo es del árbol interno del control, no de la página.
const watchProblems = `(() => {
  window.problems = [];
  addEventListener('error', (event) => problems.push(event.message));
  addEventListener('unhandledrejection', (event) => problems.push(String(event.reason)));
  document.addEventListener('securitypolicyviolation', (event) => {
    if (${engine === 'safari'} && event.violatedDirective === 'style-src-attr' && event.target?.localName === 'select') return;
    problems.push([
      event.violatedDirective, event.blockedURI, event.sourceFile + ':' + event.lineNumber, event.target?.outerHTML?.slice(0, 80),
    ].join(' '));
  });
  return true;
})()`;
const problems = () => browser.evaluate('window.problems');
const statusOf = '.rail [role=status]';

async function openDemo() {
  await browser.open(`${site.url}/demo`);
  await browser.waitFor("document.querySelectorAll('svg.topology .node').length === 71");
  await browser.evaluate(watchProblems);
}

test('la red de ejemplo abre, se busca y se elige con el teclado', { skip, timeout: 90000 }, async () => {
  await openDemo();
  // El guion de la cabecera corrió: la política de seguridad aceptó su hash.
  assert.equal(await browser.evaluate("'js' in document.documentElement.dataset"), true);
  assert.equal(await browser.evaluate("document.querySelector('[data-status]').textContent"), '71 devices and 68 connections');
  assert.equal(await browser.evaluate("document.querySelectorAll('.review__item').length"), 2);

  await browser.evaluate(`(() => {
    const search = document.querySelector('.rail__search');
    search.value = 'iot02';
    search.dispatchEvent(new Event('input'));
    return true;
  })()`);
  assert.equal(await browser.evaluate("document.querySelectorAll('.device-chip').length"), 1);
  await browser.evaluate("document.querySelector('.device-chip').click(), true");
  await browser.waitFor(`document.querySelector('${statusOf}').textContent === 'IoT022 selected'`);
  assert.equal(await browser.evaluate("document.querySelector('.panel-head__title').textContent"), 'IoT022');

  await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), true");
  await browser.waitFor(`document.querySelector('${statusOf}').textContent === 'IoT022 is no longer selected'`);

  const keys = await browser.evaluate(`(() => {
    const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const first = document.querySelector('svg.topology .node[tabindex="0"]');
    first.focus();
    press('ArrowRight');
    const next = document.activeElement;
    press('Enter');
    return [next !== first && next.matches('.node'), document.querySelector('.panel-head__title').textContent === next.getAttribute('aria-label').split(',')[0]];
  })()`);
  assert.deepEqual(keys, [true, true]);
  assert.deepEqual(await problems(), []);
});

test('un .pkz se descomprime en el navegador', { skip, timeout: 60000 }, async () => {
  const xml = networkXml([
    deviceXml({ id: 'save-ref-id:1', name: 'R1', type: 'Router', model: 'ISR4331', x: 100, y: 100 }),
    deviceXml({ id: 'save-ref-id:2', name: 'PC1', type: 'Pc', model: 'PC-PT', x: 300, y: 200, ports: [{ ip: '192.0.2.10', mask: '255.255.255.0' }] }),
  ], [linkXml('save-ref-id:1', 'GigabitEthernet0/0', 'save-ref-id:2', 'FastEthernet0')]);
  const encoded = Buffer.from(buildPackage('red.pkt', buildLegacyFile(xml))).toString('base64');

  await browser.open(`${site.url}/`);
  await browser.waitFor("document.querySelector('[data-file-input]')");
  await browser.evaluate(watchProblems);
  await browser.evaluate(`(() => {
    const bytes = Uint8Array.from(atob('${encoded}'), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'red.pkz'));
    const input = document.querySelector('[data-file-input]');
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await browser.waitFor("document.querySelectorAll('svg.topology .node').length === 2");
  assert.equal(await browser.evaluate("document.querySelector('[data-status]').textContent"), '2 devices and 1 connection');
  assert.deepEqual(await problems(), []);
});

test('la captura de ejemplo se filtra y se elige un paquete', { skip, timeout: 60000 }, async () => {
  await browser.open(`${site.url}/`);
  await browser.waitFor("document.querySelector('[data-example=capture]')");
  await browser.evaluate(watchProblems);
  await browser.evaluate("document.querySelector('[data-example=capture]').click(), true");
  await browser.waitFor("document.querySelectorAll('.packet-row').length === 30");

  await browser.evaluate(`(() => {
    const search = document.querySelector('.rail__search');
    search.value = 'dns';
    search.dispatchEvent(new Event('input'));
    return true;
  })()`);
  await browser.waitFor("document.querySelectorAll('.packet-row').length === 4");
  await browser.evaluate("document.querySelectorAll('.packet-row')[1].click(), true");
  await browser.waitFor(`document.querySelector('${statusOf}').textContent.startsWith('Packet ')`);
  assert.match(await browser.evaluate("document.querySelector('.panel-head__kind').textContent"), /^Packet \d+ · /);
  assert.deepEqual(await problems(), []);
});

test('la vista previa del exporte dibuja el diagrama', { skip, timeout: 60000 }, async (t) => {
  await openDemo();
  await browser.evaluate("document.querySelector('[data-export]').click(), true");
  // El lienzo de la lupa también está en el recuadro, pero adentro de su marco.
  await browser.waitFor("document.querySelector('[data-preview-frame] > canvas')");
  assert.match(await browser.evaluate("document.querySelector('[data-preview-note]').textContent"), /\d+ × \d+ px/);

  // Un lienzo en blanco tiene un solo color: el dibujo tiene que traer varios. Se cuentan en una copia
  // chica, y también en lienzos de control: sólo rectángulos, con texto, a la vista y uno recién dibujado.
  const facts = await browser.evaluate(`(async () => {
    const colorsOf = (canvas) => {
      const copy = document.createElement('canvas');
      copy.width = 360;
      copy.height = Math.round(360 * canvas.height / canvas.width);
      const context = copy.getContext('2d', { willReadFrequently: true });
      context.drawImage(canvas, 0, 0, copy.width, copy.height);
      const { data } = context.getImageData(0, 0, copy.width, copy.height);
      const seen = new Set();
      for (let i = 0; i < data.length && seen.size < 50; i += 4 * 7) seen.add(data.slice(i, i + 4).join());
      return seen.size;
    };
    const direct = (canvas) => {
      try {
        return canvas.getContext('2d').getImageData(0, 0, 1, 1).data.join('.');
      } catch (error) {
        return error.name;
      }
    };
    const twoTone = (width, height) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const paint = canvas.getContext('2d');
      paint.fillStyle = '#c00';
      paint.fillRect(0, 0, width, height);
      paint.fillStyle = '#00c';
      paint.fillRect(0, 0, width / 2, height);
      return canvas;
    };
    const preview = document.querySelector('[data-preview-frame] > canvas');
    const { width, height } = preview;
    const facts = { size: width + 'x' + height, preview: colorsOf(preview), direct: direct(preview) };
    facts.lost = preview.getContext('2d').isContextLost?.() ?? null;
    facts.control = colorsOf(twoTone(width, height));

    const lettered = twoTone(width, height);
    const write = lettered.getContext('2d');
    write.fillStyle = '#fff';
    write.font = '500 120px "IBM Plex Sans Condensed"';
    write.fillText('Router Principal', 40, 300);
    facts.lettered = colorsOf(lettered);

    const shown = twoTone(width, height);
    shown.style.width = '300px';
    document.body.append(shown);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await new Promise((resolve) => setTimeout(resolve, 300));
    facts.shown = colorsOf(shown);
    shown.remove();

    const [{ decodePacketTracerFile }, { buildNetworkModel }, { renderNetworkPreview }] = await Promise.all([
      import('/src/pkt/decode.js'), import('/src/pkt/model.js'), import('/src/view/export.js'),
    ]);
    const bytes = new Uint8Array(await (await fetch('/showcase/red-supermercado.pkt')).arrayBuffer());
    const model = buildNetworkModel(new TextDecoder().decode((await decodePacketTracerFile(bytes)).xml));
    const request = { format: 'png', name: 'red', size: 'fullhd', transparent: false, guide: true, showInfrastructure: false, language: 'en', theme: 'dark' };
    const fresh = (await renderNetworkPreview(model, request, 1800)).canvas;
    facts.fresh = colorsOf(fresh);
    facts.freshDirect = direct(fresh);
    facts.later = colorsOf(preview);
    return facts;
  })()`);
  // Si ni el control devuelve lo pintado, el navegador no deja mirar píxeles y alcanza con la nota.
  if (facts.control < 2) t.diagnostic(`${engine} no deja leer lo pintado en un lienzo: la vista previa se comprueba sin píxeles`);
  else assert.ok(facts.preview >= 10, `la vista previa tiene ${facts.preview} colores: ${JSON.stringify(facts)}`);
  await browser.evaluate("document.querySelector('[data-export-cancel]').click(), true");
  assert.deepEqual(await problems(), []);
});

test('el tema y el idioma cambian sin rehacer la red', { skip, timeout: 60000 }, async () => {
  await openDemo();
  await browser.evaluate("document.querySelector('[data-theme-toggle]').click(), true");
  // El círculo del tema nuevo termina antes de cambiar el idioma, como haría una persona.
  await browser.waitFor("document.documentElement.dataset.theme === 'light' && !document.documentElement.classList.contains('is-revealing')");
  await browser.evaluate(`(() => {
    const select = document.querySelector('[data-language]');
    select.value = 'es';
    select.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await browser.waitFor("document.querySelector('[data-status]').textContent === '71 equipos y 68 conexiones'");
  assert.equal(await browser.evaluate("document.querySelectorAll('svg.topology .node').length"), 71);
  assert.deepEqual(await problems(), []);
  await browser.run("localStorage.setItem('trenza.language', 'en'); localStorage.removeItem('trenza.theme');");
});

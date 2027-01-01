// Red primero, caché de respaldo. Los nombres de archivo no llevan hash y el sitio se sirve
// con no-cache, así que servir primero de la caché dejaría versiones viejas.
const CACHE = 'trenza';

// Tiene que coincidir con el grafo de imports de app.js (y con los modulepreload del index).
const SHELL = [
  '/',
  '/src/styles.css',
  '/site.webmanifest',
  '/icons/favicon.svg',
  '/icons/apple-touch-icon.png',
  // El navegador lo pide al leer el manifiesto, también sin conexión.
  '/icons/web-app-manifest-192x192.png',
  '/showcase/red-supermercado.pkt',
  '/showcase/captura-ejemplo.pcap',
  // Sólo el subconjunto latino; latin-ext se guarda si alguna vez se pide.
  '/fonts/sans-latin.woff2',
  '/fonts/condensed-500-latin.woff2',
  '/fonts/condensed-600-latin.woff2',
  '/fonts/condensed-700-latin.woff2',
  '/fonts/mono-400-latin.woff2',
  '/fonts/mono-500-latin.woff2',
  '/src/app.js',
  '/src/i18n.js',
  '/src/storage.js',
  '/src/theme.js',
  '/src/logo.js',
  '/src/download.js',
  '/src/share.js',
  '/src/pkt/decode.js',
  '/src/pkt/model.js',
  '/src/pkt/config.js',
  '/src/pkt/query.js',
  '/src/pkt/compare.js',
  '/src/pkt/review.js',
  '/src/pkt/twofish.js',
  '/src/pkt/eax.js',
  '/src/pcap/decode.js',
  '/src/pcap/dissect.js',
  '/src/pcap/messages.js',
  '/src/pcap/bytes.js',
  '/src/pcap/encode.js',
  '/src/view/topology.js',
  '/src/view/graph.js',
  '/src/view/inspector.js',
  '/src/view/rich-text.js',
  '/src/view/packets.js',
  '/src/view/export.js',
  '/src/view/export-dialog.js',
  '/src/view/export-preview.js',
  '/src/view/svg-context.js',
];

// Sólo se cachea el propio origen. Lo ajeno es el .pkt de ?src=, que no tiene por qué
// quedar guardado en la máquina.
function isOwn(request) {
  return request.method === 'GET' && new URL(request.url).origin === self.location.origin;
}

// Cualquier dirección devuelve el mismo index: guardado por la suya, cada ?src= dejaría otra copia y su rastro.
const isPage = (response) => Boolean(response.headers.get('Content-Type')?.startsWith('text/html'));

// Lo que nadie va a pedir: un archivo de la raíz, un módulo o un ejemplo que salió de la lista, u otra copia del index.
function isRetired(request) {
  const { pathname, search } = new URL(request.url);
  const listed = /^\/([^/]+|src\/.+\.js|showcase\/.+\.(pkt|pcap))$/.test(pathname);
  const page = search !== '' || !pathname.includes('.');
  return (listed || page) && !SHELL.includes(pathname + search);
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => caches.open(CACHE))
      // La caché no tiene versión, así que lo ajeno y lo retirado que hayan quedado se borran acá.
      .then((cache) => cache.keys().then((saved) => Promise.all(
        saved.filter((request) => !isOwn(request) || isRetired(request)).map((request) => cache.delete(request)),
      )))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!isOwn(request)) return;
  const navigation = request.mode === 'navigate';

  event.respondWith(
    fetch(request)
      .then((response) => {
        // Sólo 200: un error pisaría la copia buena y con un 206 `put` lanza.
        if (response.status === 200) {
          const copy = response.clone();
          const key = navigation && isPage(response) ? '/' : request;
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(key, copy)).catch(() => {}));
        }
        return response;
      })
      // Igual que el servidor: cualquier ruta de navegación devuelve el index.
      .catch(() => caches.match(navigation ? '/' : request).then((hit) => hit ?? Response.error())),
  );
});

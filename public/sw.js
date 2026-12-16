const CACHE_NAME = 'selimsystem-v72';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/css/variables.css',
  '/css/base.css',
  '/css/components.css',
  '/css/pages.css',
  '/css/redesign.css',
  '/fonts/onest-latin.woff2',
  '/img/brand/selim-mark-bold-light.svg',
  '/img/brand/favicon.svg',
  '/icons/apple-touch-icon.png',
  '/icons/icon-maskable-512.png',
  '/js/app.js',
  '/js/api.js',
  '/js/utils/wealth-records.js',
  '/js/router.js',
  '/js/utils/dom.js',
  '/js/utils/motion.js',
  '/js/utils/fit-text.js',
  '/js/utils/theme.js',
  '/js/utils/format.js',
  '/js/components/moneyInput.js',
  '/js/components/navbar.js',
  '/js/components/modal.js',
  '/js/components/documentViewer.js',
  '/js/components/monthSelector.js',
  '/js/components/feedback.js',
  '/js/components/tabs.js',
  '/js/components/dataTable.js',
  '/js/components/confirmDialog.js',
  '/js/components/undoDialog.js',
  '/js/components/transactionForm.js',
  '/js/components/charts.js',
  '/js/components/moneyFlow.js',
  '/js/components/controls.js',
  '/js/components/loginScene.js',
  '/js/pages/login.js',
  '/js/pages/home.js',
  '/js/pages/summary.js',
  '/js/pages/categories.js',
  '/js/pages/rentalDeclaration.js',
  '/js/pages/assetHistory.js',
  '/js/pages/assets.js',
  '/js/pages/rentalPeriods.js',
  '/js/pages/rentalModal.js',
  '/js/pages/entities.js',
  '/js/pages/obligations.js',
  '/js/pages/alerts.js',
  '/js/pages/profile.js',
  '/js/pages/logs.js',
  '/js/pages/settings.js',
  '/js/help/helpTree.js',
  '/js/help/helpEngine.js',
  '/js/help/helpHistory.js',
  '/js/assistant/assistantKit.js',
  '/js/assistant/assistantFlows.js',
  '/js/assistant/assistantRunner.js',
  '/js/components/helpAssistant.js',
  '/js/components/secretaryChat.js',
  '/js/components/secretaryAssetFlow.js',
  '/js/components/secretaryAssetFields.js',
  '/js/components/secretaryRentFlow.js',
  '/js/components/secretaryDeclarationFlow.js',
  '/js/components/secretaryGuidedFlow.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/version.json'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  if (event.request.method === 'GET' && new URL(event.request.url).pathname === '/version.json') {
    event.respondWith(fetch(event.request, { cache: 'no-store' }).catch(() => caches.match(event.request)));
    return;
  }

  if (event.request.url.includes('/api/')) {
    event.respondWith(
      fetch(event.request).catch(() => {
        return new Response(JSON.stringify({ error: 'Sin conexión' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then(cached => {
      return cached || fetch(event.request).then(response => {
        if (response.status === 200 && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      });
    }).catch(() => {
      if (event.request.destination === 'document') {
        return caches.match('/index.html');
      }
    })
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

const CACHE='robotics-society-gate-v1',FILES=['/gate/','/gate.js','/event-public.css'];
const PREVIOUS_CACHE='siahe-gate-v1';
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.delete(PREVIOUS_CACHE).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin||!FILES.includes(url.pathname))return;
  event.respondWith(fetch(event.request).then(async response=>{if(response.ok){const copy=response.clone();await caches.open(CACHE).then(cache=>cache.put(event.request,copy)).catch(()=>{});}return response;}).catch(()=>caches.match(event.request,{cacheName:CACHE})));
});

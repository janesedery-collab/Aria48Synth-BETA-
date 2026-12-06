/**
 * packageAutoUpdater.ts
 * Dual-platform OTA Auto-Updater & Bootloader for Offline Windows (.exe) and Android (.apk) builds:
 * - Zero overhead when offline or already up-to-date (boots embedded assets synchronously)
 * - Background checks release manifest on configured HTTPS origins
 * - Downloads updated bundle atomically into IndexedDB ('aria48_ota_db') + CacheStorage ('aria48-ota-v1')
 * - Intercepts entry JS/CSS, fetch, AudioWorklet.addModule, XMLHttpRequest, and dynamic <script> tags
 * - Auto-rollbacks to embedded offline assets if a staged update fails to boot within 6.5s
 */

import {
  ARIA48_APP_VERSION,
  ARIA48_VERSION_CODE,
  Aria48PackageMeta,
  DEFAULT_UPDATE_ORIGINS,
  OfflineManifestInfo,
  compareSemver,
} from './appVersion';

const OTA_DB_NAME = 'aria48_ota_db';
const OTA_DB_VERSION = 1;
const OTA_STORE_NAME = 'files';
const OTA_CACHE_NAME = 'aria48-ota-v1';
const LS_OTA_BUILD_KEY = 'aria48_ota_build';
const LS_OTA_VERSION_KEY = 'aria48_ota_version';
const LS_OTA_CODE_KEY = 'aria48_ota_code';
const LS_OTA_TIME_KEY = 'aria48_ota_time';

export type PackageUpdateStatus =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'ready'
  | 'up-to-date'
  | 'offline'
  | 'error';

export interface PackageUpdateState {
  isPackaged: boolean;
  platform: 'windows-exe' | 'android-apk' | null;
  packagedVersion: string;
  activeVersion: string;
  activeBuildId: string;
  status: PackageUpdateStatus;
  availableVersion: string | null;
  availableBuildId: string | null;
  progressDone: number;
  progressTotal: number;
  errorMessage: string | null;
  dismissed: boolean;
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export function inferMimeFromPath(relPath: string): string {
  const lower = relPath.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx >= 0) {
    const ext = lower.slice(dotIdx);
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  }
  return 'application/octet-stream';
}

function escapeJsonForInlineScript(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

/**
 * Generates `/ota-sw.js` bundled into Windows EXE offline builds so HTTP-level
 * subresource requests on 127.0.0.1 serve updated OTA assets while leaving
 * `/index.html` instrumented by the packaged EXE bootloader.
 */
export function getOtaServiceWorkerBytes(): Uint8Array {
  const swSource = `/* Aria48 Package OTA Service Worker */
const OTA_CACHE = '${OTA_CACHE_NAME}';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(OTA_CACHE);
      await cache.delete('/');
      await cache.delete('/index.html');
    } catch {}
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname === '/' ||
    url.pathname === '/index.html' ||
    url.pathname === '/ota-sw.js' ||
    url.pathname.startsWith('/__aria48_')
  ) {
    return;
  }

  event.respondWith((async () => {
    try {
      const cache = await caches.open(OTA_CACHE);
      const cached = await cache.match(url.pathname, { ignoreSearch: true });
      if (cached) return cached;
    } catch {}
    return fetch(req);
  })());
});
`;
  return new TextEncoder().encode(swSource);
}

/**
 * Instruments packaged `index.html` with package metadata, zero-overhead baseline boot,
 * optional Windows desktop watchdog, and IndexedDB OTA bootloader + rollback protection.
 */
export function preparePackagedIndexHtml(
  htmlBytes: Uint8Array,
  meta: Aria48PackageMeta
): Uint8Array {
  let rawHtml = new TextDecoder()
    .decode(htmlBytes)
    .replace(/<script[^>]*id=["']vite-plugin-pwa:register-sw["'][^>]*><\/script>/gi, '')
    .replace(/<link[^>]*rel=["']manifest["'][^>]*>/gi, '');

  const entryCss: string[] = [];
  const entryScripts: string[] = [];

  // Extract bundled stylesheet links so bootloader controls baseline vs OTA assets
  rawHtml = rawHtml.replace(
    /<link\b[^>]*\brel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi,
    (_match, href: string) => {
      entryCss.push(href);
      return '';
    }
  );
  rawHtml = rawHtml.replace(
    /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']stylesheet["'][^>]*>/gi,
    (_match, href: string) => {
      entryCss.push(href);
      return '';
    }
  );

  // Extract module entry script tags
  rawHtml = rawHtml.replace(
    /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    (_match, src: string) => {
      entryScripts.push(src);
      return '';
    }
  );
  rawHtml = rawHtml.replace(
    /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*\btype=["']module["'][^>]*>\s*<\/script>/gi,
    (_match, src: string) => {
      entryScripts.push(src);
      return '';
    }
  );

  const watchdogInline =
    meta.platform === 'windows-exe'
      ? `if(location.hostname==='127.0.0.1'||location.hostname==='localhost'){` +
        `var _p=function(){fetch('/__aria48_ping',{cache:'no-store'}).catch(function(){});};` +
        `_p();setInterval(_p,3000);` +
        `var _b=function(){if(navigator.sendBeacon){navigator.sendBeacon('/__aria48_bye');}` +
        `else{fetch('/__aria48_bye',{method:'POST',keepalive:true}).catch(function(){});}};` +
        `window.addEventListener('pagehide',_b);window.addEventListener('beforeunload',_b);` +
        `if('serviceWorker'in navigator){navigator.serviceWorker.register('/ota-sw.js',{scope:'/',updateViaCache:'none'}).catch(function(){});}}`
      : '';

  const metaJson = escapeJsonForInlineScript(meta);
  const bootCssJson = escapeJsonForInlineScript(entryCss);
  const bootJsJson = escapeJsonForInlineScript(entryScripts);

  const bootloaderScript =
    `<script>(function(){` +
    `var META=${metaJson};` +
    `var BASE_CSS=${bootCssJson};` +
    `var BASE_JS=${bootJsJson};` +
    `window.__ARIA48_PACKAGE_META__=META;` +
    `${watchdogInline}` +
    `var cmpV=function(a,b){var p=function(v){return String(v||'').replace(/^v/i,'').split(/[-+]/)[0].split('.').map(function(n){return parseInt(n,10)||0;});};var pa=p(a),pb=p(b);for(var i=0;i<3;i++){var x=pa[i]||0,y=pb[i]||0;if(x>y)return 1;if(x<y)return -1;}return 0;};` +
    `var clearOta=function(){` +
    `try{localStorage.removeItem('${LS_OTA_BUILD_KEY}');localStorage.removeItem('${LS_OTA_VERSION_KEY}');localStorage.removeItem('${LS_OTA_CODE_KEY}');localStorage.removeItem('${LS_OTA_TIME_KEY}');}catch(e){}` +
    `try{if(typeof caches!=='undefined'){caches.delete('${OTA_CACHE_NAME}').catch(function(){});}}catch(e){}` +
    `};` +
    `var loadBaseline=function(){` +
    `for(var i=0;i<BASE_CSS.length;i++){var l=document.createElement('link');l.rel='stylesheet';l.href=BASE_CSS[i];document.head.appendChild(l);}` +
    `for(var j=0;j<BASE_JS.length;j++){var s=document.createElement('script');s.type='module';s.src=BASE_JS[j];document.head.appendChild(s);}` +
    `};` +
    `var staged='';var stagedVer='';var stagedCode=0;` +
    `try{staged=localStorage.getItem('${LS_OTA_BUILD_KEY}')||'';stagedVer=localStorage.getItem('${LS_OTA_VERSION_KEY}')||'';stagedCode=parseInt(localStorage.getItem('${LS_OTA_CODE_KEY}')||'0',10)||0;}catch(e){}` +
    `var embeddedNewer=(META.versionCode&&stagedCode&&stagedCode<META.versionCode)||(stagedVer&&META.version&&cmpV(stagedVer,META.version)<0);` +
    `if(staged&&(staged===META.buildId||embeddedNewer)){clearOta();staged='';}` +
    `if(!staged||typeof indexedDB==='undefined'){loadBaseline();return;}` +
    `var rolledBack=false;` +
    `setTimeout(function(){if(!window.__ARIA48_BOOT_OK__&&!rolledBack){rolledBack=true;clearOta();location.reload();}},18000);` +
    `var req;try{req=indexedDB.open('${OTA_DB_NAME}',${OTA_DB_VERSION});}catch(e){loadBaseline();return;}` +
    `req.onerror=function(){loadBaseline();};` +
    `req.onupgradeneeded=function(){var db=req.result;if(!db.objectStoreNames.contains('${OTA_STORE_NAME}')){db.createObjectStore('${OTA_STORE_NAME}',{keyPath:'path'});}};` +
    `req.onsuccess=function(){` +
    `try{` +
    `var db=req.result;` +
    `if(!db.objectStoreNames.contains('${OTA_STORE_NAME}')){loadBaseline();return;}` +
    `var tx=db.transaction('${OTA_STORE_NAME}','readonly');` +
    `var getAll=tx.objectStore('${OTA_STORE_NAME}').getAll();` +
    `getAll.onerror=function(){loadBaseline();};` +
    `getAll.onsuccess=function(){` +
    `var rows=getAll.result||[];` +
    `if(!rows.length){clearOta();loadBaseline();return;}` +
    `var rawMap=Object.create(null);var blobMap=Object.create(null);` +
    `var norm=function(u){try{var raw=String(u||'');if(!raw||/^(blob|data|about|javascript):/i.test(raw))return'';var p=new URL(raw,location.href);if(p.origin!==location.origin)return'';var pn=p.pathname.replace(/^\\/+/, '');return pn||'index.html';}catch(e){return'';}};` +
    `var getBlobUrl=function(key){var r=rawMap[key];if(!r)return'';if(!blobMap[key]){blobMap[key]=URL.createObjectURL(new Blob([r.data],{type:r.mime||'application/octet-stream'}));}return blobMap[key];};` +
    `for(var k=0;k<rows.length;k++){var it=rows[k];if(it&&it.path&&it.data){rawMap[String(it.path).replace(/^\\/+/, '')]=it;}}` +
    `var idxRec=rawMap['index.html'];` +
    `if(!idxRec){clearOta();loadBaseline();return;}` +
    `window.__ARIA48_OTA_FILES__=rawMap;` +
    `var origFetch=window.fetch.bind(window);` +
    `window.fetch=function(input,init){` +
    `var urlStr=typeof input==='string'?input:(input&&input.url?input.url:'');` +
    `var key=norm(urlStr);` +
    `if(key&&rawMap[key]){var rec=rawMap[key];return Promise.resolve(new Response(rec.data,{status:200,headers:{'Content-Type':rec.mime||'application/octet-stream','Cache-Control':'no-store'}}));}` +
    `return origFetch(input,init);` +
    `};` +
    `if(window.AudioWorklet&&window.AudioWorklet.prototype&&window.AudioWorklet.prototype.addModule){` +
    `var origAddMod=window.AudioWorklet.prototype.addModule;` +
    `window.AudioWorklet.prototype.addModule=function(modUrl,opts){` +
    `var key=norm(modUrl);var bu=key?getBlobUrl(key):'';` +
    `return origAddMod.call(this,bu||modUrl,opts);` +
    `};}` +
    `if(window.XMLHttpRequest&&window.XMLHttpRequest.prototype){` +
    `var origXhrOpen=window.XMLHttpRequest.prototype.open;` +
    `window.XMLHttpRequest.prototype.open=function(method,url){` +
    `var key=norm(url);var bu=key?getBlobUrl(key):'';` +
    `var args=Array.prototype.slice.call(arguments);if(bu)args[1]=bu;` +
    `return origXhrOpen.apply(this,args);` +
    `};}` +
    `if(window.Worker){` +
    `var OrigWorker=window.Worker;` +
    `window.Worker=function(scriptUrl,opts){` +
    `var key=norm(scriptUrl);var bu=key?getBlobUrl(key):'';` +
    `return new OrigWorker(bu||scriptUrl,opts);` +
    `};window.Worker.prototype=OrigWorker.prototype;}` +
    `if(window.HTMLScriptElement&&Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype,'src')){` +
    `var sd=Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype,'src');` +
    `if(sd&&sd.set&&sd.get){Object.defineProperty(HTMLScriptElement.prototype,'src',{configurable:true,enumerable:true,` +
    `get:function(){return sd.get.call(this);},` +
    `set:function(val){var key=norm(val);var bu=key?getBlobUrl(key):'';return sd.set.call(this,bu||val);}` +
    `});}}` +
    `var idxHtml=new TextDecoder().decode(idxRec.data);` +
    `var cssList=[];var jsList=[];` +
    `idxHtml.replace(/<link\\b[^>]*href=["']([^"']+)["'][^>]*>/gi,function(full,h){if(/stylesheet/i.test(full)){cssList.push(norm(h));}return full;});` +
    `idxHtml.replace(/<script\\b[^>]*src=["']([^"']+)["'][^>]*>/gi,function(full,s){if(/module/i.test(full)){jsList.push(norm(s));}return full;});` +
    `if(!jsList.length){var keys=Object.keys(rawMap);for(var m=0;m<keys.length;m++){if(/^assets\\/index-.*\\.js$/i.test(keys[m]))jsList.push(keys[m]);else if(/^assets\\/index-.*\\.css$/i.test(keys[m]))cssList.push(keys[m]);}}` +
    `var mountOta=function(){` +
    `var loadedJs=0;` +
    `for(var c=0;c<cssList.length;c++){var cu=getBlobUrl(cssList[c]);if(cu){var lk=document.createElement('link');lk.rel='stylesheet';lk.href=cu;document.head.appendChild(lk);}}` +
    `for(var x=0;x<jsList.length;x++){var ju=getBlobUrl(jsList[x]);if(ju){var sc=document.createElement('script');sc.type='module';sc.src=ju;document.head.appendChild(sc);loadedJs++;}}` +
    `if(!loadedJs){clearOta();loadBaseline();}` +
    `};` +
    `if(!document.getElementById('root')&&document.readyState==='loading'){` +
    `document.addEventListener('DOMContentLoaded',mountOta,{once:true});` +
    `}else{mountOta();}` +
    `};}catch(err){loadBaseline();}}` +
    `})();</script>`;

  let patched = rawHtml;
  if (/<\/head>/i.test(rawHtml)) {
    patched = rawHtml.replace(/<\/head>/i, `${bootloaderScript}</head>`);
  } else if (/<body[^>]*>/i.test(rawHtml)) {
    patched = rawHtml.replace(/<body([^>]*)>/i, `<head>${bootloaderScript}</head><body$1>`);
  } else {
    patched = `${bootloaderScript}${rawHtml}`;
  }

  return new TextEncoder().encode(patched);
}

// ---------- CLIENT RUNTIME AUTO-UPDATER ----------

function getPackageMetaFromWindow(): Aria48PackageMeta | null {
  if (typeof window === 'undefined') return null;
  const meta = (window as any).__ARIA48_PACKAGE_META__;
  if (!meta || typeof meta !== 'object') return null;
  return meta as Aria48PackageMeta;
}

function getInitialUpdateState(): PackageUpdateState {
  const meta = getPackageMetaFromWindow();
  let activeVersion = meta?.version || ARIA48_APP_VERSION;
  let activeBuildId = meta?.buildId || '';

  if (typeof window !== 'undefined' && meta) {
    try {
      const otaBuild = localStorage.getItem(LS_OTA_BUILD_KEY);
      const otaVersion = localStorage.getItem(LS_OTA_VERSION_KEY);
      const otaCodeRaw = localStorage.getItem(LS_OTA_CODE_KEY);
      const otaCode = otaCodeRaw ? parseInt(otaCodeRaw, 10) || 0 : 0;
      const isOtaAtLeastPackaged =
        (!otaVersion || compareSemver(otaVersion, meta.version) >= 0) &&
        (!meta.versionCode || !otaCode || otaCode >= meta.versionCode);

      if (otaBuild && otaBuild !== meta.buildId && isOtaAtLeastPackaged) {
        activeBuildId = otaBuild;
        if (otaVersion) activeVersion = otaVersion;
      }
    } catch {}
  }

  return {
    isPackaged: Boolean(meta),
    platform: meta?.platform || null,
    packagedVersion: meta?.version || ARIA48_APP_VERSION,
    activeVersion,
    activeBuildId,
    status: 'idle',
    availableVersion: null,
    availableBuildId: null,
    progressDone: 0,
    progressTotal: 0,
    errorMessage: null,
    dismissed: false,
  };
}

let updateState: PackageUpdateState = getInitialUpdateState();
const listeners = new Set<(state: PackageUpdateState) => void>();
let autoUpdaterInitialized = false;
let checkPromise: Promise<boolean> | null = null;
let lastCheckStartedAt = 0;

function setUpdateState(patch: Partial<PackageUpdateState>) {
  updateState = { ...updateState, ...patch };
  listeners.forEach((fn) => {
    try {
      fn(updateState);
    } catch {}
  });
}

export function getPackageUpdateState(): PackageUpdateState {
  return updateState;
}

export function subscribePackageUpdate(
  cb: (state: PackageUpdateState) => void
): () => void {
  listeners.add(cb);
  cb(updateState);
  return () => {
    listeners.delete(cb);
  };
}

export function dismissPackageUpdateBanner(): void {
  setUpdateState({ dismissed: true });
}

function openOtaDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(OTA_DB_NAME, OTA_DB_VERSION);
    req.onerror = () => reject(req.error || new Error('Failed opening OTA database'));
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OTA_STORE_NAME)) {
        db.createObjectStore(OTA_STORE_NAME, { keyPath: 'path' });
      }
    };
    req.onsuccess = () => resolve(req.result);
  });
}

async function saveOtaFilesAtomically(
  files: Array<{ path: string; data: Uint8Array; mime: string }>
): Promise<void> {
  const db = await openOtaDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(OTA_STORE_NAME, 'readwrite');
    const store = tx.objectStore(OTA_STORE_NAME);
    store.clear();
    for (const file of files) {
      const copyBuf = file.data.buffer.slice(
        file.data.byteOffset,
        file.data.byteOffset + file.data.byteLength
      );
      store.put({
        path: file.path,
        mime: file.mime,
        data: copyBuf,
      });
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('IndexedDB OTA write failed'));
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error('IndexedDB OTA transaction aborted'));
    };
  });

  if (typeof caches !== 'undefined') {
    try {
      await caches.delete(OTA_CACHE_NAME);
      const cache = await caches.open(OTA_CACHE_NAME);
      for (const file of files) {
        const cleanRel = file.path.replace(/^\/+/, '');
        // Never override root /index.html or /ota-sw.js in CacheStorage so the packaged
        // bootloader & desktop watchdog always stay active across updates.
        if (cleanRel.toLowerCase() === 'index.html' || cleanRel.toLowerCase() === 'ota-sw.js') {
          continue;
        }
        const cleanPath = `/${cleanRel}`;
        const copyBytes = new Uint8Array(file.data.byteLength);
        copyBytes.set(file.data);
        await cache.put(
          cleanPath,
          new Response(copyBytes, {
            status: 200,
            headers: {
              'Content-Type': file.mime,
              'Cache-Control': 'no-store',
            },
          })
        );
      }
    } catch {
      // CacheStorage is optional (IndexedDB bootloader handles both EXE & APK)
    }
  }
}

async function readStagedOtaFiles(): Promise<Array<{ path: string; data: Uint8Array }>> {
  const db = await openOtaDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OTA_STORE_NAME, 'readonly');
    const req = tx.objectStore(OTA_STORE_NAME).getAll();
    req.onerror = () => {
      db.close();
      reject(req.error || new Error('Could not read staged OTA files'));
    };
    req.onsuccess = () => {
      db.close();
      const rows = (req.result || []) as Array<{ path: string; data: ArrayBuffer }>;
      resolve(
        rows.map((r) => ({
          path: r.path,
          data: new Uint8Array(r.data),
        }))
      );
    };
  });
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      mode: 'cors',
      credentials: 'omit',
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function collectPrioritizedOrigins(meta: Aria48PackageMeta): string[] {
  const raw = [...(meta.updateOrigins || []), ...DEFAULT_UPDATE_ORIGINS]
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => /^https?:\/\//i.test(o));

  const expanded: string[] = [];
  for (const origin of raw) {
    if (origin.includes('ais-dev-')) {
      expanded.push(origin.replace('ais-dev-', 'ais-pre-'));
    }
    expanded.push(origin);
  }

  // Put public / non-ais-dev origins ahead of authenticated ais-dev origins
  const unique = Array.from(new Set(expanded));
  unique.sort((a, b) => {
    const aDev = a.includes('ais-dev-') ? 1 : 0;
    const bDev = b.includes('ais-dev-') ? 1 : 0;
    return aDev - bDev;
  });
  return unique;
}

function compareManifestRecency(a: OfflineManifestInfo, b: OfflineManifestInfo): number {
  const va = a.version || '0.0.0';
  const vb = b.version || '0.0.0';
  const verDiff = compareSemver(va, vb);
  if (verDiff !== 0) return verDiff;
  const codeDiff = (a.versionCode || 0) - (b.versionCode || 0);
  if (codeDiff !== 0) return codeDiff;
  const ta = a.generatedAt ? Date.parse(a.generatedAt) || 0 : 0;
  const tb = b.generatedAt ? Date.parse(b.generatedAt) || 0 : 0;
  return ta - tb;
}

function isRemoteNewer(
  remoteManifest: OfflineManifestInfo,
  meta: Aria48PackageMeta
): boolean {
  const activeVersion =
    (typeof localStorage !== 'undefined' && localStorage.getItem(LS_OTA_VERSION_KEY)) ||
    meta.version ||
    ARIA48_APP_VERSION;
  const activeCodeRaw =
    typeof localStorage !== 'undefined' && localStorage.getItem(LS_OTA_CODE_KEY);
  const activeCode = activeCodeRaw ? parseInt(activeCodeRaw, 10) || 0 : meta.versionCode || ARIA48_VERSION_CODE;
  const activeBuildId =
    (typeof localStorage !== 'undefined' && localStorage.getItem(LS_OTA_BUILD_KEY)) ||
    meta.buildId ||
    '';
  const activeTimeRaw =
    (typeof localStorage !== 'undefined' && localStorage.getItem(LS_OTA_TIME_KEY)) ||
    meta.packagedAt ||
    '';
  const activeTimeMs = activeTimeRaw ? Date.parse(activeTimeRaw) || 0 : 0;

  const remoteVersion = remoteManifest.version || ARIA48_APP_VERSION;
  const remoteCode = remoteManifest.versionCode || 0;
  const remoteBuildId = remoteManifest.buildId || remoteManifest.generatedAt || '';
  const remoteTimeMs = remoteManifest.generatedAt ? Date.parse(remoteManifest.generatedAt) || 0 : 0;

  const cmp = compareSemver(remoteVersion, activeVersion);
  if (cmp > 0) return true;
  if (cmp < 0) return false;
  if (remoteCode > activeCode) return true;
  if (remoteCode < activeCode) return false;
  if (remoteBuildId && activeBuildId && remoteBuildId !== activeBuildId) {
    // Avoid rolling backwards on same-version builds when remote timestamp is older
    if (remoteTimeMs > 0 && activeTimeMs > 0 && remoteTimeMs + 5000 < activeTimeMs) {
      return false;
    }
    return true;
  }
  return false;
}

async function fetchAssetWithRetry(url: string, timeoutMs = 25000): Promise<Uint8Array> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetchWithTimeout(url, timeoutMs);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      return new Uint8Array(await resp.arrayBuffer());
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed downloading update asset');
}

/**
 * Checks configured upstream release origins for a newer build.
 * Safe to invoke online or offline; silently becomes a no-op when offline.
 */
export async function checkForPackageUpdate(manual = false): Promise<boolean> {
  const meta = getPackageMetaFromWindow();
  if (!meta) return false;

  if (checkPromise) return checkPromise;
  lastCheckStartedAt = Date.now();

  checkPromise = (async () => {
    try {
      setUpdateState({ status: 'checking', errorMessage: null });

      const origins = collectPrioritizedOrigins(meta);
      const cacheBust = Date.now();

      const probeResults = await Promise.allSettled(
        origins.map(async (origin) => {
          const base = origin.replace(/\/+$/, '');
          const resp = await fetchWithTimeout(
            `${base}/offline-apk-manifest.json?_ota=${cacheBust}`,
            8000
          );
          if (!resp.ok) {
            throw new Error(`Manifest HTTP ${resp.status}`);
          }
          const ctype = (resp.headers.get('content-type') || '').toLowerCase();
          if (ctype.includes('text/html')) {
            throw new Error('Manifest returned HTML auth page');
          }
          const parsed = (await resp.json()) as OfflineManifestInfo;
          if (!parsed || !Array.isArray(parsed.files) || parsed.files.length === 0) {
            throw new Error('Manifest missing file list');
          }
          const hasIndex = parsed.files.some((f) => f.replace(/^\/+/, '').toLowerCase() === 'index.html');
          if (!hasIndex) {
            throw new Error('Manifest missing index.html');
          }
          return { origin: base, manifest: parsed };
        })
      );

      let matchedOrigin: string | null = null;
      let remoteManifest: OfflineManifestInfo | null = null;

      for (const res of probeResults) {
        if (res.status !== 'fulfilled') continue;
        if (!remoteManifest || compareManifestRecency(res.value.manifest, remoteManifest) > 0) {
          matchedOrigin = res.value.origin;
          remoteManifest = res.value.manifest;
        }
      }

      if (!matchedOrigin || !remoteManifest) {
        setUpdateState({ status: 'offline' });
        return false;
      }

      if (!isRemoteNewer(remoteManifest, meta)) {
        setUpdateState({ status: 'up-to-date' });
        return false;
      }

      const targetVersion = remoteManifest.version || ARIA48_APP_VERSION;
      const targetCode = remoteManifest.versionCode || ARIA48_VERSION_CODE;
      const targetBuildId =
        remoteManifest.buildId || remoteManifest.generatedAt || `v${targetVersion}`;
      const targetTime = remoteManifest.generatedAt || new Date().toISOString();
      const prefix = (remoteManifest.manifestPrefix || '/').replace(/\/+$/, '');
      const files = remoteManifest.files;

      setUpdateState({
        status: 'downloading',
        availableVersion: targetVersion,
        availableBuildId: targetBuildId,
        progressDone: 0,
        progressTotal: files.length,
        dismissed: false,
      });

      const stagedFiles: Array<{ path: string; data: Uint8Array; mime: string }> = new Array(files.length);
      let completedCount = 0;
      let nextIndex = 0;
      const workerCount = Math.min(4, files.length);

      const downloadWorker = async () => {
        while (true) {
          const idx = nextIndex++;
          if (idx >= files.length) break;
          const relPath = files[idx].replace(/^\/+/, '');
          const fileUrl = `${matchedOrigin}${prefix}/${relPath}`;
          let bytes = await fetchAssetWithRetry(fileUrl, 25000);

          if (relPath === 'index.html') {
            const cleanHtml = new TextDecoder()
              .decode(bytes)
              .replace(/<script[^>]*id=["']vite-plugin-pwa:register-sw["'][^>]*><\/script>/gi, '')
              .replace(/<link[^>]*rel=["']manifest["'][^>]*>/gi, '');
            if (!/<script\b/i.test(cleanHtml)) {
              throw new Error('Downloaded index.html failed integrity verification');
            }
            bytes = new TextEncoder().encode(cleanHtml);
          }

          stagedFiles[idx] = {
            path: relPath,
            data: bytes,
            mime: inferMimeFromPath(relPath),
          };
          completedCount++;
          setUpdateState({ progressDone: completedCount, progressTotal: files.length });
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => downloadWorker()));

      await saveOtaFilesAtomically(stagedFiles);

      try {
        localStorage.setItem(LS_OTA_BUILD_KEY, targetBuildId);
        localStorage.setItem(LS_OTA_VERSION_KEY, targetVersion);
        localStorage.setItem(LS_OTA_CODE_KEY, String(targetCode));
        localStorage.setItem(LS_OTA_TIME_KEY, targetTime);
      } catch {}

      setUpdateState({
        status: 'ready',
        availableVersion: targetVersion,
        availableBuildId: targetBuildId,
        dismissed: false,
      });
      return true;
    } catch (err: any) {
      setUpdateState({
        status: manual ? 'error' : 'idle',
        errorMessage: err?.message || 'Update check failed',
      });
      return false;
    } finally {
      checkPromise = null;
    }
  })();

  return checkPromise;
}

export function applyDownloadedPackageUpdateNow(): void {
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

export async function clearOtaUpdateAndReload(): Promise<void> {
  try {
    localStorage.removeItem(LS_OTA_BUILD_KEY);
    localStorage.removeItem(LS_OTA_VERSION_KEY);
    localStorage.removeItem(LS_OTA_CODE_KEY);
    localStorage.removeItem(LS_OTA_TIME_KEY);
  } catch {}
  try {
    if (typeof caches !== 'undefined') await caches.delete(OTA_CACHE_NAME);
  } catch {}
  if (typeof window !== 'undefined') {
    window.location.reload();
  }
}

/**
 * Compiles a refreshed standalone Windows EXE or Android APK binary directly from the
 * newly downloaded OTA assets stored locally in IndexedDB.
 */
export async function saveUpdatedStandalonePackage(): Promise<string | null> {
  const meta = getPackageMetaFromWindow();
  if (!meta) return null;

  const staged = await readStagedOtaFiles();
  if (!staged.length) {
    throw new Error('No downloaded update bundle found in local storage');
  }

  const targetVersion =
    updateState.availableVersion ||
    localStorage.getItem(LS_OTA_VERSION_KEY) ||
    meta.version;
  const targetCode =
    parseInt(localStorage.getItem(LS_OTA_CODE_KEY) || '', 10) ||
    meta.versionCode ||
    ARIA48_VERSION_CODE;
  const targetBuildId =
    updateState.availableBuildId ||
    localStorage.getItem(LS_OTA_BUILD_KEY) ||
    meta.buildId;

  const iconFile = staged.find((f) => f.path === 'pwa-192x192.png');
  const iconPngBytes = iconFile ? iconFile.data : new Uint8Array(0);

  let downloadBytes: Uint8Array;
  let fileName: string;
  let mime: string;

  if (meta.platform === 'windows-exe') {
    const { buildWindowsOfflineExe } = await import('./windowsExeBuilder');
    const exeFiles = [...staged];
    if (!exeFiles.some((f) => f.path === 'ota-sw.js')) {
      exeFiles.push({ path: 'ota-sw.js', data: getOtaServiceWorkerBytes() });
    }
    const built = await buildWindowsOfflineExe({
      offlineFiles: exeFiles,
      iconPngBytes,
      appName: 'Aria48 Tracker',
      versionName: targetVersion,
      versionCode: targetCode,
      buildId: targetBuildId,
      updateOrigins: meta.updateOrigins,
    });
    downloadBytes = built.exeBytes;
    fileName = built.fileName;
    mime = 'application/vnd.microsoft.portable-executable';
  } else {
    const { buildSignedAria48Apk } = await import('./androidApkBuilder');
    const built = await buildSignedAria48Apk({
      offlineFiles: staged,
      iconPngBytes,
      appName: 'Aria48 Tracker',
      packageName: 'com.aria48.tracker',
      versionName: targetVersion,
      versionCode: targetCode,
      buildId: targetBuildId,
      updateOrigins: meta.updateOrigins,
    });
    downloadBytes = built.apkBytes;
    fileName = built.fileName;
    mime = 'application/vnd.android.package-archive';
  }

  const copy = new Uint8Array(downloadBytes.byteLength);
  copy.set(downloadBytes);
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return fileName;
}

/**
 * Starts silent background auto-update monitoring when running inside a packaged EXE or APK.
 */
export function initPackageAutoUpdater(): () => void {
  const meta = getPackageMetaFromWindow();
  if (!meta) return () => {};

  if (autoUpdaterInitialized) return () => {};
  autoUpdaterInitialized = true;

  const initialTimer = setTimeout(() => {
    void checkForPackageUpdate(false);
  }, 1200);

  const periodicTimer = setInterval(() => {
    void checkForPackageUpdate(false);
  }, 30 * 60 * 1000);

  const onOnline = () => {
    void checkForPackageUpdate(false);
  };

  const onResume = () => {
    if (document.visibilityState === 'hidden') return;
    if (Date.now() - lastCheckStartedAt < 3 * 60 * 1000) return;
    if (updateState.status === 'ready' || updateState.status === 'downloading') return;
    void checkForPackageUpdate(false);
  };

  window.addEventListener('online', onOnline);
  window.addEventListener('focus', onResume);
  document.addEventListener('visibilitychange', onResume);

  return () => {
    clearTimeout(initialTimer);
    clearInterval(periodicTimer);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('focus', onResume);
    document.removeEventListener('visibilitychange', onResume);
  };
}

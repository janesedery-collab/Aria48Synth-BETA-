import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { build, defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

function readAppVersionMeta(rootDir: string): { version: string; versionCode: number } {
  const versionFile = path.join(rootDir, 'src', 'utils', 'appVersion.ts');
  let version = '2.7.0';
  let versionCode = 270;
  try {
    const src = fs.readFileSync(versionFile, 'utf-8');
    const vMatch = src.match(/ARIA48_APP_VERSION\s*=\s*['"]([^'"]+)['"]/);
    if (vMatch?.[1]) version = vMatch[1];
    const cMatch = src.match(/ARIA48_VERSION_CODE\s*=\s*(\d+)/);
    if (cMatch?.[1]) versionCode = parseInt(cMatch[1], 10) || versionCode;
  } catch {
    // Fallback to default version constants
  }
  return { version, versionCode };
}

function computeDistBuildId(distDir: string, files: string[], version: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(version);
  for (const rel of files) {
    hash.update('|');
    hash.update(rel);
    hash.update(':');
    try {
      const fullPath = path.join(distDir, rel);
      const buf = fs.readFileSync(fullPath);
      hash.update(buf);
    } catch {
      hash.update('0');
    }
  }
  return hash.digest('hex').slice(0, 16);
}

function collectOfflineDistFiles(distDir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(distDir)) return results;

  const walk = (dir: string, relBase: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
      // Exclude non-runtime archive/video folders and SW/manifest build meta
      if (
        relPath === 'assets/aistudio' ||
        relPath.startsWith('assets/aistudio/') ||
        relPath === 'offline-apk-manifest.json' ||
        relPath === 'firebase-applet-config.json' ||
        relPath === 'firebase-blueprint.json' ||
        relPath === 'sw.js' ||
        relPath === 'registerSW.js' ||
        relPath.startsWith('workbox-')
      ) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile()) {
        results.push(relPath);
      }
    }
  };

  walk(distDir, '');
  results.sort();
  return results;
}

function getLatestSourceMtimeMs(rootDir: string): number {
  let latest = 0;
  const check = (p: string) => {
    if (!fs.existsSync(p)) return;
    const st = fs.statSync(p);
    if (st.isFile()) {
      if (st.mtimeMs > latest) latest = st.mtimeMs;
    } else if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) {
        if (name === 'aistudio' || name === 'node_modules' || name === 'dist' || name === 'dev-dist') continue;
        check(path.join(p, name));
      }
    }
  };
  check(path.join(rootDir, 'index.html'));
  check(path.join(rootDir, 'vite.config.ts'));
  check(path.join(rootDir, 'src'));
  check(path.join(rootDir, 'public'));
  return latest;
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
};

function applyCorsHeaders(res: { setHeader: (k: string, v: string) => void }) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function aria48OfflineApkBundlePlugin(rootDir: string): Plugin {
  const distDir = path.join(rootDir, 'dist');
  const manifestPath = path.join(distDir, 'offline-apk-manifest.json');
  let activeBuildPromise: Promise<void> | null = null;

  const ensureFreshDistForDev = async () => {
    let needsBuild = !fs.existsSync(manifestPath) || !fs.existsSync(path.join(distDir, 'index.html'));
    if (!needsBuild) {
      const manifestMtime = fs.statSync(manifestPath).mtimeMs;
      const srcMtime = getLatestSourceMtimeMs(rootDir);
      if (srcMtime > manifestMtime) {
        needsBuild = true;
      }
    }
    if (!needsBuild) return;

    if (!activeBuildPromise) {
      activeBuildPromise = build({
        configFile: path.join(rootDir, 'vite.config.ts'),
        logLevel: 'warn',
      })
        .then(() => undefined)
        .finally(() => {
          activeBuildPromise = null;
        });
    }
    await activeBuildPromise;
  };

  return {
    name: 'aria48-offline-apk-bundle',
    closeBundle() {
      if (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, 'index.html'))) return;
      const files = collectOfflineDistFiles(distDir);
      const { version, versionCode } = readAppVersionMeta(rootDir);
      const buildId = computeDistBuildId(distDir, files, version);
      fs.writeFileSync(
        manifestPath,
        JSON.stringify(
          {
            version,
            versionCode,
            buildId,
            generatedAt: new Date().toISOString(),
            manifestPrefix: '/',
            files,
          },
          null,
          2
        )
      );
    },
    configureServer(server) {
      server.middlewares.use('/offline-apk-manifest.json', async (req, res, next) => {
        applyCorsHeaders(res);
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }
        try {
          await ensureFreshDistForDev();
          const raw = fs.readFileSync(manifestPath, 'utf-8');
          const parsed = JSON.parse(raw);
          parsed.manifestPrefix = '/__offline_dist/';
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.end(JSON.stringify(parsed));
        } catch (err) {
          next(err);
        }
      });

      server.middlewares.use('/__offline_dist', (req, res, next) => {
        applyCorsHeaders(res);
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.end();
          return;
        }
        const cleanReqUrl = (req.url || '/').split('?')[0].replace(/^\/+/, '');
        if (!cleanReqUrl || cleanReqUrl.includes('..')) {
          res.statusCode = 400;
          res.end('Invalid path');
          return;
        }
        const resolved = path.resolve(distDir, cleanReqUrl);
        if (!resolved.startsWith(distDir + path.sep) && resolved !== distDir) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          next();
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        res.statusCode = 200;
        res.setHeader('Content-Type', MIME_BY_EXT[ext] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        fs.createReadStream(resolved).pipe(res);
      });
    },
  };
}

function isBlockedConfigRequest(
  rawUrl: string | undefined,
  headers: Record<string, string | string[] | undefined>,
  isDevServer: boolean
): boolean {
  const url = rawUrl || '/';
  const pathname = url.split('?')[0].toLowerCase();

  // Always block sensitive repo/config/rule files over HTTP
  if (
    pathname === '/.env' ||
    pathname.startsWith('/.env.') ||
    pathname === '/.git' ||
    pathname.startsWith('/.git/') ||
    pathname === '/.private' ||
    pathname.startsWith('/.private/') ||
    pathname === '/firestore.rules' ||
    pathname === '/firebase-blueprint.json' ||
    pathname === '/firebase-applet-config.xml' ||
    pathname === '/metadata.json' ||
    pathname === '/package.json' ||
    pathname === '/package-lock.json' ||
    pathname === '/tsconfig.json' ||
    pathname.endsWith('.secret.json') ||
    pathname.includes('firebase-adminsdk') ||
    pathname.includes('serviceaccount')
  ) {
    return true;
  }

  // Block direct downloads of firebase-applet-config.json;
  // in dev mode, only allow Vite's internal ESM module import requests.
  if (pathname === '/firebase-applet-config.json' || pathname.endsWith('/firebase-applet-config.json')) {
    if (!isDevServer) return true;
    const secFetchDest = String(headers['sec-fetch-dest'] || '').toLowerCase();
    const isViteEsmImport = secFetchDest === 'script' || url.includes('?import') || url.includes('&import');
    return !isViteEsmImport;
  }

  return false;
}

function aria48ConfigGuardPlugin(rootDir: string): Plugin {
  const VIRTUAL_FIREBASE_CFG_ID = '\0aria48:firebase-config';
  const privateConfigPath = path.join(rootDir, '.private', 'firebase-applet-config.json');
  const rootConfigPath = path.join(rootDir, 'firebase-applet-config.json');

  return {
    name: 'aria48-config-guard',
    resolveId(source) {
      if (
        source === '../../firebase-applet-config.json' ||
        source === './firebase-applet-config.json' ||
        source === '/firebase-applet-config.json'
      ) {
        if (fs.existsSync(privateConfigPath)) {
          return privateConfigPath;
        }
        if (fs.existsSync(rootConfigPath)) {
          return null; // Use standard resolution to root firebase-applet-config.json
        }
        // GitHub/CI fallback when firebase-applet-config.json is excluded by .gitignore
        return VIRTUAL_FIREBASE_CFG_ID;
      }
      return null;
    },
    load(id) {
      if (id !== VIRTUAL_FIREBASE_CFG_ID) return null;
      const fallbackConfig = {
        projectId: process.env.VITE_FIREBASE_PROJECT_ID || '',
        appId: process.env.VITE_FIREBASE_APP_ID || '',
        apiKey: process.env.VITE_FIREBASE_API_KEY || '',
        authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || '',
        firestoreDatabaseId: process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || '',
        storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || '',
        messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
        measurementId: '',
        oAuthClientId: process.env.VITE_FIREBASE_OAUTH_CLIENT_ID || '',
        recaptchaSiteKey: '',
      };
      return `export default ${JSON.stringify(fallbackConfig)};`;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (isBlockedConfigRequest(req.url, req.headers, true)) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('403 Forbidden');
          return;
        }
        next();
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (isBlockedConfigRequest(req.url, req.headers, false)) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('403 Forbidden');
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      aria48ConfigGuardPlugin(__dirname),
      aria48OfflineApkBundlePlugin(__dirname),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'favicon.ico',
          'apple-touch-icon.png',
          'icon.svg',
          'wasm/aria_furnace_all.js',
          'wasm/aria_furnace_all.wasm',
          'sunvox/sunvox.js',
          'sunvox/sunvox_lib_loader.js',
          'sunvox/sunvox.wasm',
        ],
        manifest: {
          id: '/',
          name: 'Aria48 Tracker - Chiptune & MIDI Studio',
          short_name: 'Aria48',
          description: 'Universal 48-channel chiptune, MIDI, SoundFont2/SFE, WebSID & SunVox 2.1.4 WASM workstation.',
          theme_color: '#09090b',
          background_color: '#09090b',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          skipWaiting: true,
          clientsClaim: true,
          maximumFileSizeToCacheInBytes: 24 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,wasm,woff,woff2}'],
          globIgnores: ['**/assets/aistudio/**', '**/offline-apk-manifest.json'],
          navigateFallbackDenylist: [/^\/privacy\.html$/, /^\/terms\.html$/],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'cdn-synth-cache',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    optimizeDeps: {
      include: [
        'react',
        'react-dom',
        'lucide-react',
        'fflate',
        'three',
        'motion/react',
        'spessasynth_core',
        'spessasynth_lib',
        'webaudio-tinysynth',
        'firebase/app',
        'firebase/auth',
        'firebase/firestore',
      ],
    },
    build: {
      target: ['es2022', 'chrome120', 'edge120', 'firefox120', 'safari17.4'],
      cssTarget: ['chrome120', 'edge120', 'firefox120', 'safari17.4'],
      sourcemap: false,
      reportCompressedSize: false,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          manualChunks: {
            react: ['react', 'react-dom'],
            firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore'],
            icons: ['lucide-react'],
            synth: ['spessasynth_core', 'spessasynth_lib', 'webaudio-tinysynth'],
            three: ['three'],
            motion: ['motion/react'],
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Private-Network': 'true',
      },
    },
    preview: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Private-Network': 'true',
      },
    },
  };
});

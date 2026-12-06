import React, { useState } from 'react';
import {
  X,
  Download,
  Share2,
  Smartphone,
  Monitor,
  Check,
  Copy,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { buildSignedAria48Apk, OfflineBundleAsset } from '../utils/androidApkBuilder';
import { buildWindowsOfflineExe } from '../utils/windowsExeBuilder';
import {
  ARIA48_APP_VERSION,
  ARIA48_VERSION_CODE,
  OfflineManifestInfo,
  resolveUpdateOrigins,
} from '../utils/appVersion';
import { getOtaServiceWorkerBytes } from '../utils/packageAutoUpdater';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface ShareApkModalProps {
  isOpen: boolean;
  onClose: () => void;
  trackTitle?: string | null;
}

export default function ShareApkModal({ isOpen, onClose, trackTitle }: ShareApkModalProps) {
  const [copied, setCopied] = useState(false);

  const [isGeneratingApk, setIsGeneratingApk] = useState(false);
  const [apkProgressLabel, setApkProgressLabel] = useState<string>('');
  const [apkDownloadSuccess, setApkDownloadSuccess] = useState(false);
  const [apkBundledInfo, setApkBundledInfo] = useState<{ files: number; sizeMb: string } | null>(null);
  const [apkError, setApkError] = useState<string | null>(null);

  const [isGeneratingExe, setIsGeneratingExe] = useState(false);
  const [exeProgressLabel, setExeProgressLabel] = useState<string>('');
  const [exeDownloadSuccess, setExeDownloadSuccess] = useState(false);
  const [exeBundledInfo, setExeBundledInfo] = useState<{ files: number; sizeMb: string } | null>(null);
  const [exeError, setExeError] = useState<string | null>(null);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const currentUrl =
    typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.origin)
      ? `${window.location.origin}/`
      : 'https://aria48-tracker.app/';

  const handleCopyLink = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(currentUrl);
      } else {
        const input = document.createElement('input');
        input.value = currentUrl;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch (e) {
      console.log('Copy failed:', e);
    }
  };

  const handleNativeShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Aria48 Tracker - Universal Chiptune & MIDI Workstation',
          text: `Open Aria48 Tracker with 16 HTML5 oscilloscopes, spressasynth_core SF2/SFE SoundFonts, WebSID, and SunVox 2.1.4 WASM!${trackTitle ? ` Now playing: ${trackTitle}` : ''}`,
          url: currentUrl,
        });
      } catch (e) {
        console.log('Share canceled or failed:', e);
      }
    } else {
      void handleCopyLink();
    }
  };

  const loadOfflineBundle = async (
    onProgress: (label: string) => void
  ): Promise<{
    offlineFiles: OfflineBundleAsset[];
    iconPngBytes: Uint8Array;
    version: string;
    versionCode: number;
    buildId: string;
    updateOrigins: string[];
  }> => {
    const manifestResp = await fetch('/offline-apk-manifest.json', { cache: 'no-store' });
    if (!manifestResp.ok) {
      throw new Error(`Could not load offline bundle manifest (${manifestResp.status})`);
    }
    const manifest = (await manifestResp.json()) as OfflineManifestInfo;
    if (!manifest.files || manifest.files.length === 0) {
      throw new Error('Offline bundle manifest returned no files');
    }

    const prefix = manifest.manifestPrefix || '/';
    const offlineFiles: OfflineBundleAsset[] = [];

    for (let i = 0; i < manifest.files.length; i++) {
      const relPath = manifest.files[i];
      onProgress(`Packing offline assets (${i + 1}/${manifest.files.length})...`);
      const assetUrl = `${prefix.replace(/\/+$/, '')}/${relPath.replace(/^\/+/, '')}`;
      const assetResp = await fetch(assetUrl, { cache: 'no-store' });
      if (!assetResp.ok) {
        throw new Error(`Failed bundling offline asset ${relPath} (${assetResp.status})`);
      }
      const bytes: Uint8Array = new Uint8Array(await assetResp.arrayBuffer());
      offlineFiles.push({ path: relPath, data: bytes });
    }

    let iconPngBytes: Uint8Array = new Uint8Array(0);
    const bundledIcon = offlineFiles.find((f) => f.path === 'pwa-192x192.png');
    if (bundledIcon) {
      iconPngBytes = bundledIcon.data;
    } else {
      try {
        const iconResp = await fetch('/pwa-192x192.png');
        if (iconResp.ok) {
          iconPngBytes = new Uint8Array(await iconResp.arrayBuffer());
        }
      } catch {}
    }

    const version = manifest.version || ARIA48_APP_VERSION;
    const versionCode = manifest.versionCode || ARIA48_VERSION_CODE;
    const buildId = manifest.buildId || manifest.generatedAt || `v${version}`;
    const updateOrigins = resolveUpdateOrigins(
      typeof window !== 'undefined' ? window.location.origin : undefined
    );

    return { offlineFiles, iconPngBytes, version, versionCode, buildId, updateOrigins };
  };

  const triggerBlobDownload = (bytes: Uint8Array, mimeType: string, fileName: string) => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  /**
   * Compiles a 100% offline signed Android APK with automatic OTA update support,
   * fixed touch/click detectors, and full WebAudio/WASM/AudioWorklet runtime inside assets/www/.
   */
  const handleDownloadApk = async () => {
    setIsGeneratingApk(true);
    setApkDownloadSuccess(false);
    setApkError(null);
    setApkBundledInfo(null);
    setApkProgressLabel('Preparing offline app bundle...');

    try {
      const { offlineFiles, iconPngBytes, version, versionCode, buildId, updateOrigins } =
        await loadOfflineBundle(setApkProgressLabel);
      setApkProgressLabel('Compiling Dalvik DEX & signing APK...');
      const { apkBytes, fileName, bundledFilesCount } = await buildSignedAria48Apk({
        offlineFiles,
        iconPngBytes,
        appName: 'Aria48 Tracker',
        packageName: 'com.aria48.tracker',
        versionName: version,
        versionCode,
        buildId,
        updateOrigins,
      });

      triggerBlobDownload(apkBytes, 'application/vnd.android.package-archive', fileName);

      setApkBundledInfo({
        files: bundledFilesCount,
        sizeMb: (apkBytes.byteLength / (1024 * 1024)).toFixed(2),
      });
      setIsGeneratingApk(false);
      setApkProgressLabel('');
      setApkDownloadSuccess(true);
    } catch (e: any) {
      console.warn('Offline APK generation failed:', e);
      setApkError(e?.message || 'Could not compile offline signed APK package');
      setIsGeneratingApk(false);
      setApkProgressLabel('');
    }
  };

  /**
   * Compiles a standalone 64-bit Windows 10 & Windows 11 PE32+ executable (.exe)
   * with automatic OTA update support and all compressed Aria48 Tracker web/WASM assets.
   */
  const handleDownloadWindowsExe = async () => {
    setIsGeneratingExe(true);
    setExeDownloadSuccess(false);
    setExeError(null);
    setExeBundledInfo(null);
    setExeProgressLabel('Preparing Windows offline bundle...');

    try {
      const { offlineFiles, iconPngBytes, version, versionCode, buildId, updateOrigins } =
        await loadOfflineBundle(setExeProgressLabel);
      const exeFiles = [...offlineFiles];
      if (!exeFiles.some((f) => f.path.replace(/^\/+/, '').toLowerCase() === 'ota-sw.js')) {
        exeFiles.push({ path: 'ota-sw.js', data: getOtaServiceWorkerBytes() });
      }
      setExeProgressLabel('Compiling Windows x64 PE32+ executable...');
      const { exeBytes, fileName, bundledFilesCount } = await buildWindowsOfflineExe({
        offlineFiles: exeFiles,
        iconPngBytes,
        appName: 'Aria48 Tracker',
        versionName: version,
        versionCode,
        buildId,
        updateOrigins,
      });

      triggerBlobDownload(exeBytes, 'application/vnd.microsoft.portable-executable', fileName);

      setExeBundledInfo({
        files: bundledFilesCount,
        sizeMb: (exeBytes.byteLength / (1024 * 1024)).toFixed(2),
      });
      setIsGeneratingExe(false);
      setExeProgressLabel('');
      setExeDownloadSuccess(true);
    } catch (e: any) {
      console.warn('Offline Windows EXE generation failed:', e);
      setExeError(e?.message || 'Could not compile offline Windows x64 executable');
      setIsGeneratingExe(false);
      setExeProgressLabel('');
    }
  };

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 bg-black/85 z-50 flex items-center justify-center p-4 backdrop-blur-md font-mono select-none overflow-y-auto">
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 12 }}
          transition={{ duration: 0.18 }}
          className="bg-zinc-950 border border-zinc-800 rounded-2xl max-w-xl w-full max-h-[92vh] overflow-y-auto p-6 text-zinc-100 shadow-2xl flex flex-col gap-5 relative"
        >
          {/* Modal Header */}
          <div className="flex items-center justify-between border-b border-zinc-800 pb-3.5">
            <div>
              <h2 className="text-base font-bold tracking-tight text-white">
                Offline Desktop &amp; Mobile Packages
              </h2>
              <p className="text-xs text-zinc-400 font-sans mt-0.5">
                Self-contained builds · Works completely offline without login
              </p>
            </div>

            <button
              onClick={onClose}
              aria-label="Close offline packages dialog"
              className="p-2 text-zinc-400 hover:text-white hover:bg-zinc-900 rounded-lg transition cursor-pointer shrink-0"
            >
              <X size={18} />
            </button>
          </div>

          {/* 1. Offline Windows 10 & 11 EXE Section */}
          <div className="bg-zinc-900/70 border border-cyan-500/30 rounded-xl p-4 flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="p-2 bg-cyan-950/70 border border-cyan-500/40 rounded-lg text-cyan-300 shrink-0 mt-0.5">
                  <Monitor size={18} />
                </div>
                <div>
                  <div className="text-xs font-bold text-cyan-300 tabular-nums">
                    Aria48Tracker-v{ARIA48_APP_VERSION}-win-x64-offline.exe
                  </div>
                  <div className="text-[11px] text-zinc-400 font-sans mt-0.5">
                    Windows 10 &amp; Windows 11 · Standalone Executable · Auto-Updates Online
                  </div>
                </div>
              </div>
            </div>

            <p className="text-xs text-zinc-400 font-sans leading-relaxed">
              Native 64-bit Windows desktop binary bundling the full studio, Impulse Tracker &amp; TinySynth engines, WASM synths, and an automatic updater that syncs new releases when online while remaining 100% offline-capable.
            </p>

            {exeError && (
              <div className="text-xs font-sans text-red-300 bg-red-950/50 border border-red-700/60 rounded-lg px-3 py-2">
                {exeError}
              </div>
            )}

            {exeDownloadSuccess && exeBundledInfo && (
              <div className="text-xs font-mono tabular-nums text-cyan-200 bg-cyan-950/40 border border-cyan-700/50 rounded-lg px-3 py-2">
                Compiled {exeBundledInfo.files} offline assets into {exeBundledInfo.sizeMb} MB Windows executable.
              </div>
            )}

            <button
              id="modal-download-exe-btn"
              onClick={() => void handleDownloadWindowsExe()}
              disabled={isGeneratingExe || isGeneratingApk}
              className="w-full py-2.5 px-4 bg-cyan-600 hover:bg-cyan-500 active:bg-cyan-700 text-white font-bold rounded-lg text-xs tracking-wide transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {isGeneratingExe ? (
                <>
                  <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>{exeProgressLabel || 'Packaging Windows EXE...'}</span>
                </>
              ) : exeDownloadSuccess ? (
                <>
                  <Check size={15} />
                  <span>Windows 10/11 EXE Downloaded</span>
                </>
              ) : (
                <>
                  <Download size={15} />
                  <span>Download Offline Windows 10/11 EXE (.exe)</span>
                </>
              )}
            </button>
          </div>

          {/* 2. Offline Android APK Section (Updated v2.5.0) */}
          <div className="bg-zinc-900/70 border border-emerald-500/30 rounded-xl p-4 flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="p-2 bg-emerald-950/70 border border-emerald-500/40 rounded-lg text-emerald-300 shrink-0 mt-0.5">
                  <Smartphone size={18} />
                </div>
                <div>
                  <div className="text-xs font-bold text-emerald-300 tabular-nums">
                    Aria48Tracker-v{ARIA48_APP_VERSION}-offline.apk
                  </div>
                  <div className="text-[11px] text-zinc-400 font-sans mt-0.5">
                    Android API 21–33 · Signed v1/v2 · Touch Fixes + Auto-Updates
                  </div>
                </div>
              </div>
            </div>

            <p className="text-xs text-zinc-400 font-sans leading-relaxed">
              Includes Android WebView tap recovery, SunVox, SpessaSynth, Impulse Tracker &amp; WebSID inside <code className="text-emerald-300">assets/www/</code>, plus automatic over-the-air updates whenever a new version is released.
            </p>

            {apkError && (
              <div className="text-xs font-sans text-red-300 bg-red-950/50 border border-red-700/60 rounded-lg px-3 py-2">
                {apkError}
              </div>
            )}

            {apkDownloadSuccess && apkBundledInfo && (
              <div className="text-xs font-mono tabular-nums text-emerald-200 bg-emerald-950/40 border border-emerald-700/50 rounded-lg px-3 py-2">
                Bundled {apkBundledInfo.files} offline runtime files into {apkBundledInfo.sizeMb} MB signed APK.
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                id="modal-download-apk-btn"
                onClick={() => void handleDownloadApk()}
                disabled={isGeneratingApk || isGeneratingExe}
                className="flex-1 py-2.5 px-4 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-bold rounded-lg text-xs tracking-wide transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                {isGeneratingApk ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>{apkProgressLabel || 'Packaging Offline APK...'}</span>
                  </>
                ) : apkDownloadSuccess ? (
                  <>
                    <Check size={15} />
                    <span>Offline APK v{ARIA48_APP_VERSION} Downloaded</span>
                  </>
                ) : (
                  <>
                    <Download size={15} />
                    <span>Download Offline Android APK (.apk)</span>
                  </>
                )}
              </button>

              {isInstallable && !isInstalled && (
                <button
                  id="modal-install-pwa-btn"
                  onClick={() => void install()}
                  className="py-2.5 px-3 bg-zinc-800 hover:bg-zinc-700 text-cyan-300 font-bold rounded-lg text-xs tracking-wide transition-colors border border-zinc-700 cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  title="Install via browser WebAPK with offline caching"
                >
                  <Sparkles size={14} />
                  <span>Install WebApp</span>
                </button>
              )}
            </div>

            {isIOS && !isInstalled && (
              <div className="text-xs text-cyan-300 bg-cyan-950/40 border border-cyan-700/40 rounded-lg px-3 py-2 font-sans">
                On iPhone/iPad: tap Safari&apos;s <strong>Share</strong> icon and choose <strong>Add to Home Screen</strong>.
              </div>
            )}
          </div>

          {/* 3. Shareable Web URL */}
          <div className="border-t border-zinc-800 pt-4 flex flex-col gap-2">
            <span className="text-xs text-zinc-400 font-sans font-medium">
              Web Studio Link
            </span>
            <div className="flex items-center gap-2 bg-black border border-zinc-800 rounded-lg p-1.5">
              <input
                type="text"
                readOnly
                value={currentUrl}
                aria-label="Web Studio Link"
                className="bg-transparent text-xs text-zinc-300 font-mono flex-1 focus:outline-none truncate px-2"
              />
              <button
                onClick={() => void handleCopyLink()}
                className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-white rounded-md text-xs font-medium transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                {copied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                onClick={() => void handleNativeShare()}
                className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-md text-xs font-medium transition flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Share2 size={12} className="text-cyan-400" />
                <span>Share</span>
              </button>
            </div>
          </div>

          {/* Modal Footer */}
          <div className="flex items-center justify-between text-xs text-zinc-500 border-t border-zinc-900 pt-3 font-sans">
            <span className="flex items-center gap-1.5">
              <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
              Self-contained local binaries · Zero external runtime required
            </span>
            <button
              onClick={onClose}
              className="px-4 py-1.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 rounded-lg font-medium transition cursor-pointer whitespace-nowrap shrink-0"
            >
              Close
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}

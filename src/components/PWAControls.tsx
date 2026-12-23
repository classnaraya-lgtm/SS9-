import React, { useEffect, useState } from 'react';
import { Check, CloudDownload, Download, HardDriveDownload, RefreshCw, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { precachePortalImageUrls } from '../services/portalService';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, isChromeIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="Pasang Portal SS9 di Chrome sebagai aplikasi offline"
        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
      >
        <Download className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="Pasang ke Layar Utama iPad / iPhone untuk mode aplikasi offline"
          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
        >
          <Smartphone className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Pasang di iPad</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
            <div className="w-full max-w-md rounded-xl bg-white border border-slate-200 p-6 shadow-xl text-slate-900">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-[#041E42]">
                    Pasang Portal SS9 di iPad ({isChromeIOS ? 'Chrome' : 'Safari'})
                  </h3>
                  <p className="mt-1 text-xs text-slate-500">
                    Buka sebagai aplikasi mandiri agar halaman &amp; data siap dipakai tanpa internet.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="p-1 rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <ol className="mt-4 space-y-2.5 text-xs text-slate-700 leading-relaxed list-decimal list-inside">
                <li>
                  {isChromeIOS ? (
                    <>
                      Di <strong>Chrome iPad</strong>, ketuk ikon <strong className="inline-flex items-center gap-1 text-[#0070D2]"><Share className="w-3.5 h-3.5" /> Bagikan (Share)</strong> di pojok kanan atas bilah alamat Chrome.
                    </>
                  ) : (
                    <>
                      Ketuk ikon <strong className="inline-flex items-center gap-1 text-[#0070D2]"><Share className="w-3.5 h-3.5" /> Bagikan (Share)</strong> di bilah alamat browser iPad.
                    </>
                  )}
                </li>
                <li>
                  Gulir ke bawah lalu ketuk <strong>Tambahkan ke Layar Utama (Add to Home Screen)</strong>.
                </li>
                <li>
                  Buka ikon <strong>Portal SS9</strong> dari Layar Utama iPad, login <strong>1× saat online</strong> di aplikasi tersebut (karena browser &amp; ikon Layar Utama punya penyimpanan terpisah di iPadOS), lalu tekan tombol <strong>Cache Offline</strong> di bilah atas.
                </li>
              </ol>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-lg bg-[#041E42] hover:bg-[#0A2D5E] py-2 text-xs font-semibold text-white cursor-pointer"
              >
                Mengerti
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineCacheButton: React.FC<{
  imageUrls: string[];
}> = ({ imageUrls }) => {
  const isOnline = useOnlineStatus();
  const [syncing, setSyncing] = useState(false);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);

  const handleSyncOffline = async () => {
    setSyncing(true);
    setStatusLabel(null);
    try {
      const { cachedCount, skippedCount, appShellReady } = await precachePortalImageUrls(imageUrls);
      const prefix = appShellReady ? 'Aplikasi & ' : '';
      setStatusLabel(
        skippedCount > 0
          ? `${prefix}${cachedCount} gambar siap offline (${skippedCount} URL eksternal terblokir CORS)`
          : `${prefix}${cachedCount} gambar siap dibuka offline di perangkat`
      );
      setTimeout(() => setStatusLabel(null), 5000);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        disabled={syncing || !isOnline}
        onClick={() => void handleSyncOffline()}
        title={
          isOnline
            ? 'Simpan halaman aplikasi & seluruh gambar diagram ke browser/perangkat agar bisa dibuka tanpa internet'
            : 'Sedang offline — aplikasi, data, & gambar cache perangkat aktif'
        }
        className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold whitespace-nowrap shrink-0 border transition-colors cursor-pointer disabled:opacity-60 ${
          statusLabel
            ? 'bg-emerald-600 border-emerald-600 text-white'
            : isOnline
            ? 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
            : 'bg-amber-50 border-amber-300 text-amber-800'
        }`}
      >
        {syncing ? (
          <CloudDownload className="w-3.5 h-3.5 animate-pulse" />
        ) : statusLabel ? (
          <Check className="w-3.5 h-3.5" />
        ) : (
          <HardDriveDownload className="w-3.5 h-3.5" />
        )}
        <span className="hidden lg:inline">
          {syncing ? 'Menyimpan...' : statusLabel ? 'Siap Offline' : 'Cache Offline'}
        </span>
      </button>

      {statusLabel && (
        <div className="absolute right-0 top-full mt-1.5 z-50 w-72 rounded-lg bg-[#041E42] text-white text-[11px] px-3 py-2 shadow-lg">
          {statusLabel}
        </div>
      )}
    </div>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div className="fixed bottom-3 left-3 z-50 flex items-center gap-2 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white shadow-lg no-print">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Mode Offline — Aplikasi &amp; data lokal perangkat aktif</span>
    </div>
  );
};

export const PWAUpdateBanner: React.FC = () => {
  const [updateReady, setUpdateReady] = useState(false);
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    const onUpdateAvailable = () => setUpdateReady(true);
    window.addEventListener('portal-sw-update-available', onUpdateAvailable);
    return () => window.removeEventListener('portal-sw-update-available', onUpdateAvailable);
  }, []);

  if (!updateReady) return null;

  const handleApplyUpdate = async () => {
    setUpdating(true);
    try {
      if (typeof window.__PORTAL_SW_UPDATE__ === 'function') {
        await window.__PORTAL_SW_UPDATE__();
      } else {
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  };

  return (
    <div className="fixed bottom-3 right-3 z-50 flex items-center gap-3 rounded-lg bg-[#041E42] border border-white/15 px-3.5 py-2.5 text-xs text-white shadow-xl no-print">
      <span className="font-medium">Versi baru Portal SS9 tersedia</span>
      <button
        type="button"
        disabled={updating}
        onClick={() => void handleApplyUpdate()}
        className="inline-flex items-center gap-1.5 rounded bg-white px-2.5 py-1 text-[11px] font-bold text-[#041E42] hover:bg-slate-100 disabled:opacity-60 cursor-pointer whitespace-nowrap"
      >
        <RefreshCw className={`w-3 h-3 ${updating ? 'animate-spin' : ''}`} />
        <span>{updating ? 'Memperbarui...' : 'Perbarui'}</span>
      </button>
      <button
        type="button"
        onClick={() => setUpdateReady(false)}
        aria-label="Tutup pemberitahuan pembaruan"
        className="p-0.5 text-white/70 hover:text-white cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};

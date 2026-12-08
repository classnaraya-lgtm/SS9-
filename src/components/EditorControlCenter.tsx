import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  Plus,
  RefreshCw,
  Server,
  Share2,
  Shield,
  Trash2,
  Truck,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { IMG_HERO_TRUCK } from '../data/scaniaStructure';
import { ROOT_ADMIN_EMAIL } from '../firebase';
import {
  MAC_MINI_NODE_SERVER_SCRIPT,
  formatBackupByteSize,
  testMacMiniServerConnection,
} from '../services/driveBackup';
import {
  ALL_CONTENT_MODULES,
  getDefaultPermissionsForRole,
} from '../services/portalService';
import {
  LocalPortalStorageStats,
  getLocalPortalStorageStats,
} from '../services/localPortalStore';
import { WifiHostSessionState } from '../services/wifiShareService';
import {
  AccessGrant,
  AccountStatus,
  BackupRecord,
  ContentModuleKey,
  PortalMeta,
  RolePermissions,
  UserRole,
  VehicleModel,
} from '../types';

const MODULE_LABELS: Record<ContentModuleKey, string> = {
  parts: 'Spare Parts',
  manuals: 'Manuals',
  maintenance: 'Maintenance',
  wiring: 'Wiring',
  fault_codes: 'Fault Codes',
  bulletins: 'Bulletins',
  flat_rates: 'Flat Rates',
};

interface EditorControlCenterProps {
  currentUserEmail: string;
  isOnline: boolean;
  portalMeta: PortalMeta;
  backupHistory: BackupRecord[];
  accessGrants: AccessGrant[];
  hasDriveToken: boolean;
  backingUp: boolean;
  backupMessage: string | null;
  pendingShareFile?: File | null;
  wifiShareState?: WifiHostSessionState | null;
  onReconnectDriveOAuth: () => Promise<void>;
  onRunManualDriveBackup: () => Promise<void>;
  onDownloadLocalBackup: () => Promise<void>;
  onShareLocalBackup: () => Promise<void>;
  onRetryPendingShare?: () => Promise<void>;
  onStartWifiShare: () => Promise<void>;
  onStopWifiShare: () => Promise<void>;
  onSaveMacMiniConfig: (params: {
    macMiniServerUrl: string;
    macMiniServerLabel: string;
    macMiniAccessToken: string;
  }) => Promise<void>;
  onSavePortalConfig: (params: {
    portalTitle: string;
    subtitle: string;
    vehicles: VehicleModel[];
  }) => Promise<void>;
  onUpsertAccessGrant: (params: {
    email: string;
    displayName: string;
    department: string;
    role: UserRole;
    status: AccountStatus;
    permissions: RolePermissions;
    notes: string;
    createEmailPassword?: string;
  }) => Promise<string | void>;
  onRemoveAccessGrant: (grantId: string) => Promise<void>;
}

export const EditorControlCenter: React.FC<EditorControlCenterProps> = ({
  currentUserEmail,
  isOnline,
  portalMeta,
  backupHistory,
  accessGrants,
  hasDriveToken,
  backingUp,
  backupMessage,
  pendingShareFile = null,
  wifiShareState = null,
  onReconnectDriveOAuth,
  onRunManualDriveBackup,
  onDownloadLocalBackup,
  onShareLocalBackup,
  onRetryPendingShare,
  onStartWifiShare,
  onStopWifiShare,
  onSaveMacMiniConfig,
  onSavePortalConfig,
  onUpsertAccessGrant,
  onRemoveAccessGrant,
}) => {
  const [tab, setTab] = useState<'backup' | 'fleet' | 'users'>('backup');
  const [storageStats, setStorageStats] = useState<LocalPortalStorageStats | null>(null);
  const [loadingStorageStats, setLoadingStorageStats] = useState(false);

  const refreshStorageStats = async () => {
    setLoadingStorageStats(true);
    try {
      const stats = await getLocalPortalStorageStats();
      setStorageStats(stats);
    } finally {
      setLoadingStorageStats(false);
    }
  };

  useEffect(() => {
    if (tab === 'backup') {
      void refreshStorageStats();
    }
  }, [tab, backupHistory.length, portalMeta.vehicles.length]);

  // Mac Mini Server Form State
  const [macMiniUrl, setMacMiniUrl] = useState(portalMeta.macMiniServerUrl || '');
  const [macMiniLabel, setMacMiniLabel] = useState(
    portalMeta.macMiniServerLabel || 'Server Mac Mini Bengkel'
  );
  const [macMiniToken, setMacMiniToken] = useState(portalMeta.macMiniAccessToken || '');
  const [showMacMiniToken, setShowMacMiniToken] = useState(false);
  const [savingMacMini, setSavingMacMini] = useState(false);
  const [testingMacMini, setTestingMacMini] = useState(false);
  const [macMiniFeedback, setMacMiniFeedback] = useState<{
    type: 'ok' | 'err';
    msg: string;
  } | null>(null);
  const [showMacMiniGuide, setShowMacMiniGuide] = useState(false);
  const [copiedMacMiniScript, setCopiedMacMiniScript] = useState(false);

  useEffect(() => {
    setMacMiniUrl(portalMeta.macMiniServerUrl || '');
    setMacMiniLabel(portalMeta.macMiniServerLabel || 'Server Mac Mini Bengkel');
    setMacMiniToken(portalMeta.macMiniAccessToken || '');
  }, [
    portalMeta.macMiniServerUrl,
    portalMeta.macMiniServerLabel,
    portalMeta.macMiniAccessToken,
  ]);

  // Portal & Vehicle Form
  const [titleDraft, setTitleDraft] = useState(portalMeta.portalTitle);
  const [subtitleDraft, setSubtitleDraft] = useState(portalMeta.subtitle);
  const [savingConfig, setSavingConfig] = useState(false);
  const [vehModalOpen, setVehModalOpen] = useState(false);
  const [editingVeh, setEditingVeh] = useState<VehicleModel | null>(null);
  const [vehSeries, setVehSeries] = useState('');
  const [vehChassis, setVehChassis] = useState('');
  const [vehEngine, setVehEngine] = useState('');
  const [vehYears, setVehYears] = useState('2020–2026');
  const [vehEmission, setVehEmission] = useState('Euro 6');
  const [vehCab, setVehCab] = useState('');
  const [vehAxle, setVehAxle] = useState('');
  const [vehNotes, setVehNotes] = useState('');

  // User RBAC Form State
  const [editingGrantEmail, setEditingGrantEmail] = useState<string | null>(null);
  const [grantEmail, setGrantEmail] = useState('');
  const [grantName, setGrantName] = useState('');
  const [grantDept, setGrantDept] = useState('');
  const [grantRole, setGrantRole] = useState<UserRole>('viewer_read_only');
  const [grantStatus, setGrantStatus] = useState<AccountStatus>('active');
  const [grantPerms, setGrantPerms] = useState<RolePermissions>(() =>
    getDefaultPermissionsForRole('viewer_read_only')
  );
  const [grantNotes, setGrantNotes] = useState('');
  const [grantPassword, setGrantPassword] = useState('');
  const [savingGrant, setSavingGrant] = useState(false);
  const [grantFeedback, setGrantFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(
    null
  );
  const [confirmDeleteGrantId, setConfirmDeleteGrantId] = useState<string | null>(null);

  const resetGrantForm = () => {
    setEditingGrantEmail(null);
    setGrantEmail('');
    setGrantName('');
    setGrantDept('');
    setGrantRole('viewer_read_only');
    setGrantStatus('active');
    setGrantPerms(getDefaultPermissionsForRole('viewer_read_only'));
    setGrantNotes('');
    setGrantPassword('');
  };

  const startEditGrant = (g: AccessGrant) => {
    setEditingGrantEmail(g.email);
    setGrantEmail(g.email);
    setGrantName(g.displayName);
    setGrantDept(g.department || '');
    setGrantRole(g.role);
    setGrantStatus(g.status);
    setGrantPerms(g.permissions || getDefaultPermissionsForRole(g.role));
    setGrantNotes(g.notes || '');
    setGrantPassword('');
    setGrantFeedback(null);
  };

  const handleSaveGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantEmail.trim()) return;
    setSavingGrant(true);
    setGrantFeedback(null);
    try {
      const msg = await onUpsertAccessGrant({
        email: grantEmail.trim().toLowerCase(),
        displayName: grantName.trim() || grantEmail.trim().split('@')[0],
        department: grantDept.trim(),
        role: grantRole,
        status: grantStatus,
        permissions: grantPerms,
        notes: grantNotes.trim(),
        createEmailPassword: grantPassword.trim() || undefined,
      });
      setGrantFeedback({
        type: 'ok',
        msg:
          typeof msg === 'string' && msg
            ? msg
            : `Hak akses untuk ${grantEmail.trim().toLowerCase()} berhasil disimpan.`,
      });
      resetGrantForm();
    } catch (err) {
      setGrantFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Gagal menyimpan akun RBAC.',
      });
    } finally {
      setSavingGrant(false);
    }
  };

  const handleSaveMacMiniServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingMacMini(true);
    setMacMiniFeedback(null);
    try {
      await onSaveMacMiniConfig({
        macMiniServerUrl: macMiniUrl.trim(),
        macMiniServerLabel: macMiniLabel.trim() || 'Server Mac Mini Bengkel',
        macMiniAccessToken: macMiniToken.trim(),
      });
      setMacMiniFeedback({
        type: 'ok',
        msg: macMiniUrl.trim()
          ? 'Pengaturan Server Mac mini tersimpan & otomatis dibagikan ke seluruh akun Viewer saat online.'
          : 'URL Server Mac mini dikosongkan.',
      });
    } catch (err) {
      setMacMiniFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan Server Mac mini.',
      });
    } finally {
      setSavingMacMini(false);
    }
  };

  const handleTestMacMini = async () => {
    setTestingMacMini(true);
    setMacMiniFeedback(null);
    try {
      const res = await testMacMiniServerConnection({
        url: macMiniUrl,
        accessToken: macMiniToken,
      });
      setMacMiniFeedback({
        type: res.ok ? 'ok' : 'err',
        msg: res.message,
      });
    } catch (err) {
      setMacMiniFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Gagal menguji koneksi server.',
      });
    } finally {
      setTestingMacMini(false);
    }
  };

  const handleCopyMacMiniScript = async () => {
    try {
      await navigator.clipboard.writeText(MAC_MINI_NODE_SERVER_SCRIPT);
      setCopiedMacMiniScript(true);
      window.setTimeout(() => setCopiedMacMiniScript(false), 2500);
    } catch {
      setCopiedMacMiniScript(false);
    }
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      await onSavePortalConfig({
        portalTitle: titleDraft.trim() || 'Portal SS9',
        subtitle: subtitleDraft.trim(),
        vehicles: portalMeta.vehicles,
      });
    } finally {
      setSavingConfig(false);
    }
  };

  const openVehicleModal = (v: VehicleModel | null) => {
    setEditingVeh(v);
    setVehSeries(v?.modelSeries || '');
    setVehChassis(v?.chassisCode || '');
    setVehEngine(v?.engineType || '');
    setVehYears(v?.yearRange || '2020–2026');
    setVehEmission(v?.emissionClass || 'Euro 6');
    setVehCab(v?.cabType || '');
    setVehAxle(v?.axleConfig || '');
    setVehNotes(v?.notes || '');
    setVehModalOpen(true);
  };

  const handleSaveVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vehSeries.trim() || !vehChassis.trim()) return;
    setSavingConfig(true);
    try {
      const rec: VehicleModel = {
        id: editingVeh?.id || `veh_${Date.now()}`,
        modelSeries: vehSeries.trim(),
        chassisCode: vehChassis.trim(),
        engineType: vehEngine.trim(),
        yearRange: vehYears.trim(),
        emissionClass: vehEmission.trim(),
        cabType: vehCab.trim(),
        axleConfig: vehAxle.trim(),
        imageUrl: editingVeh?.imageUrl || IMG_HERO_TRUCK,
        notes: vehNotes.trim(),
      };
      const nextVehicles = editingVeh
        ? portalMeta.vehicles.map((x) => (x.id === editingVeh.id ? rec : x))
        : [...portalMeta.vehicles, rec];
      await onSavePortalConfig({
        portalTitle: portalMeta.portalTitle,
        subtitle: portalMeta.subtitle,
        vehicles: nextVehicles,
      });
      setVehModalOpen(false);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleDeleteVehicle = async (id: string) => {
    if (!window.confirm('Hapus model kendaraan ini dari selector portal?')) return;
    await onSavePortalConfig({
      portalTitle: portalMeta.portalTitle,
      subtitle: portalMeta.subtitle,
      vehicles: portalMeta.vehicles.filter((x) => x.id !== id),
    });
  };

  return (
    <div className="space-y-5">
      {/* Header & Tabs */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-mono text-emerald-700 font-semibold">
            Penyimpanan Utama Offline iPad · {currentUserEmail}
          </p>
          <h2 className="mt-0.5 text-lg sm:text-xl font-bold text-slate-900">
            Backup Lokal iPad, Share Wi-Fi / AirDrop &amp; Pengaturan Portal
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setTab('backup')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              tab === 'backup' ? 'bg-white text-[#041E42] shadow-sm' : 'text-slate-600'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            <span>Export, Share &amp; Server</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('fleet')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              tab === 'fleet' ? 'bg-white text-[#041E42] shadow-sm' : 'text-slate-600'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            <span>Portal &amp; Armada ({portalMeta.vehicles.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('users')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              tab === 'users' ? 'bg-white text-[#041E42] shadow-sm' : 'text-slate-600'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Akun Editor &amp; Viewer ({accessGrants.length})</span>
          </button>
        </div>
      </div>

      {/* TAB 1: LOCAL IPAD BACKUP, AIRDROP/WIFI SHARE & MAC MINI SERVER PREP */}
      {tab === 'backup' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
              <div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold mb-2">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Mode Offline iPad Penuh (0 Kuota Firestore)</span>
                </div>
                <h3 className="text-base font-bold text-slate-900">
                  Export File, Share via AirDrop / Wi-Fi &amp; Backup Google Drive
                </h3>
                <p className="mt-1 text-xs text-slate-600 max-w-2xl leading-relaxed">
                  Seluruh katalog part, diagram SVG, manual, maintenance, wiring, kode DTC, armada, dan catatan tersimpan di memori perangkat. Bagikan langsung ke iPad Viewer lewat <strong>AirDrop</strong> atau <strong>Wi-Fi Bengkel (Kode 6-Digit)</strong>. Untuk mengimpor kembali, buka halaman <strong>Pilih Jenis Unit</strong>.
                </p>
              </div>
              {portalMeta.lastBackupAt && (
                <div className="text-right text-[11px] text-slate-500">
                  <span className="block font-medium text-slate-700">Backup Terakhir</span>
                  <span className="font-mono tabular-nums">
                    {new Date(portalMeta.lastBackupAt).toLocaleString('id-ID')}
                  </span>
                </div>
              )}
            </div>

            {backupMessage && (
              <div className="p-3 rounded-lg bg-sky-50 border border-sky-200 text-xs font-medium text-[#041E42]">
                {backupMessage}
              </div>
            )}

            {/* Local iPad Memory & Book Footprint Indicator */}
            <div className="px-4 py-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 min-w-0">
                <div className="flex items-center gap-2 font-semibold text-slate-800">
                  <HardDrive className="w-4 h-4 text-[#041E42] shrink-0" />
                  <span>Memori Lokal iPad</span>
                </div>
                {storageStats ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600 tabular-nums">
                    <span>
                      Buku tersimpan:{' '}
                      <strong className="text-slate-900">
                        {formatBackupByteSize(storageStats.estimatedBookBytes)}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {storageStats.sectionCount} grup · {storageStats.mediaCount} media/diagram
                    </span>
                    {storageStats.browserUsageBytes !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          Total browser iPad:{' '}
                          <strong className="text-slate-900">
                            {formatBackupByteSize(storageStats.browserUsageBytes)}
                          </strong>
                          {storageStats.browserQuotaBytes
                            ? ` / ${formatBackupByteSize(storageStats.browserQuotaBytes)}`
                            : ''}
                        </span>
                      </>
                    )}
                  </div>
                ) : (
                  <span className="text-slate-500">Menghitung pemakaian memori perangkat...</span>
                )}
              </div>

              <div className="flex items-center gap-2.5">
                {storageStats?.browserUsageBytes !== null &&
                  storageStats?.browserQuotaBytes &&
                  storageStats.browserQuotaBytes > 0 && (
                    <div
                      className="w-24 h-2 bg-slate-200 rounded-full overflow-hidden hidden sm:block"
                      title={`Terpakai ${Math.min(
                        100,
                        Math.round(
                          ((storageStats.browserUsageBytes || 0) /
                            storageStats.browserQuotaBytes) *
                            100
                        )
                      )}%`}
                    >
                      <div
                        className="h-full bg-[#041E42] transition-all"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.max(
                              2,
                              Math.round(
                                ((storageStats.browserUsageBytes || 0) /
                                  storageStats.browserQuotaBytes) *
                                  100
                              )
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  )}
                <button
                  type="button"
                  disabled={loadingStorageStats}
                  onClick={() => void refreshStorageStats()}
                  title="Perbarui hitungan memori iPad"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-60 text-slate-700 font-semibold cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingStorageStats ? 'animate-spin' : ''}`} />
                  <span>Cek</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              {/* 1. Export Offline & AirDrop */}
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-3">
                <div>
                  <p className="text-slate-500 font-medium">1. Export Offline &amp; AirDrop</p>
                  <p className="mt-1 text-slate-700 leading-relaxed">
                    Simpan file buku <code className="font-mono">.json.gz</code> ke Files atau langsung kirim ke iPad mekanik lewat <strong>AirDrop</strong> / Share Sheet.
                  </p>
                </div>
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={backingUp}
                    onClick={onShareLocalBackup}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold rounded-lg cursor-pointer min-h-[40px]"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>{backingUp ? 'Menyiapkan File...' : 'Kirim via AirDrop / Share'}</span>
                  </button>

                  {pendingShareFile && onRetryPendingShare && (
                    <button
                      type="button"
                      onClick={() => void onRetryPendingShare()}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-lg cursor-pointer"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Ketuk Sekali Lagi untuk Buka AirDrop</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={backingUp}
                    onClick={onDownloadLocalBackup}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-60 text-slate-800 font-semibold rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Simpan File Offline (.json.gz)</span>
                  </button>
                </div>
              </div>

              {/* 2. Share via Wi-Fi P2P */}
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-3">
                <div>
                  <p className="text-slate-500 font-medium">2. Kirim via Wi-Fi (P2P Kode 6-Digit)</p>
                  <p className="mt-1 text-slate-700 leading-relaxed">
                    Kirim langsung ke browser iPad Viewer di jaringan Wi-Fi yang sama tanpa file harus masuk ke Google Drive.
                  </p>
                </div>

                {!wifiShareState ? (
                  <button
                    type="button"
                    disabled={backingUp || !isOnline}
                    onClick={onStartWifiShare}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold rounded-lg cursor-pointer min-h-[40px]"
                  >
                    <Wifi className="w-4 h-4" />
                    <span>{isOnline ? 'Buat Kode Kirim Wi-Fi' : 'Butuh Wi-Fi Tersambung'}</span>
                  </button>
                ) : (
                  <div className="p-3 rounded-lg bg-white border border-slate-300 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-500">
                        KODE WI-FI VIEWER
                      </span>
                      <button
                        type="button"
                        onClick={() => void onStopWifiShare()}
                        title="Tutup sesi Wi-Fi"
                        className="text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="text-center py-1.5 rounded bg-slate-50 border border-slate-200 font-mono text-2xl font-bold tracking-[0.25em] text-[#041E42] tabular-nums">
                      {wifiShareState.sessionCode}
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      {wifiShareState.message} ({formatBackupByteSize(wifiShareState.fileSizeBytes)})
                    </p>
                    {wifiShareState.status === 'sending' && (
                      <div className="w-full bg-slate-200 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-[#041E42] h-full transition-all"
                          style={{ width: `${wifiShareState.progressPercent}%` }}
                        />
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={backingUp}
                        onClick={onStartWifiShare}
                        className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer"
                      >
                        Kode Baru
                      </button>
                      <button
                        type="button"
                        onClick={() => void onStopWifiShare()}
                        className="px-2.5 py-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50 font-semibold cursor-pointer"
                      >
                        Tutup
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 3. Export Online (Google Drive) */}
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-3">
                <div>
                  <p className="text-slate-500 font-medium">3. Backup Cloud (Google Drive)</p>
                  <p className="mt-1 text-slate-700 leading-relaxed">
                    Unggah salinan cadangan terkompresi (<code className="font-mono">.json.gz</code>) ke folder <span className="font-semibold">MultiWeb Portal Daily Backups</span> di Google Drive Anda saat online.
                  </p>
                </div>
                <div className="space-y-2">
                  {!hasDriveToken && (
                    <button
                      type="button"
                      disabled={!isOnline}
                      onClick={onReconnectDriveOAuth}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 text-slate-800 font-semibold rounded-lg cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Hubungkan Google Drive</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={backingUp || !isOnline}
                    onClick={onRunManualDriveBackup}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold rounded-lg cursor-pointer min-h-[40px]"
                  >
                    <CloudUpload className="w-4 h-4" />
                    <span>{backingUp ? 'Mengunggah ke Drive...' : 'Upload ke Google Drive'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 4. Mac Mini Server Preparation Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-4 text-xs">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div className="flex items-start gap-2.5">
                <Server className="w-4 h-4 text-[#041E42] shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-sm font-bold text-slate-900">
                    4. Persiapan Server Mac Mini (Untuk Penggunaan Nanti)
                  </h4>
                  <p className="mt-0.5 text-slate-600 leading-relaxed max-w-2xl">
                    Saat Mac mini Anda sudah siap di bengkel atau melalui Cloudflare Tunnel, masukkan tautan HTTPS file <code className="font-mono">.json.gz</code> di sini. Seluruh iPad Viewer akan otomatis mendapat tombol <strong>Impor dari Server Mac Mini</strong> di menu Pilih Jenis Unit.
                  </p>
                </div>
              </div>
              <span
                className={`px-2.5 py-1 rounded text-[11px] font-semibold border ${
                  portalMeta.macMiniServerUrl
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-600'
                }`}
              >
                {portalMeta.macMiniServerUrl ? 'Terhubung ke URL Server' : 'Siap Diisi Nanti'}
              </span>
            </div>

            {macMiniFeedback && (
              <div
                className={`p-3 rounded-lg border text-xs font-medium ${
                  macMiniFeedback.type === 'ok'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                {macMiniFeedback.msg}
              </div>
            )}

            <form onSubmit={handleSaveMacMiniServer} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="md:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">
                    URL File Buku Server Mac Mini (HTTPS)
                  </label>
                  <input
                    type="url"
                    value={macMiniUrl}
                    onChange={(e) => setMacMiniUrl(e.target.value)}
                    placeholder="https://data-bengkel.domainanda.com/portal-ss9-book.json.gz"
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Label Tombol Server
                  </label>
                  <input
                    type="text"
                    value={macMiniLabel}
                    onChange={(e) => setMacMiniLabel(e.target.value)}
                    placeholder="Server Mac Mini Bengkel"
                    className="w-full border border-slate-300 rounded-md px-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <div className="md:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kunci Akses / Token Server (Opsional)
                  </label>
                  <div className="relative">
                    <input
                      type={showMacMiniToken ? 'text' : 'password'}
                      value={macMiniToken}
                      onChange={(e) => setMacMiniToken(e.target.value)}
                      placeholder="Kosongkan jika server hanya internal atau tanpa token"
                      className="w-full border border-slate-300 rounded-md pl-3 pr-9 py-2 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowMacMiniToken((v) => !v)}
                      aria-label={showMacMiniToken ? 'Sembunyikan token' : 'Lihat token'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      {showMacMiniToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={testingMacMini || !macMiniUrl.trim()}
                    onClick={() => void handleTestMacMini()}
                    className="px-3.5 py-2 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 font-semibold rounded-md cursor-pointer"
                  >
                    {testingMacMini ? 'Menguji...' : 'Tes Koneksi'}
                  </button>
                  <button
                    type="submit"
                    disabled={savingMacMini}
                    className="flex-1 px-4 py-2 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-50 text-white font-semibold rounded-md cursor-pointer"
                  >
                    {savingMacMini ? 'Menyimpan...' : 'Simpan URL Server'}
                  </button>
                </div>
              </div>
            </form>

            <div className="pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowMacMiniGuide((v) => !v)}
                className="inline-flex items-center gap-1.5 font-semibold text-[#041E42] hover:underline cursor-pointer"
              >
                {showMacMiniGuide ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
                <span>Panduan &amp; Skrip Server Mac Mini (Node.js + Cloudflare Tunnel)</span>
              </button>

              {showMacMiniGuide && (
                <div className="mt-3 p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                  <ol className="list-decimal list-inside space-y-1.5 text-slate-700 leading-relaxed">
                    <li>
                      Ekspor file buku <code className="font-mono">.json.gz</code> dari tombol di atas lalu taruh di folder Mac mini dengan nama <code className="font-mono">portal-ss9-book.json.gz</code>.
                    </li>
                    <li>
                      Simpan skrip <code className="font-mono">macmini-server.mjs</code> di folder yang sama, lalu jalankan di Terminal Mac mini:{' '}
                      <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-slate-200">
                        PORTAL_TOKEN=&quot;rahasia123&quot; node macmini-server.mjs
                      </code>
                    </li>
                    <li>
                      Buka jalur HTTPS aman dengan Cloudflare Tunnel:{' '}
                      <code className="font-mono bg-white px-1.5 py-0.5 rounded border border-slate-200">
                        cloudflared tunnel --url http://127.0.0.1:8787
                      </code>{' '}
                      (atau hubungkan ke domain Cloudflare Anda), lalu tempel URL HTTPS + <code className="font-mono">/portal-ss9-book.json.gz</code> ke kolom di atas.
                    </li>
                  </ol>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="font-mono text-[11px] font-semibold text-slate-600">
                      macmini-server.mjs (Node.js bawaan, tanpa npm install)
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyMacMiniScript()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer"
                    >
                      {copiedMacMiniScript ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Skrip Tersalin</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Salin Skrip Server</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="p-3 rounded bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto leading-relaxed">
                    {MAC_MINI_NODE_SERVER_SCRIPT}
                  </pre>
                </div>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200">
              <h4 className="text-sm font-bold text-slate-900">Riwayat Backup Lokal &amp; Drive</h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-semibold">Waktu</th>
                    <th className="py-2.5 px-4 font-semibold">Nama Berkas</th>
                    <th className="py-2.5 px-4 font-semibold">Metode</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Ukuran</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Lokasi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {backupHistory.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        Belum ada riwayat backup tercatat.
                      </td>
                    </tr>
                  ) : (
                    backupHistory.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700">
                          {new Date(b.timestampIso).toLocaleString('id-ID')}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-900">{b.fileName}</td>
                        <td className="py-2.5 px-4 text-slate-600">{b.triggerType}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                          {(b.sizeBytes / 1024).toFixed(1)} KB
                        </td>
                        <td className="py-2.5 px-4 text-right">
                          {b.driveWebViewLink ? (
                            <a
                              href={b.driveWebViewLink}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#041E42] font-semibold hover:underline"
                            >
                              <span>Buka di Drive</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            <span className="text-slate-500">Lokal iPad</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PORTAL BRANDING & VEHICLE MODELS */}
      {tab === 'fleet' && (
        <div className="space-y-5">
          <form
            onSubmit={handleSaveBranding}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs"
          >
            <h3 className="text-sm font-bold text-slate-900">Identitas Portal</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Judul Portal (Header)</label>
                <input
                  required
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Subjudul</label>
                <input
                  value={subtitleDraft}
                  onChange={(e) => setSubtitleDraft(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingConfig}
              className="px-4 py-2 bg-[#041E42] text-white font-semibold rounded-md cursor-pointer"
            >
              {savingConfig ? 'Menyimpan...' : 'Simpan Pengaturan Portal'}
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Daftar Model Kendaraan &amp; Sasis</h3>
                <p className="text-xs text-slate-500">
                  Digunakan sebagai filter konteks kendaraan di bilah atas portal
                </p>
              </div>
              <button
                type="button"
                onClick={() => openVehicleModal(null)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#041E42] text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Tambah Unit / Model</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-4 font-semibold">Seri Model</th>
                    <th className="py-2.5 px-4 font-semibold">No. Sasis / VIN</th>
                    <th className="py-2.5 px-4 font-semibold">Mesin</th>
                    <th className="py-2.5 px-4 font-semibold">Emisi / Tahun</th>
                    <th className="py-2.5 px-4 font-semibold text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {portalMeta.vehicles.map((v) => (
                    <tr key={v.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-semibold text-slate-900">{v.modelSeries}</td>
                      <td className="py-3 px-4 font-mono text-[#041E42]">{v.chassisCode}</td>
                      <td className="py-3 px-4 text-slate-700">{v.engineType}</td>
                      <td className="py-3 px-4 text-slate-600">
                        {v.emissionClass} · {v.yearRange}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openVehicleModal(v)}
                          className="px-2.5 py-1 border border-slate-300 rounded font-semibold mr-1.5 cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteVehicle(v.id)}
                          className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: EDITOR & VIEWER RBAC MANAGEMENT */}
      {tab === 'users' && (
        <div className="space-y-5">
          {!isOnline && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2.5">
              <WifiOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                Perangkat sedang offline. Menambah atau mengubah izin akun Editor/Viewer membutuhkan koneksi internet agar tersimpan ke server RBAC Firestore.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <form
              onSubmit={handleSaveGrant}
              className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-3.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-[#041E42]" />
                  <h3 className="text-sm font-bold text-slate-900">
                    {editingGrantEmail ? 'Ubah Izin Akun' : 'Tambah Akun Editor / Viewer'}
                  </h3>
                </div>
                {editingGrantEmail && (
                  <button
                    type="button"
                    onClick={resetGrantForm}
                    className="text-[11px] font-semibold text-[#D6001C] hover:underline cursor-pointer"
                  >
                    + Buat Baru
                  </button>
                )}
              </div>

              {grantFeedback && (
                <div
                  className={`p-3 rounded-lg border text-xs ${
                    grantFeedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-red-50 border-red-200 text-red-900'
                  }`}
                >
                  {grantFeedback.msg}
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Email Akun</label>
                <input
                  type="email"
                  required
                  disabled={Boolean(editingGrantEmail)}
                  value={grantEmail}
                  onChange={(e) => setGrantEmail(e.target.value)}
                  placeholder="mekanik.bengkel@gmail.com"
                  className="w-full border border-slate-300 disabled:bg-slate-100 rounded-md px-3 py-2"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Nama Pengguna</label>
                  <input
                    required
                    value={grantName}
                    onChange={(e) => setGrantName(e.target.value)}
                    placeholder="Budi (Teknisi)"
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Departemen / Shift</label>
                  <input
                    value={grantDept}
                    onChange={(e) => setGrantDept(e.target.value)}
                    placeholder="Workshop A"
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Peran RBAC</label>
                  <select
                    value={grantRole}
                    onChange={(e) => {
                      const nextRole = e.target.value as UserRole;
                      setGrantRole(nextRole);
                      if (!editingGrantEmail) {
                        setGrantPerms(getDefaultPermissionsForRole(nextRole));
                      }
                    }}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    <option value="viewer_read_only">Viewer (Baca Saja)</option>
                    <option value="viewer_contributor">Viewer (Kontributor Catatan)</option>
                    <option value="editor">Editor (Admin Penuh)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status</label>
                  <select
                    value={grantStatus}
                    onChange={(e) => setGrantStatus(e.target.value as AccountStatus)}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    <option value="active">Aktif</option>
                    <option value="suspended">Nonaktif (Suspended)</option>
                  </select>
                </div>
              </div>

              {grantRole !== 'editor' && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                  <p className="font-semibold text-slate-800">Izin Modul Viewer</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {ALL_CONTENT_MODULES.map((mod) => {
                      const checked = grantPerms.allowedModules.includes(mod);
                      return (
                        <label key={mod} className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const nextMods = e.target.checked
                                ? Array.from(new Set([...grantPerms.allowedModules, mod]))
                                : grantPerms.allowedModules.filter((x) => x !== mod);
                              setGrantPerms({ ...grantPerms, allowedModules: nextMods });
                            }}
                          />
                          <span>{MODULE_LABELS[mod]}</span>
                        </label>
                      );
                    })}
                  </div>
                  <div className="pt-2 border-t border-slate-200 space-y-1.5">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={grantPerms.canUsePickList}
                        onChange={(e) =>
                          setGrantPerms({ ...grantPerms, canUsePickList: e.target.checked })
                        }
                      />
                      <span>Boleh gunakan Pick List</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={grantPerms.canContributeNotes}
                        onChange={(e) =>
                          setGrantPerms({ ...grantPerms, canContributeNotes: e.target.checked })
                        }
                      />
                      <span>Boleh tulis Catatan Lapangan</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={grantPerms.canPrintExport}
                        onChange={(e) =>
                          setGrantPerms({ ...grantPerms, canPrintExport: e.target.checked })
                        }
                      />
                      <span>Boleh cetak / export</span>
                    </label>
                  </div>
                </div>
              )}

              {!editingGrantEmail && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Kata Sandi Awal (Opsional jika login non-Google)
                  </label>
                  <input
                    type="password"
                    minLength={6}
                    value={grantPassword}
                    onChange={(e) => setGrantPassword(e.target.value)}
                    placeholder="Minimal 6 karakter, kosongkan bila pakai Google"
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Catatan</label>
                <input
                  value={grantNotes}
                  onChange={(e) => setGrantNotes(e.target.value)}
                  placeholder="Misal: iPad Service Bay 2"
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>

              <button
                type="submit"
                disabled={savingGrant || !isOnline}
                className="w-full py-2.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-50 text-white font-semibold rounded-lg cursor-pointer"
              >
                {savingGrant
                  ? 'Menyimpan...'
                  : editingGrantEmail
                  ? 'Simpan Perubahan Akun'
                  : 'Tambahkan & Beri Akses'}
              </button>
            </form>

            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Daftar Akun Terdaftar</h3>
                  <p className="text-[11px] text-slate-500">
                    Admin Utama: <span className="font-mono font-semibold">{ROOT_ADMIN_EMAIL}</span> (Editor Tetap)
                  </p>
                </div>
              </div>
              <div className="divide-y divide-slate-100 text-xs">
                {accessGrants.length === 0 ? (
                  <p className="p-8 text-center text-slate-500">
                    Belum ada akun Viewer/Editor tambahan. Tambahkan email mekanik di formulir sebelah kiri.
                  </p>
                ) : (
                  accessGrants.map((g) => {
                    const isRoot = g.email.toLowerCase() === ROOT_ADMIN_EMAIL.toLowerCase();
                    return (
                      <div
                        key={g.id}
                        className="p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-slate-900">{g.displayName}</span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                g.role === 'editor'
                                  ? 'bg-red-50 text-[#D6001C] border border-red-200'
                                  : g.role === 'viewer_contributor'
                                  ? 'bg-sky-50 text-[#041E42] border border-sky-200'
                                  : 'bg-slate-100 text-slate-700 border border-slate-200'
                              }`}
                            >
                              {g.role === 'editor'
                                ? 'Editor'
                                : g.role === 'viewer_contributor'
                                ? 'Viewer Kontributor'
                                : 'Viewer Baca Saja'}
                            </span>
                            {g.status === 'suspended' && (
                              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-900">
                                Suspended
                              </span>
                            )}
                          </div>
                          <p className="font-mono text-[11px] text-slate-600 truncate mt-0.5">
                            {g.email}
                            {g.department ? ` · ${g.department}` : ''}
                          </p>
                          {g.role !== 'editor' && g.permissions && (
                            <p className="text-[11px] text-slate-500 mt-1">
                              Modul ({g.permissions.allowedModules.length}):{' '}
                              {g.permissions.allowedModules.map((m) => MODULE_LABELS[m] || m).join(', ') || '-'}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={!isOnline}
                            onClick={() => startEditGrant(g)}
                            className="px-2.5 py-1 border border-slate-300 bg-white rounded font-semibold hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                          >
                            Edit
                          </button>
                          {!isRoot &&
                            (confirmDeleteGrantId === g.id ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={!isOnline}
                                  onClick={async () => {
                                    await onRemoveAccessGrant(g.id);
                                    setConfirmDeleteGrantId(null);
                                  }}
                                  className="px-2 py-1 bg-red-600 text-white rounded font-semibold cursor-pointer"
                                >
                                  Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteGrantId(null)}
                                  className="px-2 py-1 border border-slate-300 rounded font-semibold cursor-pointer"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={!isOnline}
                                onClick={() => setConfirmDeleteGrantId(g.id)}
                                title="Hapus Akun"
                                className="p-1.5 text-red-600 hover:bg-red-50 disabled:opacity-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ))}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Vehicle Modal */}
      {vehModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6">
            <h3 className="text-base font-bold text-slate-900">
              {editingVeh ? 'Edit Model Kendaraan' : 'Tambah Model Kendaraan'}
            </h3>
            <form onSubmit={handleSaveVehicle} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Seri Model</label>
                  <input
                    required
                    value={vehSeries}
                    onChange={(e) => setVehSeries(e.target.value)}
                    placeholder="R 500 A6x4NA"
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">No. Sasis / VIN</label>
                  <input
                    required
                    value={vehChassis}
                    onChange={(e) => setVehChassis(e.target.value)}
                    placeholder="YS2R6X40005..."
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Tipe Mesin</label>
                  <input
                    value={vehEngine}
                    onChange={(e) => setVehEngine(e.target.value)}
                    placeholder="DC13 155 500 hp"
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Kelas Emisi</label>
                  <input
                    value={vehEmission}
                    onChange={(e) => setVehEmission(e.target.value)}
                    placeholder="Euro 6"
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Tahun</label>
                  <input
                    value={vehYears}
                    onChange={(e) => setVehYears(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Tipe Kabin</label>
                  <input
                    value={vehCab}
                    onChange={(e) => setVehCab(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Konfigurasi Poros</label>
                  <input
                    value={vehAxle}
                    onChange={(e) => setVehAxle(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Catatan</label>
                <input
                  value={vehNotes}
                  onChange={(e) => setVehNotes(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setVehModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="px-4 py-2 bg-[#041E42] text-white rounded-md font-semibold cursor-pointer"
                >
                  {savingConfig ? 'Menyimpan...' : 'Simpan Unit'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

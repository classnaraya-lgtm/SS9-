import React, { useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  CloudUpload,
  Download,
  ExternalLink,
  HardDrive,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Truck,
  Upload,
  Users,
  WifiOff,
} from 'lucide-react';
import { IMG_HERO_TRUCK } from '../data/scaniaStructure';
import { ROOT_ADMIN_EMAIL } from '../firebase';
import {
  ALL_CONTENT_MODULES,
  getDefaultPermissionsForRole,
} from '../services/portalService';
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
  importingFromServer?: boolean;
  backupMessage: string | null;
  onReconnectDriveOAuth: () => Promise<void>;
  onRunManualDriveBackup: () => Promise<void>;
  onDownloadLocalBackup: () => Promise<void>;
  onRestoreFromJsonFile: (file: File) => Promise<void>;
  onRestoreFromDrive?: () => Promise<void>;
  onConvertAllImagesToVector?: (includePresets: boolean) => Promise<void>;
  vectorizingImages?: boolean;
  vectorMigrationStatus?: string | null;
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
  importingFromServer = false,
  backupMessage,
  onReconnectDriveOAuth,
  onRunManualDriveBackup,
  onDownloadLocalBackup,
  onRestoreFromJsonFile,
  onRestoreFromDrive,
  onConvertAllImagesToVector,
  vectorizingImages = false,
  vectorMigrationStatus = null,
  onSavePortalConfig,
  onUpsertAccessGrant,
  onRemoveAccessGrant,
}) => {
  const [tab, setTab] = useState<'backup' | 'fleet' | 'users'>('backup');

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

  const [restoring, setRestoring] = useState(false);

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

  const handleRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (
      !window.confirm(
        `Pulihkan seluruh katalog, manual, kendaraan, dan data modul dari "${file.name}" ke penyimpanan lokal iPad?`
      )
    ) {
      e.target.value = '';
      return;
    }
    setRestoring(true);
    try {
      await onRestoreFromJsonFile(file);
    } finally {
      setRestoring(false);
      e.target.value = '';
    }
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
            Backup Lokal iPad, Armada &amp; Pengaturan Portal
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
            <span>Backup &amp; Pulihkan JSON</span>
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

      {/* TAB 1: LOCAL IPAD BACKUP, JSON EXPORT/RESTORE & OPTIONAL ONE-TIME MIGRATION */}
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
                  Backup &amp; Restore File JSON Penyimpanan iPad
                </h3>
                <p className="mt-1 text-xs text-slate-600 max-w-2xl leading-relaxed">
                  Seluruh katalog part, diagram SVG, manual, maintenance, wiring, kode DTC, armada, pick list, dan catatan lapangan tersimpan langsung di memori lokal iPad (IndexedDB). Unduh berkas JSON secara berkala ke app File iPad / iCloud Drive sebagai arsip cadangan.
                </p>
              </div>
            </div>

            {backupMessage && (
              <div className="p-3 rounded-lg bg-sky-50 border border-sky-200 text-xs font-medium text-[#041E42]">
                {backupMessage}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-3">
                <div>
                  <p className="text-slate-500 font-medium">1. Simpan File Buku ke Memori iPad</p>
                  <p className="mt-1 text-slate-700 leading-relaxed">
                    Ekspor seluruh isi katalog, gambar SVG, manual &amp; wiring menjadi 1 berkas terkompresi <code className="font-mono">.json.gz</code> hemat ruang di app Files iPad.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={backingUp}
                  onClick={onDownloadLocalBackup}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold rounded-lg cursor-pointer min-h-[40px]"
                >
                  <Download className="w-4 h-4" />
                  <span>{backingUp ? 'Menyimpan File Buku...' : 'Unduh File Buku (.json.gz)'}</span>
                </button>
              </div>

              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-3">
                <div>
                  <p className="text-slate-500 font-medium">2. Buka File Buku dari Memori iPad</p>
                  <p className="mt-1 text-slate-700 leading-relaxed">
                    Muat ulang atau pindahkan buku partbook dari berkas <code className="font-mono">.json.gz</code> maupun <code className="font-mono">.json</code> lama langsung ke memori iPad ini.
                  </p>
                </div>
                <label className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-semibold text-slate-800 cursor-pointer min-h-[40px]">
                  <Upload className="w-4 h-4" />
                  <span>{restoring ? 'Memuat Buku...' : 'Pilih File Buku (.json.gz / .json)'}</span>
                  <input
                    type="file"
                    accept=".json,.gz,.json.gz,application/json,application/gzip,application/x-gzip"
                    onChange={handleRestoreFile}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 flex flex-col justify-between gap-3">
                <div>
                  <p className="text-slate-500 font-medium">3. Backup Terakhir</p>
                  <p className="mt-1.5 font-mono font-bold text-slate-900 tabular-nums">
                    {portalMeta.lastBackupAt
                      ? new Date(portalMeta.lastBackupAt).toLocaleString('id-ID')
                      : 'Belum ada catatan backup'}
                  </p>
                  {portalMeta.lastBackupFileName && (
                    <p className="mt-0.5 font-mono text-[11px] text-slate-500 truncate">
                      {portalMeta.lastBackupFileName}
                    </p>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Gunakan Google Drive di bawah untuk menyimpan dan memulihkan cadangan penuh antar perangkat tanpa batas ukuran.
                </p>
              </div>
            </div>

            {/* Batch Raster -> Vector SVG Migration */}
            {onConvertAllImagesToVector && (
              <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="text-slate-600 max-w-xl">
                  <span className="font-semibold text-slate-800">Konversi Vektor SVG:</span>{' '}
                  Ubah seluruh gambar impor lama (PNG/JPG/WebP) dan preset di memori iPad menjadi gambar Vektor SVG hemat RAM.
                  {vectorMigrationStatus && (
                    <span className="block mt-1 font-medium text-emerald-700">
                      {vectorMigrationStatus}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={vectorizingImages}
                  onClick={() => void onConvertAllImagesToVector(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold rounded-md cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${vectorizingImages ? 'animate-spin' : ''}`} />
                  <span>
                    {vectorizingImages
                      ? 'Mengonversi ke Vektor...'
                      : 'Konversi Semua Gambar ke Vektor SVG'}
                  </span>
                </button>
              </div>
            )}

            {/* Unified Cloud Backup: Google Drive (Upload & Restore) */}
            <div className="pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="text-slate-600 max-w-xl">
                <span className="font-semibold text-slate-800">Cloud Backup (Google Drive):</span>{' '}
                Simpan seluruh isi katalog, diagram, manual, dan armada ke Google Drive atau pulihkan cadangan terbaru ke perangkat ini.
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {!hasDriveToken && (
                  <button
                    type="button"
                    disabled={!isOnline}
                    onClick={onReconnectDriveOAuth}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 text-slate-800 font-semibold rounded-md cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Hubungkan Google Drive</span>
                  </button>
                )}
                {onRestoreFromDrive && (
                  <button
                    type="button"
                    disabled={importingFromServer || backingUp || !isOnline}
                    onClick={() => void onRestoreFromDrive()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-60 text-slate-800 font-semibold rounded-md cursor-pointer"
                  >
                    <CloudDownload className={`w-3.5 h-3.5 ${importingFromServer ? 'animate-pulse' : ''}`} />
                    <span>{importingFromServer ? 'Memulihkan dari Drive...' : 'Pulihkan dari Google Drive'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={backingUp || importingFromServer || !isOnline}
                  onClick={onRunManualDriveBackup}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold rounded-md cursor-pointer"
                >
                  <CloudUpload className="w-3.5 h-3.5" />
                  <span>{backingUp ? 'Mengunggah...' : 'Upload ke Google Drive'}</span>
                </button>
              </div>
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

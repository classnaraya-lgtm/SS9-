import React, { useState } from 'react';
import {
  Car,
  ClipboardList,
  Edit3,
  Eye,
  HardDrive,
  LogOut,
  Menu,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { IMG_HERO_TRUCK } from '../data/scaniaStructure';
import { ContentModuleKey, ModuleKey, RolePermissions, UserRole, VehicleModel } from '../types';
import { OfflineCacheButton, PWAInstallButton } from './PWAControls';

interface TopHeaderProps {
  portalTitle: string;
  userEmail: string;
  role: UserRole;
  permissions: RolePermissions;
  canEdit: boolean;
  isEditMode: boolean;
  onToggleEditMode: () => void;
  activeModule: ModuleKey;
  onSelectModule: (mod: ModuleKey) => void;
  vehicles: VehicleModel[];
  selectedVehicleId: string;
  activeVin?: string;
  allowAllModelsDropdown?: boolean;
  onOpenUnitVinGate?: () => void;
  onSelectVehicleId: (id: string) => void;
  onSaveVehicles: (nextVehicles: VehicleModel[]) => Promise<void>;
  globalQuery: string;
  onChangeGlobalQuery: (q: string) => void;
  pickListCount: number;
  onSignOut?: () => void;
  mobileMenuOpen: boolean;
  onToggleMobileMenu: () => void;
  offlineImageUrls?: string[];
  syncStatusMessage?: string | null;
  onDismissSyncMessage?: () => void;
  isOfflineOnlyMode?: boolean;
}

const TOP_NAV_LINKS: Array<{ key: ContentModuleKey; label: string }> = [
  { key: 'parts', label: 'Spare Parts' },
  { key: 'manuals', label: 'Manuals' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'wiring', label: 'Wiring' },
  { key: 'fault_codes', label: 'Fault Codes' },
];

export function formatRoleLabel(role: UserRole): string {
  if (role === 'editor') return 'Editor';
  if (role === 'viewer_contributor') return 'Viewer Kontributor';
  return 'Viewer Baca Saja';
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  portalTitle,
  userEmail,
  role,
  permissions,
  canEdit,
  isEditMode,
  onToggleEditMode,
  activeModule,
  onSelectModule,
  vehicles,
  selectedVehicleId,
  activeVin = '',
  allowAllModelsDropdown = true,
  onOpenUnitVinGate,
  onSelectVehicleId,
  onSaveVehicles,
  globalQuery,
  onChangeGlobalQuery,
  pickListCount,
  onSignOut,
  mobileMenuOpen,
  onToggleMobileMenu,
  offlineImageUrls = [],
  syncStatusMessage = null,
  onDismissSyncMessage,
  isOfflineOnlyMode = true,
}) => {
  const [vehManagerOpen, setVehManagerOpen] = useState(false);
  const [editingVeh, setEditingVeh] = useState<VehicleModel | null>(null);
  const [vehSeries, setVehSeries] = useState('');
  const [vehChassis, setVehChassis] = useState('');
  const [vehEngine, setVehEngine] = useState('');
  const [vehYears, setVehYears] = useState('2020–2026');
  const [vehEmission, setVehEmission] = useState('Euro 6');
  const [vehCab, setVehCab] = useState('');
  const [vehAxle, setVehAxle] = useState('');
  const [vehNotes, setVehNotes] = useState('');
  const [savingVeh, setSavingVeh] = useState(false);
  const [confirmDeleteVehId, setConfirmDeleteVehId] = useState<string | null>(null);

  const selectedVehicle = vehicles.find((v) => v.id === selectedVehicleId);
  const isModuleAllowed = (k: ContentModuleKey) =>
    role === 'editor' || permissions.allowedModules.includes(k);

  const visibleTopLinks = TOP_NAV_LINKS.filter((l) => isModuleAllowed(l.key));
  const canPickList = role === 'editor' || permissions.canUsePickList;

  const resetVehicleForm = () => {
    setEditingVeh(null);
    setVehSeries('');
    setVehChassis('');
    setVehEngine('');
    setVehYears('2020–2026');
    setVehEmission('Euro 6');
    setVehCab('');
    setVehAxle('');
    setVehNotes('');
  };

  const startEditVehicle = (v: VehicleModel) => {
    setEditingVeh(v);
    setVehSeries(v.modelSeries);
    setVehChassis(v.chassisCode);
    setVehEngine(v.engineType);
    setVehYears(v.yearRange);
    setVehEmission(v.emissionClass);
    setVehCab(v.cabType);
    setVehAxle(v.axleConfig);
    setVehNotes(v.notes);
  };

  const handleSaveVehicleForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vehSeries.trim() || !vehChassis.trim()) return;
    setSavingVeh(true);
    try {
      const rec: VehicleModel = {
        id: editingVeh?.id || `veh_${Date.now()}`,
        modelSeries: vehSeries.trim(),
        chassisCode: vehChassis.trim().toUpperCase(),
        engineType: vehEngine.trim(),
        yearRange: vehYears.trim(),
        emissionClass: vehEmission.trim(),
        cabType: vehCab.trim(),
        axleConfig: vehAxle.trim(),
        imageUrl: editingVeh?.imageUrl || IMG_HERO_TRUCK,
        notes: vehNotes.trim(),
      };
      const next = editingVeh
        ? vehicles.map((x) => (x.id === editingVeh.id ? rec : x))
        : [...vehicles, rec];
      await onSaveVehicles(next);
      resetVehicleForm();
    } finally {
      setSavingVeh(false);
    }
  };

  const handleDeleteVehicle = async (id: string) => {
    setSavingVeh(true);
    try {
      const next = vehicles.filter((x) => x.id !== id);
      await onSaveVehicles(next);
      if (selectedVehicleId === id) {
        onSelectVehicleId('all');
      }
      if (editingVeh?.id === id) {
        resetVehicleForm();
      }
      setConfirmDeleteVehId(null);
    } finally {
      setSavingVeh(false);
    }
  };

  return (
    <div className="no-print sticky top-0 z-30 bg-white border-b border-slate-200">
      {/* Compact 3-zone Top Bar */}
      <header className="bg-[#041E42] text-white px-3 lg:px-4 h-11 flex items-center justify-between gap-6">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onToggleMobileMenu}
            aria-label="Toggle Menu Navigasi"
            className="lg:hidden p-1.5 -ml-1.5 rounded text-slate-200 hover:bg-white/10 transition-colors cursor-pointer"
          >
            {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => onSelectModule(visibleTopLinks[0]?.key || 'parts')}
            className="font-display text-sm sm:text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer hover:opacity-90 truncate max-w-[200px]"
          >
            {portalTitle}
          </button>
        </div>

        <nav className="hidden lg:flex items-center gap-5 text-xs font-medium text-slate-300">
          {visibleTopLinks.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onSelectModule(item.key)}
              className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                activeModule === item.key
                  ? 'text-white border-[#D6001C]'
                  : 'border-transparent hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton />
          {canPickList ? (
            <button
              type="button"
              onClick={() => onSelectModule('picklist')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeModule === 'picklist'
                  ? 'bg-[#D6001C] text-white'
                  : 'bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span className="tabular-nums">Pick List ({pickListCount})</span>
            </button>
          ) : (
            <span className="text-xs font-medium text-slate-300 whitespace-nowrap shrink-0">
              {formatRoleLabel(role)}
            </span>
          )}
        </div>
      </header>

      {/* Ultra-compact Workspace Toolbar (matching wio.scania.com top filter/search strip) */}
      <div className="bg-[#F8FAFC] px-3 lg:px-4 py-1.5 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 flex-1 min-w-[220px]">
          {allowAllModelsDropdown ? (
            <div className="flex items-center gap-1.5 bg-white border border-slate-300 rounded px-2 py-1 min-w-[190px] max-w-[260px]">
              <Car className="w-3.5 h-3.5 text-[#041E42] shrink-0" />
              <select
                aria-label="Pilih Model Kendaraan atau Sasis"
                value={selectedVehicleId}
                onChange={(e) => onSelectVehicleId(e.target.value)}
                className="bg-transparent text-xs font-medium text-[#0070D2] focus:outline-none w-full truncate cursor-pointer"
              >
                <option value="all">Semua Model ({vehicles.length})</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.modelSeries} · {v.chassisCode}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex items-center gap-2 bg-white border border-slate-300 rounded px-2.5 py-1 max-w-[300px] min-w-0">
              <Car className="w-3.5 h-3.5 text-[#041E42] shrink-0" />
              <span className="text-xs font-semibold text-[#041E42] truncate">
                {selectedVehicle ? selectedVehicle.modelSeries : 'Unit Aktif'}
              </span>
              {(activeVin || selectedVehicle?.chassisCode) && (
                <span className="font-mono text-[11px] text-slate-600 truncate hidden sm:inline">
                  · {activeVin || selectedVehicle?.chassisCode}
                </span>
              )}
            </div>
          )}

          {onOpenUnitVinGate && (
            <button
              type="button"
              onClick={onOpenUnitVinGate}
              title="Pilih ulang Jenis Unit atau Nomor VIN"
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 text-[#0070D2] hover:bg-slate-100 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Ganti Unit / VIN</span>
            </button>
          )}

          {canEdit && (
            <button
              type="button"
              onClick={() => {
                resetVehicleForm();
                setVehManagerOpen(true);
              }}
              title="Tambah, Edit, atau Hapus Model Kendaraan"
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 text-[#041E42] hover:bg-slate-100 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Edit3 className="w-3 h-3" />
              <span>Model</span>
            </button>
          )}

          <div className="relative flex-1 min-w-[140px] max-w-md">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={globalQuery}
              onChange={(e) => onChangeGlobalQuery(e.target.value)}
              placeholder="Cari Part No., komponen, DTC, manual..."
              className="w-full bg-white border border-slate-300 rounded pl-8 pr-6 py-1 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#041E42]"
            />
            {globalQuery && (
              <button
                type="button"
                onClick={() => onChangeGlobalQuery('')}
                aria-label="Bersihkan pencarian"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {selectedVehicle && (
            <span className="hidden xl:inline text-[11px] text-slate-500 whitespace-nowrap truncate max-w-[240px]">
              Type: {selectedVehicle.modelSeries} ({selectedVehicle.engineType})
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isOfflineOnlyMode && (
            <span
              title="Penyimpanan Utama Offline di iPad (IndexedDB, 0 Kuota Firestore)"
              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold whitespace-nowrap shrink-0 border bg-emerald-50 border-emerald-300 text-emerald-900"
            >
              <HardDrive className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Offline iPad</span>
            </span>
          )}

          {role === 'editor' && (
            <>
              <button
                type="button"
                onClick={onToggleEditMode}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isEditMode
                    ? 'bg-[#D6001C] text-white'
                    : 'bg-white border border-slate-300 text-slate-800 hover:bg-slate-100'
                }`}
              >
                {isEditMode ? (
                  <>
                    <Pencil className="w-3 h-3" />
                    <span>Mode Editor</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3 h-3" />
                    <span>Pratinjau Viewer</span>
                  </>
                )}
              </button>

              {isEditMode && (
                <button
                  type="button"
                  onClick={() => onSelectModule('editor_control')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    activeModule === 'editor_control'
                      ? 'bg-[#041E42] text-white'
                      : 'bg-white border border-slate-300 text-slate-800 hover:bg-slate-100'
                  }`}
                >
                  <Settings className="w-3 h-3" />
                  <span>Backup &amp; Kelola</span>
                </button>
              )}
            </>
          )}

          <OfflineCacheButton imageUrls={offlineImageUrls} />

          <div className="hidden md:flex items-center gap-1.5 pl-2 border-l border-slate-300 text-[11px] text-slate-600">
            <span className="max-w-[130px] truncate font-medium text-slate-800">{userEmail}</span>
            <span aria-hidden="true">·</span>
            <span className="font-semibold text-[#041E42] whitespace-nowrap">
              {formatRoleLabel(isEditMode || role !== 'editor' ? role : 'viewer_read_only')}
            </span>
          </div>

          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              title="Keluar Akun"
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3 h-3" />
              <span className="hidden sm:inline">Keluar</span>
            </button>
          )}
        </div>
      </div>

      {syncStatusMessage && (
        <div className="bg-sky-50 border-t border-sky-200 px-3 lg:px-4 py-1 text-[11px] font-medium text-[#041E42] flex items-center justify-between gap-2">
          <span>{syncStatusMessage}</span>
          {onDismissSyncMessage && (
            <button
              type="button"
              onClick={onDismissSyncMessage}
              aria-label="Tutup pemberitahuan"
              className="p-0.5 rounded text-slate-500 hover:bg-sky-100 hover:text-slate-900 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Inline Modal: Kelola Model Kendaraan & VIN */}
      {vehManagerOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 shadow-xl">
            <div className="flex items-center justify-between gap-4 pb-3 border-b border-slate-200">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Kelola Model Kendaraan &amp; Nomor VIN / Sasis
                </h3>
                <p className="text-xs text-slate-500">
                  Tambah, ubah, atau hapus daftar model kendaraan langsung dari bilah atas
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVehManagerOpen(false)}
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <form
                onSubmit={handleSaveVehicleForm}
                className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3 text-xs"
              >
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-900">
                    {editingVeh ? 'Edit Model Kendaraan' : 'Tambah Model Kendaraan Baru'}
                  </h4>
                  {editingVeh && (
                    <button
                      type="button"
                      onClick={resetVehicleForm}
                      className="text-[11px] font-semibold text-[#D6001C] hover:underline cursor-pointer"
                    >
                      + Buat Baru
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Seri Model</label>
                    <input
                      required
                      value={vehSeries}
                      onChange={(e) => setVehSeries(e.target.value)}
                      placeholder="R 500 A6x4NA"
                      className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Nomor VIN / Sasis (bisa pisah koma)
                    </label>
                    <input
                      required
                      value={vehChassis}
                      onChange={(e) => setVehChassis(e.target.value)}
                      placeholder="YS2R6X40005482910, YS2R6X4..."
                      className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5 font-mono uppercase"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Tipe Mesin</label>
                    <input
                      value={vehEngine}
                      onChange={(e) => setVehEngine(e.target.value)}
                      placeholder="DC13 155 500 hp"
                      className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Standar Emisi</label>
                    <input
                      value={vehEmission}
                      onChange={(e) => setVehEmission(e.target.value)}
                      placeholder="Euro 6"
                      className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Tahun</label>
                    <input
                      value={vehYears}
                      onChange={(e) => setVehYears(e.target.value)}
                      className="w-full border border-slate-300 bg-white rounded-md px-2 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Kabin</label>
                    <input
                      value={vehCab}
                      onChange={(e) => setVehCab(e.target.value)}
                      placeholder="CR20H"
                      className="w-full border border-slate-300 bg-white rounded-md px-2 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Konfig Axles</label>
                    <input
                      value={vehAxle}
                      onChange={(e) => setVehAxle(e.target.value)}
                      placeholder="6x4"
                      className="w-full border border-slate-300 bg-white rounded-md px-2 py-1.5"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Catatan Unit</label>
                  <input
                    value={vehNotes}
                    onChange={(e) => setVehNotes(e.target.value)}
                    placeholder="Keterangan armada..."
                    className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5"
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingVeh}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold rounded-md cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>
                    {savingVeh
                      ? 'Menyimpan...'
                      : editingVeh
                      ? 'Simpan Perubahan Model'
                      : 'Tambahkan Model Kendaraan'}
                  </span>
                </button>
              </form>

              <div className="lg:col-span-7 border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-800">
                  Daftar Model Terdaftar ({vehicles.length})
                </div>
                <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto text-xs">
                  {vehicles.length === 0 ? (
                    <p className="p-6 text-center text-slate-500">
                      Belum ada model kendaraan. Tambahkan melalui formulir di sebelah kiri.
                    </p>
                  ) : (
                    vehicles.map((v) => (
                      <div
                        key={v.id}
                        className="p-3.5 flex items-center justify-between gap-3 hover:bg-slate-50"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900">{v.modelSeries}</div>
                          <div className="font-mono text-[11px] text-[#D6001C] font-semibold">
                            VIN: {v.chassisCode}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {v.engineType || '-'} · {v.emissionClass || '-'} · {v.yearRange}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => startEditVehicle(v)}
                            className="px-2.5 py-1 border border-slate-300 bg-white rounded font-semibold hover:bg-slate-100 cursor-pointer"
                          >
                            Edit
                          </button>
                          {confirmDeleteVehId === v.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={savingVeh}
                                onClick={() => handleDeleteVehicle(v.id)}
                                className="px-2 py-1 bg-red-600 text-white rounded font-semibold cursor-pointer"
                              >
                                Hapus
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteVehId(null)}
                                className="px-2 py-1 border border-slate-300 rounded font-semibold cursor-pointer"
                              >
                                Batal
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteVehId(v.id)}
                              title="Hapus Model"
                              className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

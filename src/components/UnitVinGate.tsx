import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Car,
  CheckCircle2,
  CloudDownload,
  Hash,
  Layers,
  LogOut,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { PortalSection, UserRole, VehicleModel } from '../types';
import {
  MatchedContentSummary,
  countMatchingPortalContent,
  getPrimaryVehicleVin,
  matchVehiclesByUnitAndVin,
} from '../utils/vehicleMatcher';
import { PWAInstallButton } from './PWAControls';
import { formatRoleLabel } from './TopHeader';

interface UnitVinGateProps {
  portalTitle: string;
  userEmail: string;
  role: UserRole;
  dataLoading: boolean;
  vehicles: VehicleModel[];
  sections: Record<string, PortalSection<unknown>>;
  initialVehicleId?: string;
  initialVin?: string;
  onEnterWithUnit: (params: {
    vehicle: VehicleModel;
    vin: string;
    summary: MatchedContentSummary;
  }) => void;
  onEnterAllForEditor: () => void;
  onSignOut?: () => void;
  isPlaceholderData?: boolean;
  importingFromServer?: boolean;
  restoringFile?: boolean;
  recoveryMessage?: string | null;
  onRestoreFromFirestore?: () => Promise<void>;
  onRestoreFromJsonFile?: (file: File) => Promise<void>;
}

export const UnitVinGate: React.FC<UnitVinGateProps> = ({
  portalTitle,
  userEmail,
  role,
  dataLoading,
  vehicles,
  sections,
  initialVehicleId = 'none',
  initialVin = '',
  onEnterWithUnit,
  onEnterAllForEditor,
  onSignOut,
  isPlaceholderData = false,
  importingFromServer = false,
  restoringFile = false,
  recoveryMessage = null,
  onRestoreFromFirestore,
  onRestoreFromJsonFile,
}) => {
  const [selectedUnitId, setSelectedUnitId] = useState<string>(
    initialVehicleId && initialVehicleId !== 'all' ? initialVehicleId : 'none'
  );
  const [unitSearchText, setUnitSearchText] = useState<string>('');
  const [vinInput, setVinInput] = useState<string>(initialVin);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [ambiguousCandidates, setAmbiguousCandidates] = useState<VehicleModel[]>([]);
  const [mismatchFixVehicle, setMismatchFixVehicle] = useState<VehicleModel | null>(null);
  const [matchingInProgress, setMatchingInProgress] = useState<boolean>(false);
  const [pendingBookFile, setPendingBookFile] = useState<File | null>(null);

  const totalBookItems = useMemo(
    () =>
      Object.values(sections).reduce(
        (sum, sec) => sum + (Array.isArray(sec?.items) ? sec.items.length : 0),
        0
      ),
    [sections]
  );

  // Live preview of matching vehicle & content counts while user fills Unit or VIN
  const liveMatch = useMemo(() => {
    if (dataLoading) return null;
    if (selectedUnitId === 'none' && !unitSearchText.trim() && !vinInput.trim()) {
      return null;
    }
    return matchVehiclesByUnitAndVin({
      vehicles,
      selectedUnitId,
      unitSearchText,
      vinInput,
    });
  }, [dataLoading, vehicles, selectedUnitId, unitSearchText, vinInput]);

  const liveSummary = useMemo(() => {
    if (liveMatch?.status === 'matched' && liveMatch.vehicle) {
      const targetVin = liveMatch.matchedVin || vinInput.trim().toUpperCase() || getPrimaryVehicleVin(liveMatch.vehicle);
      return countMatchingPortalContent(liveMatch.vehicle, sections, targetVin);
    }
    return null;
  }, [liveMatch, sections, vinInput]);

  const handleProceedWithVehicle = (vehicle: VehicleModel, resolvedVin: string) => {
    const finalVin = resolvedVin || getPrimaryVehicleVin(vehicle);
    const summary = countMatchingPortalContent(vehicle, sections, finalVin);
    if (summary.totalItems === 0 && role !== 'editor') {
      setErrorMsg(
        `Unit ${vehicle.modelSeries} cocok, tetapi belum ada konten teknis yang dipublikasikan untuk unit ini. Hubungi Editor.`
      );
      return;
    }
    setMatchingInProgress(true);
    window.setTimeout(() => {
      onEnterWithUnit({
        vehicle,
        vin: finalVin,
        summary,
      });
    }, 150);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (dataLoading) return;
    setErrorMsg(null);
    setAmbiguousCandidates([]);
    setMismatchFixVehicle(null);

    const res = matchVehiclesByUnitAndVin({
      vehicles,
      selectedUnitId,
      unitSearchText,
      vinInput,
    });

    if (res.status === 'matched' && res.vehicle) {
      handleProceedWithVehicle(
        res.vehicle,
        res.matchedVin || vinInput.trim().toUpperCase() || getPrimaryVehicleVin(res.vehicle)
      );
      return;
    }

    if (res.status === 'ambiguous' && res.candidates) {
      setAmbiguousCandidates(res.candidates);
      setErrorMsg(res.message || 'Ditemukan beberapa unit yang cocok. Pilih salah satu.');
      return;
    }

    if (res.status === 'mismatch') {
      setErrorMsg(res.message || 'Jenis unit dan nomor VIN tidak cocok.');
      if (res.vinCandidates && res.vinCandidates.length === 1) {
        setMismatchFixVehicle(res.vinCandidates[0]);
      }
      return;
    }

    setErrorMsg(res.message || 'Data unit atau VIN tidak cocok dengan konten portal.');
  };

  return (
    <div className="min-h-screen bg-[#F4F6F9] flex flex-col">
      <header className="bg-[#041E42] text-white px-4 sm:px-6 h-12 flex items-center justify-between gap-6 border-b border-[#0A2D5E]">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-display text-base sm:text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
            {portalTitle}
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0 text-xs">
          <PWAInstallButton />
          <div className="hidden sm:flex items-center gap-1.5 text-slate-300">
            <span className="max-w-[180px] truncate text-white font-medium">{userEmail}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">{formatRoleLabel(role)}</span>
          </div>
          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white/10 hover:bg-white/20 text-white font-medium whitespace-nowrap shrink-0 cursor-pointer min-h-[36px]"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Keluar</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
          <div className="p-6 sm:p-8 space-y-6">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-medium">
                <span className="text-[#D6001C] font-semibold uppercase tracking-wide">
                  Identifikasi Unit &amp; Nomor VIN
                </span>
                <span aria-hidden="true">·</span>
                <span>{vehicles.length} armada terdaftar</span>
              </div>
              <h1 className="mt-1.5 text-2xl sm:text-3xl font-bold text-slate-900 leading-tight text-balance">
                Pilih Jenis Unit &amp; Masukkan Nomor VIN
              </h1>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Isi <strong>Jenis Unit</strong> dan <strong>Nomor VIN</strong>, atau cukup masukkan <strong>salah satu saja</strong> lalu klik <strong>Oke</strong>. Sistem akan mencocokkan unit dengan seluruh katalog part, manual, wiring, dan diagnostik sebelum masuk ke portal.
              </p>
            </div>

            {!dataLoading && isPlaceholderData && (onRestoreFromFirestore || onRestoreFromJsonFile) && (
              <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-2.5">
                <p className="font-semibold">
                  Memori pembaca iPad belum memuat buku katalog Anda. Buka file buku (.json.gz / .json) dari memori/Files iPad atau pulihkan dari Firestore:
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {onRestoreFromJsonFile && (
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#041E42] hover:bg-[#0A2D5E] text-white font-semibold cursor-pointer">
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {restoringFile ? 'Memuat File Buku ke iPad...' : 'Buka File Buku dari Memori iPad'}
                      </span>
                      <input
                        type="file"
                        disabled={restoringFile}
                        accept=".json,.gz,.json.gz,application/json,application/gzip,application/x-gzip"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (file) void onRestoreFromJsonFile(file);
                        }}
                        className="hidden"
                      />
                    </label>
                  )}
                  {onRestoreFromFirestore && (
                    <button
                      type="button"
                      disabled={importingFromServer || restoringFile}
                      onClick={() => void onRestoreFromFirestore()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white border border-amber-300 hover:bg-amber-100 disabled:opacity-60 text-amber-950 font-semibold cursor-pointer"
                    >
                      <CloudDownload className="w-3.5 h-3.5" />
                      <span>
                        {importingFromServer ? 'Memulihkan dari Firestore...' : 'Pulihkan dari Firestore'}
                      </span>
                    </button>
                  )}
                </div>
                {recoveryMessage && (
                  <p className="text-[11px] font-medium text-[#041E42]">{recoveryMessage}</p>
                )}
              </div>
            )}

            {dataLoading ? (
              <div className="py-10 text-center border border-slate-200 rounded-lg bg-slate-50">
                <div className="w-8 h-8 border-2 border-[#041E42] border-t-transparent rounded-full animate-spin mx-auto" />
                <p className="mt-3 text-sm font-medium text-slate-700">
                  Memuat daftar unit dan konten teknis dari penyimpanan lokal iPad...
                </p>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Field 1: Jenis Unit */}
                  <div>
                    <label
                      htmlFor="gate-unit-select"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      1. Jenis Unit / Model Truk
                    </label>
                    <div className="relative">
                      <Car className="w-4 h-4 text-[#041E42] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <select
                        id="gate-unit-select"
                        value={selectedUnitId}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSelectedUnitId(val);
                          if (val !== 'none') setUnitSearchText('');
                          setErrorMsg(null);
                          setAmbiguousCandidates([]);
                          setMismatchFixVehicle(null);
                        }}
                        className="w-full min-h-[44px] bg-white border border-slate-300 rounded-lg pl-9 pr-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#041E42] cursor-pointer"
                      >
                        <option value="none">-- Pilih Jenis Unit (Opsional) --</option>
                        {vehicles.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.modelSeries} ({v.engineType || v.axleConfig || v.yearRange})
                          </option>
                        ))}
                      </select>
                    </div>

                    {selectedUnitId === 'none' && (
                      <div className="mt-2 relative">
                        <input
                          type="text"
                          value={unitSearchText}
                          onChange={(e) => {
                            setUnitSearchText(e.target.value);
                            setErrorMsg(null);
                            setAmbiguousCandidates([]);
                          }}
                          placeholder="Atau ketik model, misal: R 500, P 360, DC13..."
                          className="w-full min-h-[40px] bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-[#041E42]"
                        />
                        {unitSearchText && (
                          <button
                            type="button"
                            onClick={() => setUnitSearchText('')}
                            aria-label="Hapus ketikan unit"
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Field 2: Nomor VIN */}
                  <div>
                    <label
                      htmlFor="gate-vin-input"
                      className="block text-xs font-semibold text-slate-700 mb-1.5"
                    >
                      2. Nomor VIN / Sasis (Chassis No.)
                    </label>
                    <div className="relative">
                      <Hash className="w-4 h-4 text-[#041E42] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="gate-vin-input"
                        type="text"
                        value={vinInput}
                        onChange={(e) => {
                          setVinInput(e.target.value.toUpperCase());
                          setErrorMsg(null);
                          setAmbiguousCandidates([]);
                          setMismatchFixVehicle(null);
                        }}
                        placeholder="Contoh: YS2R6X40005482910 atau 5482910"
                        className="w-full min-h-[44px] bg-white border border-slate-300 rounded-lg pl-9 pr-9 py-2 text-sm font-mono uppercase text-slate-900 placeholder:normal-case placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:border-[#041E42]"
                      />
                      {vinInput && (
                        <button
                          type="button"
                          onClick={() => {
                            setVinInput('');
                            setErrorMsg(null);
                          }}
                          aria-label="Hapus VIN"
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    <p className="mt-1.5 text-[11px] text-slate-500">
                      Mendukung VIN lengkap maupun 4–7 digit terakhir nomor sasis.
                    </p>
                  </div>
                </div>

                {/* Live match status & content verification preview */}
                {liveMatch?.status === 'matched' && liveMatch.vehicle && liveSummary && (
                  <div className="p-4 rounded-lg bg-[#F8FAFC] border border-slate-200 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-bold text-[#041E42]">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>{liveMatch.vehicle.modelSeries}</span>
                      </div>
                      <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                        VIN: {liveMatch.matchedVin || getPrimaryVehicleVin(liveMatch.vehicle)}
                      </span>
                    </div>
                    <div className="text-xs text-slate-600">
                      {liveMatch.vehicle.engineType || '-'} · {liveMatch.vehicle.emissionClass || '-'} ·{' '}
                      {liveMatch.vehicle.axleConfig || '-'} · {liveMatch.vehicle.yearRange}
                    </div>
                    <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700 tabular-nums">
                      <span className="font-semibold text-slate-900">Konten cocok:</span>
                      <span>{liveSummary.partsCount} Rakitan Part</span>
                      <span aria-hidden="true">·</span>
                      <span>{liveSummary.manualsCount} Manual</span>
                      <span aria-hidden="true">·</span>
                      <span>{liveSummary.wiringCount} Wiring</span>
                      <span aria-hidden="true">·</span>
                      <span>{liveSummary.maintenanceCount} Maintenance</span>
                      <span aria-hidden="true">·</span>
                      <span>{liveSummary.faultCodesCount} DTC</span>
                      <span aria-hidden="true">·</span>
                      <span>{liveSummary.bulletinsCount} Buletin</span>
                      <span aria-hidden="true">·</span>
                      <span>{liveSummary.flatRatesCount} Flat Rate</span>
                    </div>
                  </div>
                )}

                {/* Error / Mismatch Feedback */}
                {errorMsg && (
                  <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span className="leading-relaxed">{errorMsg}</span>
                    </div>
                    {mismatchFixVehicle && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedUnitId(mismatchFixVehicle.id);
                          setUnitSearchText('');
                          setErrorMsg(null);
                          setMismatchFixVehicle(null);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-red-300 text-red-800 font-semibold rounded-md hover:bg-red-100 cursor-pointer"
                      >
                        <span>Sesuaikan Jenis Unit ke {mismatchFixVehicle.modelSeries}</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Ambiguous candidate selection */}
                {ambiguousCandidates.length > 0 && (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                    <div className="px-3.5 py-2 bg-slate-50 text-xs font-semibold text-slate-700">
                      Pilih salah satu unit yang cocok untuk masuk:
                    </div>
                    {ambiguousCandidates.map((cand) => {
                      const summary = countMatchingPortalContent(cand, sections);
                      return (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() =>
                            handleProceedWithVehicle(
                              cand,
                              vinInput.trim().toUpperCase() || getPrimaryVehicleVin(cand)
                            )
                          }
                          className="w-full px-3.5 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-slate-900">
                              {cand.modelSeries}
                            </div>
                            <div className="text-xs text-slate-600 font-mono truncate">
                              VIN: {cand.chassisCode}
                            </div>
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              {summary.totalItems} item konten cocok · {cand.engineType || '-'}
                            </div>
                          </div>
                          <ArrowRight className="w-4 h-4 text-[#041E42] shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Primary & Secondary Actions */}
                <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <button
                    type="submit"
                    disabled={matchingInProgress}
                    className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
                  >
                    <span>
                      {matchingInProgress ? 'Membuka Portal...' : 'Oke — Cocokkan & Masuk Portal'}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  {role === 'editor' && (
                    <button
                      type="button"
                      onClick={onEnterAllForEditor}
                      className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs sm:text-sm font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Layers className="w-4 h-4 text-[#D6001C]" />
                      <span>Mode Editor (Semua Unit)</span>
                    </button>
                  )}
                </div>
              </form>
            )}

            <div className="pt-3 border-t border-slate-100 space-y-2.5 text-xs text-slate-600">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-4 h-4 text-[#041E42] shrink-0" />
                  <span className="truncate">
                    {!isPlaceholderData
                      ? `Buku aktif di memori iPad: ${vehicles.length} armada · ${totalBookItems} data teknis siap offline.`
                      : 'Unit dengan tipe sama berbagi 1 sumber data dan otomatis tersaring sesuai VIN.'}
                  </span>
                </div>
                {!dataLoading && !isPlaceholderData && onRestoreFromJsonFile && (
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-[#041E42] font-semibold cursor-pointer shrink-0">
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {restoringFile ? 'Memuat File Buku...' : 'Muat / Ganti File Buku'}
                    </span>
                    <input
                      type="file"
                      disabled={restoringFile}
                      accept=".json,.gz,.json.gz,application/json,application/gzip,application/x-gzip"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) setPendingBookFile(file);
                      }}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              {pendingBookFile && onRestoreFromJsonFile && (
                <div className="p-2.5 rounded-lg bg-sky-50 border border-sky-200 flex flex-wrap items-center justify-between gap-2 text-[#041E42]">
                  <span>
                    Ganti isi memori iPad dengan buku <strong>{pendingBookFile.name}</strong>? Data offline saat ini akan digantikan oleh isi file tersebut.
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={restoringFile}
                      onClick={() => setPendingBookFile(null)}
                      className="px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      disabled={restoringFile}
                      onClick={async () => {
                        const target = pendingBookFile;
                        setPendingBookFile(null);
                        await onRestoreFromJsonFile(target);
                      }}
                      className="px-2.5 py-1 rounded bg-[#041E42] hover:bg-[#0A2D5E] text-white font-semibold cursor-pointer"
                    >
                      {restoringFile ? 'Memuat...' : 'Ya, Muat Buku'}
                    </button>
                  </div>
                </div>
              )}

              {!isPlaceholderData && recoveryMessage && (
                <p className="text-[11px] font-medium text-emerald-700">{recoveryMessage}</p>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};

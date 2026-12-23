import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CalendarClock,
  Car,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Cpu,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Info,
  Layers,
  Link2,
  Maximize2,
  MessageSquarePlus,
  Plus,
  Printer,
  RotateCcw,
  Rows3,
  Search,
  Trash2,
  Upload,
  Wrench,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CsvImportModal } from './CsvImportModal';
import { ManualPdfDiagramPickerModal } from './ManualPdfDiagramPickerModal';
import {
  ManualTableListEditor,
  ManualTableView,
  sanitizeManualTableBlock,
} from './ManualTableEditor';
import { PrintPreviewModal } from './PrintPreviewModal';
import { VinScopeInputs } from './VinScopeInputs';
import {
  PrintableDocumentSpec,
  triggerPortalPrint,
} from '../utils/printPortalDocument';
import {
  PartLinkedText,
  RelatedPartNumbersBar,
  RelatedPartNumbersInput,
  TechnicalImageAttachment,
  TechnicalImagePickerInput,
} from './PartLinkHelpers';
import { IMG_WIRING_SCHEMATIC, SCANIA_MAIN_GROUPS } from '../data/scaniaStructure';
import {
  compressImageFileToDataUrl,
  estimateSectionPayloadBytes,
} from '../services/portalService';
import {
  LOCAL_SECTION_SAFE_BYTE_LIMIT,
  resolveLocalMediaUrl,
} from '../services/localPortalStore';
import {
  PartCatalogMatch,
  formatPartNumberListInput,
  parsePartNumberListInput,
} from '../utils/partCatalogLookup';
import {
  extractVehicleVins,
  formatVinListInput,
  matchesVehicleAndVin,
  parseVinListInput,
} from '../utils/vehicleMatcher';
import { ScaniaMultiShell } from './ScaniaGroupRail';
import { usePinchZoom } from '../hooks/usePinchZoom';
import { useResolvedMediaUrl } from '../hooks/useResolvedMediaUrl';
import {
  ContentModuleKey,
  FaultCodeEntry,
  FlatRateEntry,
  MainGroupDef,
  MaintenanceSchedule,
  ManualDiagramAttachment,
  ManualEntry,
  ManualTableBlock,
  ManualTableSection,
  PickListItem,
  ServiceBulletin,
  VehicleModel,
  ViewerContribution,
  WiringDiagram,
} from '../types';

const VehicleTagsPicker: React.FC<{
  vehicles: VehicleModel[];
  selectedIds: string[];
  onChange: (nextIds: string[]) => void;
}> = ({ vehicles, selectedIds, onChange }) => {
  if (vehicles.length === 0) return null;
  return (
    <div>
      <label className="block font-semibold text-slate-700 mb-1">
        Berlaku untuk Model Kendaraan (kosongkan = Semua Model)
      </label>
      <div className="flex flex-wrap gap-1.5">
        {vehicles.map((v) => {
          const checked = selectedIds.includes(v.id);
          return (
            <label
              key={v.id}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] cursor-pointer ${
                checked
                  ? 'bg-[#041E42] text-white border-[#041E42]'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() =>
                  onChange(
                    checked
                      ? selectedIds.filter((id) => id !== v.id)
                      : [...selectedIds, v.id]
                  )
                }
                className="hidden"
              />
              <span>{v.modelSeries}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
};

function getManualDiagramsList(entry: ManualEntry | null | undefined): ManualDiagramAttachment[] {
  if (!entry) return [];
  const list = (entry.diagrams || []).filter((d) => d && (d.imageUrl || '').trim());
  if (list.length > 0) return list;
  const legacyUrl = (entry.imageUrl || '').trim();
  if (!legacyUrl) return [];
  return [
    {
      id: `man_img_legacy_${entry.id}`,
      imageUrl: legacyUrl,
      caption: (entry.imageCaption || '').trim() || undefined,
    },
  ];
}

function getManualExtraDiagramsList(
  list: ManualDiagramAttachment[] | undefined
): ManualDiagramAttachment[] {
  return (list || []).filter((d) => d && (d.imageUrl || '').trim());
}

function isVectorSvgMediaUrl(url: string): boolean {
  const clean = (url || '').trim().toLowerCase();
  return clean.startsWith('data:image/svg+xml') || /\.svg(\?|$)/.test(clean);
}

interface ParsedManualStep {
  raw: string;
  kind: 'heading' | 'warning' | 'caution' | 'note' | 'step';
  text: string;
  stepNumber?: number;
}

function parseManualStepLine(rawLine: string): Omit<ParsedManualStep, 'stepNumber'> {
  const trimmed = (rawLine || '').trim();
  const headingMatch = trimmed.match(/^(?:##+\s*|==+\s*)(.+?)(?:\s*==+)?$/);
  if (headingMatch) {
    return { raw: trimmed, kind: 'heading', text: headingMatch[1].trim() };
  }
  const warningMatch = trimmed.match(/^(?:PERINGATAN|WARNING|DANGER|BAHAYA)\s*[:：\-]\s*(.+)$/i);
  if (warningMatch) {
    return { raw: trimmed, kind: 'warning', text: warningMatch[1].trim() };
  }
  const cautionMatch = trimmed.match(/^(?:PERHATIAN|CAUTION)\s*[:：\-]\s*(.+)$/i);
  if (cautionMatch) {
    return { raw: trimmed, kind: 'caution', text: cautionMatch[1].trim() };
  }
  const noteMatch = trimmed.match(/^(?:CATATAN|NOTE|INFO)\s*[:：\-]\s*(.+)$/i);
  if (noteMatch) {
    return { raw: trimmed, kind: 'note', text: noteMatch[1].trim() };
  }
  return { raw: trimmed, kind: 'step', text: trimmed };
}

function parseManualStepsWithNumbers(lines: string[]): ParsedManualStep[] {
  let stepCounter = 0;
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const base = parseManualStepLine(line);
      if (base.kind === 'step') {
        stepCounter += 1;
        return { ...base, stepNumber: stepCounter };
      }
      return base;
    });
}

function extractReferencedDiagramIndices(text: string, totalDiagrams: number): number[] {
  if (!text || totalDiagrams <= 0) return [];
  const found = new Set<number>();
  const rx = /\b(?:gambar|gbr\.?|fig\.?|figure|image|img\.?)\s*(\d{1,3})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = rx.exec(text)) !== null) {
    const num = parseInt(match[1], 10);
    if (num >= 1 && num <= totalDiagrams) {
      found.add(num - 1);
    }
  }
  return Array.from(found).sort((a, b) => a - b);
}

const ManualDiagramThumb: React.FC<{ imageUrl: string; alt: string }> = ({ imageUrl, alt }) => {
  const resolved = useResolvedMediaUrl(imageUrl);
  const isSvg = isVectorSvgMediaUrl(resolved || imageUrl);
  return (
    <div className="relative w-24 h-16 rounded border border-slate-200 bg-white overflow-hidden shrink-0 flex items-center justify-center">
      {resolved ? (
        <img
          src={resolved}
          alt={alt}
          referrerPolicy="no-referrer"
          className="w-full h-full object-contain"
        />
      ) : (
        <ImageIcon className="w-4 h-4 text-slate-400" />
      )}
      <span className="absolute bottom-0.5 right-0.5 px-1 py-0.2 rounded bg-slate-900/75 text-white text-[9px] font-mono leading-tight">
        {isSvg ? 'SVG' : 'IMG'}
      </span>
    </div>
  );
};

const ManualDiagramCard: React.FC<{
  diagram: ManualDiagramAttachment;
  index: number;
  fallbackTitle: string;
  compact?: boolean;
  onZoom: (resolvedUrl: string, caption: string) => void;
}> = ({ diagram, index, fallbackTitle, compact = false, onZoom }) => {
  const resolved = useResolvedMediaUrl(diagram.imageUrl);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  const captionText = (diagram.caption || '').trim();
  const isSvg = isVectorSvgMediaUrl(resolved || diagram.imageUrl);

  return (
    <div className="border border-slate-200 rounded-lg overflow-hidden bg-white shadow-xs">
      <div
        className={`bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-xs ${
          compact ? 'px-2.5 py-1.5' : 'px-3 py-2'
        }`}
      >
        <div className="min-w-0 flex items-center gap-2">
          <span className="font-mono font-bold text-[#041E42] bg-white border border-slate-200 px-1.5 py-0.5 rounded text-[11px] shrink-0">
            Gambar {index + 1}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[#041E42]/10 text-[#041E42] font-semibold text-[10px] shrink-0">
            {isSvg ? 'Vektor SVG' : 'Gambar'}
          </span>
          {diagram.linkedStep && diagram.linkedStep >= 1 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#0284C7] font-semibold text-[10px] shrink-0 tabular-nums">
              <Link2 className="w-2.5 h-2.5" />
              Langkah {diagram.linkedStep}
            </span>
          )}
          {captionText && (
            <span className="text-slate-700 font-medium truncate">{captionText}</span>
          )}
        </div>
        {resolved && !failed && (
          <button
            type="button"
            onClick={() => onZoom(resolved, captionText || `${fallbackTitle} — Gambar ${index + 1}`)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer shrink-0 no-print"
          >
            <ZoomIn className="w-3 h-3" />
            <span>Zoom</span>
          </button>
        )}
      </div>

      {failed ? (
        <div className="p-6 text-center text-xs text-slate-500 bg-slate-50">
          <ImageIcon className="w-6 h-6 text-slate-400 mx-auto mb-1" />
          <span>Gambar tidak dapat dimuat.</span>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            if (resolved) {
              onZoom(resolved, captionText || `${fallbackTitle} — Gambar ${index + 1}`);
            }
          }}
          title="Klik untuk memperbesar diagram"
          className={`w-full bg-white flex items-center justify-center cursor-zoom-in hover:bg-slate-50/40 transition-colors ${
            compact ? 'p-2' : 'p-3'
          }`}
        >
          <img
            src={resolved || undefined}
            alt={captionText || `${fallbackTitle} — Gambar ${index + 1}`}
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className={`w-auto max-w-full object-contain print-diagram-img ${
              compact ? 'max-h-[260px]' : 'max-h-[420px]'
            }`}
          />
        </button>
      )}
    </div>
  );
};

const ManualDiagramZoomLightbox: React.FC<{
  target: {
    list: Array<{ url: string; caption: string }>;
    index: number;
  } | null;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
}> = ({ target, onChangeIndex, onClose }) => {
  const currentItem = target ? target.list[target.index] || target.list[0] || null : null;
  const [baseSize, setBaseSize] = useState<{ width: number; height: number } | null>(null);
  const {
    zoom,
    isPinching,
    scrollContainerRef,
    zoomIn,
    zoomOut,
    resetZoom,
  } = usePinchZoom({ minZoom: 1, maxZoom: 8, resetKey: currentItem?.url || '' });

  useEffect(() => {
    setBaseSize(null);
  }, [currentItem?.url]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && target.index > 0) {
        e.preventDefault();
        onChangeIndex(target.index - 1);
      } else if (e.key === 'ArrowRight' && target.index < target.list.length - 1) {
        e.preventDefault();
        onChangeIndex(target.index + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onChangeIndex, onClose]);

  if (!target || !currentItem) return null;

  const hasMultiple = target.list.length > 1;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/80 flex items-center justify-center p-2 sm:p-4 no-print"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-xl w-full max-w-5xl h-[88vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-2.5 bg-[#041E42] text-white flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <h4 className="text-xs sm:text-sm font-bold truncate">{currentItem.caption}</h4>
            <p className="text-[11px] text-slate-300">
              Cubit layar (pinch) atau gunakan tombol +/- untuk memperbesar detail vektor
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {hasMultiple && (
              <div className="flex items-center gap-0.5 bg-white/10 border border-white/20 rounded px-1 py-0.5">
                <button
                  type="button"
                  disabled={target.index <= 0}
                  onClick={() => onChangeIndex(target.index - 1)}
                  title="Gambar Sebelumnya (←)"
                  aria-label="Gambar Sebelumnya"
                  className="p-1 rounded hover:bg-white/15 disabled:opacity-35 text-white cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-[11px] text-white px-1.5 tabular-nums">
                  {target.index + 1}/{target.list.length}
                </span>
                <button
                  type="button"
                  disabled={target.index >= target.list.length - 1}
                  onClick={() => onChangeIndex(target.index + 1)}
                  title="Gambar Berikutnya (→)"
                  aria-label="Gambar Berikutnya"
                  className="p-1 rounded hover:bg-white/15 disabled:opacity-35 text-white cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-0.5 bg-white/10 border border-white/20 rounded px-1 py-0.5">
              <button
                type="button"
                onClick={zoomOut}
                title="Perkecil"
                className="p-1 rounded hover:bg-white/15 text-white cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={resetZoom}
                title="Reset Zoom"
                className="p-1 rounded hover:bg-white/15 text-white cursor-pointer"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={zoomIn}
                title="Perbesar"
                className="p-1 rounded hover:bg-white/15 text-white cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-[11px] text-white px-1.5 tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup pratinjau gambar"
              className="p-1.5 rounded text-slate-200 hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div
          ref={scrollContainerRef}
          style={{ touchAction: 'pan-x pan-y' }}
          className="flex-1 min-h-0 overflow-auto p-4 bg-slate-100 select-none"
        >
          <div
            style={
              zoom !== 1 && baseSize
                ? {
                    width: `${baseSize.width * zoom}px`,
                    height: `${baseSize.height * zoom}px`,
                  }
                : undefined
            }
            className={`relative mx-auto ${zoom !== 1 && baseSize ? '' : 'w-full'}`}
          >
            <div
              style={
                zoom !== 1 && baseSize
                  ? isPinching
                    ? {
                        width: `${baseSize.width}px`,
                        height: `${baseSize.height}px`,
                        transform: `scale(${zoom})`,
                        transformOrigin: '0 0',
                      }
                    : {
                        width: `${baseSize.width * zoom}px`,
                        height: `${baseSize.height * zoom}px`,
                      }
                  : undefined
              }
            >
              <img
                src={currentItem.url}
                alt={currentItem.caption}
                referrerPolicy="no-referrer"
                draggable={false}
                onLoad={(e) => {
                  if (zoom !== 1 && baseSize !== null) return;
                  const w = e.currentTarget.clientWidth;
                  const h = e.currentTarget.clientHeight;
                  if (w > 0 && h > 0) setBaseSize({ width: w, height: h });
                }}
                className={
                  zoom !== 1 && baseSize
                    ? 'w-full h-full block rounded border border-slate-200 bg-white select-none'
                    : 'max-h-[74vh] w-auto max-w-full mx-auto block rounded border border-slate-200 bg-white select-none'
                }
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const ManualDiagramListEditor: React.FC<{
  title: string;
  subtitle: string;
  items: ManualDiagramAttachment[];
  uploading: boolean;
  stepCount?: number;
  onChangeItems: React.Dispatch<React.SetStateAction<ManualDiagramAttachment[]>>;
  onSetUploading: (val: boolean) => void;
  onSetError: (msg: string | null) => void;
  onOpenPdfPicker: () => void;
  captionPlaceholder?: string;
}> = ({
  title,
  subtitle,
  items,
  uploading,
  stepCount,
  onChangeItems,
  onSetUploading,
  onSetError,
  onOpenPdfPicker,
  captionPlaceholder = 'Keterangan gambar (opsional)',
}) => {
  const [urlInput, setUrlInput] = useState('');

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    onSetUploading(true);
    onSetError(null);
    try {
      const added: ManualDiagramAttachment[] = [];
      for (const file of files) {
        const url = await compressImageFileToDataUrl(file, {
          maxSvgDataUrlLength: 60_000_000,
          targetWebpChars: 750_000,
        });
        const cleanName = file.name.replace(/\.[^.]+$/, '').trim();
        added.push({
          id: `man_img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          imageUrl: url,
          caption: cleanName || undefined,
        });
      }
      onChangeItems((prev) => [...prev, ...added]);
    } catch (err) {
      onSetError(
        err instanceof Error ? err.message : 'Gagal memproses file gambar atau vektor SVG.'
      );
    } finally {
      onSetUploading(false);
      e.target.value = '';
    }
  };

  const handlePasteImage = async (e: React.ClipboardEvent<HTMLInputElement>) => {
    const clipItems = Array.from(e.clipboardData?.items || []);
    const imgItem = clipItems.find((it) => it.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    e.preventDefault();
    onSetUploading(true);
    onSetError(null);
    try {
      const url = await compressImageFileToDataUrl(file, {
        maxSvgDataUrlLength: 60_000_000,
        targetWebpChars: 750_000,
      });
      onChangeItems((prev) => [
        ...prev,
        {
          id: `man_img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          imageUrl: url,
        },
      ]);
    } catch (err) {
      onSetError(err instanceof Error ? err.message : 'Gagal menempel gambar.');
    } finally {
      onSetUploading(false);
    }
  };

  const handleAddUrl = () => {
    const url = urlInput.trim();
    if (!url) return;
    onSetError(null);
    onChangeItems((prev) => [
      ...prev,
      {
        id: `man_img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        imageUrl: url,
      },
    ]);
    setUrlInput('');
  };

  const moveItem = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    onChangeItems((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  };

  return (
    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/75 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <label className="font-semibold text-slate-800 block">{title}</label>
          <p className="text-[11px] text-slate-500">{subtitle}</p>
        </div>
        <span className="font-mono text-[11px] text-slate-600 font-semibold">
          {items.length} lampiran
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 rounded-md font-semibold text-slate-700 cursor-pointer">
          <Upload className="w-3.5 h-3.5" />
          <span>{uploading ? 'Memproses...' : 'Unggah Gambar / Vektor SVG'}</span>
          <input
            type="file"
            accept="image/*,.svg"
            multiple
            onChange={handleUploadFiles}
            className="hidden"
          />
        </label>
        <button
          type="button"
          onClick={onOpenPdfPicker}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#041E42] hover:bg-[#0A2D5E] text-white rounded-md font-semibold cursor-pointer"
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Ekstrak Vektor / Gambar dari PDF</span>
        </button>
      </div>

      <div className="flex gap-2">
        <input
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          onPaste={handlePasteImage}
          placeholder="Atau tempel URL eksternal (https://...) / paste gambar dari clipboard"
          className="flex-1 min-w-0 border border-slate-300 bg-white rounded-md px-2.5 py-1.5 font-mono text-[11px]"
        />
        <button
          type="button"
          onClick={handleAddUrl}
          disabled={!urlInput.trim()}
          className="px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 font-semibold text-slate-700 cursor-pointer shrink-0"
        >
          Tambah URL
        </button>
      </div>

      {items.length > 0 && (
        <div className="space-y-2 pt-1">
          {items.map((diag, idx) => (
            <div
              key={diag.id}
              className="p-2 rounded-md border border-slate-200 bg-white flex items-center gap-2.5"
            >
              <ManualDiagramThumb
                imageUrl={diag.imageUrl}
                alt={diag.caption || `Gambar ${idx + 1}`}
              />
              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-bold text-[#041E42]">
                    Gambar {idx + 1}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveItem(idx, -1)}
                      title="Geser naik"
                      className="p-1 rounded border border-slate-200 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === items.length - 1}
                      onClick={() => moveItem(idx, 1)}
                      title="Geser turun"
                      className="p-1 rounded border border-slate-200 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onChangeItems((prev) => prev.filter((item) => item.id !== diag.id))
                      }
                      title="Hapus gambar"
                      className="p-1 rounded text-red-600 hover:bg-red-50 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-1.5">
                  <input
                    type="text"
                    value={diag.caption || ''}
                    onChange={(e) => {
                      const nextCap = e.target.value;
                      onChangeItems((prev) =>
                        prev.map((item) =>
                          item.id === diag.id ? { ...item, caption: nextCap } : item
                        )
                      );
                    }}
                    placeholder={captionPlaceholder}
                    className="flex-1 min-w-0 border border-slate-200 rounded px-2 py-1 text-[11px]"
                  />
                  {typeof stepCount === 'number' && stepCount > 0 && (
                    <label className="inline-flex items-center gap-1 shrink-0 text-[10px] text-slate-600">
                      <Link2 className="w-3 h-3 text-[#0284C7] shrink-0" />
                      <select
                        value={diag.linkedStep && diag.linkedStep >= 1 ? String(diag.linkedStep) : ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const parsed = raw ? parseInt(raw, 10) : undefined;
                          onChangeItems((prev) =>
                            prev.map((item) =>
                              item.id === diag.id
                                ? {
                                    ...item,
                                    linkedStep:
                                      parsed && Number.isFinite(parsed) && parsed >= 1
                                        ? parsed
                                        : undefined,
                                  }
                                : item
                            )
                          );
                        }}
                        aria-label={`Tautkan Gambar ${idx + 1} ke langkah kerja`}
                        className="border border-slate-200 bg-slate-50 rounded px-1.5 py-1 text-[11px] font-medium text-slate-700 cursor-pointer"
                      >
                        <option value="">Bagian atas (umum)</option>
                        {Array.from({ length: Math.max(stepCount, diag.linkedStep || 0) }, (_, sIdx) => (
                          <option key={sIdx + 1} value={String(sIdx + 1)}>
                            Langkah {sIdx + 1}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/* 1. WORKSHOP MANUALS */
export const ManualsView: React.FC<{
  items: ManualEntry[];
  vehicles?: VehicleModel[];
  mainGroups?: MainGroupDef[];
  onSaveMainGroups?: (nextGroups: MainGroupDef[]) => Promise<void>;
  selectedVehicleId: string;
  activeVin?: string;
  globalQuery: string;
  canEdit: boolean;
  canPrintExport: boolean;
  onSave: (next: ManualEntry[]) => Promise<void>;
  openTreeSignal?: number;
}> = ({ items, vehicles = [], mainGroups, onSaveMainGroups, selectedVehicleId, activeVin = '', globalQuery, canEdit, canPrintExport, onSave, openTreeSignal = 0 }) => {
  const activeMainGroups = useMemo(
    () => (mainGroups && mainGroups.length > 0 ? mainGroups : SCANIA_MAIN_GROUPS),
    [mainGroups]
  );
  const [selectedGroupCode, setSelectedGroupCode] = useState<string>(
    () => activeMainGroups[1]?.code || activeMainGroups[0]?.code || '01'
  );
  const [treeOpen, setTreeOpen] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth >= 1024
  );
  const [wsmTab, setWsmTab] = useState<'work' | 'function' | 'spec' | 'overview'>('work');

  useEffect(() => {
    if (
      activeMainGroups.length > 0 &&
      !activeMainGroups.some((g) => g.code === selectedGroupCode)
    ) {
      setSelectedGroupCode(activeMainGroups[0].code);
    }
  }, [activeMainGroups, selectedGroupCode]);

  useEffect(() => {
    if (openTreeSignal > 0) {
      setTreeOpen(true);
    }
  }, [openTreeSignal]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ManualEntry | null>(null);
  const [editingGroupTitle, setEditingGroupTitle] = useState(false);
  const [groupTitleDraft, setGroupTitleDraft] = useState('');
  const [savingGroupTitle, setSavingGroupTitle] = useState(false);

  const [docCode, setDocCode] = useState('');
  const [groupCode, setGroupCode] = useState('01');
  const [title, setTitle] = useState('');
  const [specialTools, setSpecialTools] = useState('');
  const [safetyWarning, setSafetyWarning] = useState('');
  const [functionDescInput, setFunctionDescInput] = useState('');
  const [overviewInput, setOverviewInput] = useState('');
  const [stepsText, setStepsText] = useState('');
  const [torqueRows, setTorqueRows] = useState<Array<{ component: string; spec: string; note: string }>>([]);
  const [torqueBulkMode, setTorqueBulkMode] = useState(false);
  const [torquesText, setTorquesText] = useState('');
  const [editTab, setEditTab] = useState<'work' | 'function' | 'spec' | 'overview' | 'meta'>('work');
  const [diagramsList, setDiagramsList] = useState<ManualDiagramAttachment[]>([]);
  const [functionDiagramsList, setFunctionDiagramsList] = useState<ManualDiagramAttachment[]>([]);
  const [overviewDiagramsList, setOverviewDiagramsList] = useState<ManualDiagramAttachment[]>([]);
  const [tablesList, setTablesList] = useState<ManualTableBlock[]>([]);
  const [diagramUploading, setDiagramUploading] = useState(false);
  const [diagramError, setDiagramError] = useState<string | null>(null);
  const [pdfDiagramPickerOpen, setPdfDiagramPickerOpen] = useState(false);
  const [pdfDiagramTarget, setPdfDiagramTarget] = useState<'work' | 'function' | 'overview'>('work');
  const [zoomedDiagram, setZoomedDiagram] = useState<{
    list: Array<{ url: string; caption: string }>;
    index: number;
  } | null>(null);
  const [resolvedPrintDiagrams, setResolvedPrintDiagrams] = useState<
    Array<{ url: string; caption?: string }>
  >([]);
  const [resolvedFunctionPrintDiagrams, setResolvedFunctionPrintDiagrams] = useState<
    Array<{ url: string; caption?: string }>
  >([]);
  const [resolvedOverviewPrintDiagrams, setResolvedOverviewPrintDiagrams] = useState<
    Array<{ url: string; caption?: string }>
  >([]);
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [includeVinsText, setIncludeVinsText] = useState('');
  const [excludeVinsText, setExcludeVinsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [printPreviewDoc, setPrintPreviewDoc] = useState<PrintableDocumentSpec | null>(null);
  const [wsmLayout, setWsmLayout] = useState<'stacked' | 'split'>(() => {
    try {
      return typeof window !== 'undefined' &&
        window.localStorage.getItem('portal_ss9_wsm_layout') === 'split'
        ? 'split'
        : 'stacked';
    } catch {
      return 'stacked';
    }
  });
  const [splitDiagramIdx, setSplitDiagramIdx] = useState(0);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);
  const stepsTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const vehicleFilteredItems = useMemo(() => {
    return items.filter((m) =>
      matchesVehicleAndVin({
        vehicleIds: m.vehicleIds,
        includeVins: m.includeVins,
        excludeVins: m.excludeVins,
        selectedVehicleId,
        activeVin,
      })
    );
  }, [items, selectedVehicleId, activeVin]);

  const countsByGroup = useMemo(() => {
    const map: Record<string, number> = {};
    for (const grp of activeMainGroups) {
      map[grp.code] = 0;
    }
    for (const m of vehicleFilteredItems) {
      const code = m.groupCode || '00';
      map[code] = (map[code] || 0) + 1;
    }
    return map;
  }, [activeMainGroups, vehicleFilteredItems]);

  const filtered = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    return vehicleFilteredItems.filter((m) => {
      if ((m.groupCode || '00') !== selectedGroupCode) return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.docCode.toLowerCase().includes(q) ||
        m.steps.some((s) => s.toLowerCase().includes(q)) ||
        m.specialTools.toLowerCase().includes(q) ||
        (m.functionDescription || '').toLowerCase().includes(q) ||
        (m.overview || '').toLowerCase().includes(q) ||
        getManualDiagramsList(m).some((d) => (d.caption || '').toLowerCase().includes(q)) ||
        getManualExtraDiagramsList(m.functionDiagrams).some((d) =>
          (d.caption || '').toLowerCase().includes(q)
        ) ||
        getManualExtraDiagramsList(m.overviewDiagrams).some((d) =>
          (d.caption || '').toLowerCase().includes(q)
        )
      );
    });
  }, [vehicleFilteredItems, selectedGroupCode, globalQuery]);

  const crossGroupMatches = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    if (!q) return [];
    return vehicleFilteredItems.filter(
      (m) =>
        m.title.toLowerCase().includes(q) ||
        m.docCode.toLowerCase().includes(q) ||
        m.steps.some((s) => s.toLowerCase().includes(q)) ||
        (m.functionDescription || '').toLowerCase().includes(q) ||
        (m.overview || '').toLowerCase().includes(q) ||
        getManualDiagramsList(m).some((d) => (d.caption || '').toLowerCase().includes(q)) ||
        getManualExtraDiagramsList(m.functionDiagrams).some((d) =>
          (d.caption || '').toLowerCase().includes(q)
        ) ||
        getManualExtraDiagramsList(m.overviewDiagrams).some((d) =>
          (d.caption || '').toLowerCase().includes(q)
        )
    );
  }, [vehicleFilteredItems, globalQuery]);

  const currentGroupDef =
    activeMainGroups.find((g) => g.code === selectedGroupCode) ||
    activeMainGroups[0] ||
    SCANIA_MAIN_GROUPS[1];

  const active = filtered.find((m) => m.id === selectedId) || filtered[0] || null;
  const activeDiagrams = useMemo(() => getManualDiagramsList(active), [active]);
  const activeFunctionDiagrams = useMemo(
    () => getManualExtraDiagramsList(active?.functionDiagrams),
    [active]
  );
  const activeOverviewDiagrams = useMemo(
    () => getManualExtraDiagramsList(active?.overviewDiagrams),
    [active]
  );

  const parsedActiveSteps = useMemo(
    () => parseManualStepsWithNumbers(active?.steps || []),
    [active?.steps]
  );

  const actionStepCount = useMemo(
    () => parsedActiveSteps.filter((s) => s.kind === 'step').length,
    [parsedActiveSteps]
  );

  const editorActionStepCount = useMemo(() => {
    return parseManualStepsWithNumbers(stepsText.split('\n')).filter((s) => s.kind === 'step')
      .length;
  }, [stepsText]);

  const { unlinkedActiveDiagrams, diagramsByStep } = useMemo(() => {
    const unlinked: Array<{ diag: ManualDiagramAttachment; index: number }> = [];
    const byStep = new Map<number, Array<{ diag: ManualDiagramAttachment; index: number }>>();
    activeDiagrams.forEach((diag, index) => {
      const targetStep = diag.linkedStep;
      if (targetStep && targetStep >= 1 && targetStep <= actionStepCount) {
        const list = byStep.get(targetStep) || [];
        list.push({ diag, index });
        byStep.set(targetStep, list);
      } else {
        unlinked.push({ diag, index });
      }
    });
    return { unlinkedActiveDiagrams: unlinked, diagramsByStep: byStep };
  }, [activeDiagrams, actionStepCount]);

  const activeTables = useMemo(
    () => (Array.isArray(active?.tables) ? active!.tables! : []),
    [active]
  );

  const { activeWorkTablesUnlinked, workTablesByStep } = useMemo(() => {
    const unlinked: ManualTableBlock[] = [];
    const byStep = new Map<number, ManualTableBlock[]>();
    for (const tbl of activeTables) {
      if (tbl.section !== 'work') continue;
      if (tbl.linkedStep && tbl.linkedStep >= 1 && tbl.linkedStep <= actionStepCount) {
        const list = byStep.get(tbl.linkedStep) || [];
        list.push(tbl);
        byStep.set(tbl.linkedStep, list);
      } else {
        unlinked.push(tbl);
      }
    }
    return { activeWorkTablesUnlinked: unlinked, workTablesByStep: byStep };
  }, [activeTables, actionStepCount]);

  const activeFunctionTables = useMemo(
    () => activeTables.filter((t) => t.section === 'function'),
    [activeTables]
  );
  const activeSpecTables = useMemo(
    () => activeTables.filter((t) => t.section === 'spec'),
    [activeTables]
  );
  const activeOverviewTables = useMemo(
    () => activeTables.filter((t) => t.section === 'overview'),
    [activeTables]
  );

  const getEditorTablesForSection = (section: ManualTableSection) =>
    tablesList.filter((t) => t.section === section);

  const setEditorTablesForSection = (section: ManualTableSection, nextForSection: ManualTableBlock[]) => {
    setTablesList((prev) => [
      ...prev.filter((t) => t.section !== section),
      ...nextForSection.map((t) => ({ ...t, section })),
    ]);
  };

  useEffect(() => {
    setSplitDiagramIdx(0);
    if (!active?.id) {
      setCompletedSteps([]);
      return;
    }
    try {
      const raw = window.localStorage.getItem(`portal_ss9_wsm_done_${active.id}`);
      if (!raw) {
        setCompletedSteps([]);
        return;
      }
      const parsed = JSON.parse(raw);
      setCompletedSteps(
        Array.isArray(parsed) ? parsed.filter((n): n is number => typeof n === 'number') : []
      );
    } catch {
      setCompletedSteps([]);
    }
  }, [active?.id]);

  const toggleCompletedStep = (stepNumber: number) => {
    if (!active?.id) return;
    setCompletedSteps((prev) => {
      const next = prev.includes(stepNumber)
        ? prev.filter((n) => n !== stepNumber)
        : [...prev, stepNumber].sort((a, b) => a - b);
      try {
        window.localStorage.setItem(`portal_ss9_wsm_done_${active.id}`, JSON.stringify(next));
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  const resetCompletedSteps = () => {
    setCompletedSteps([]);
    if (!active?.id) return;
    try {
      window.localStorage.removeItem(`portal_ss9_wsm_done_${active.id}`);
    } catch {
      // ignore storage restrictions
    }
  };

  const setAndPersistWsmLayout = (next: 'stacked' | 'split') => {
    setWsmLayout(next);
    try {
      window.localStorage.setItem('portal_ss9_wsm_layout', next);
    } catch {
      // ignore storage restrictions
    }
  };

  const openWorkDiagramZoom = (idx: number, fallbackUrl?: string, fallbackCaption?: string) => {
    if (!active) return;
    const list = resolvedPrintDiagrams.map((d, i) => ({
      url: d.url,
      caption: (d.caption || '').trim() || `${active.title} — Gambar ${i + 1}`,
    }));
    if (list.length > idx && list[idx]?.url) {
      setZoomedDiagram({ list, index: idx });
    } else if (fallbackUrl) {
      setZoomedDiagram({
        list: [{ url: fallbackUrl, caption: fallbackCaption || `${active.title} — Gambar ${idx + 1}` }],
        index: 0,
      });
    }
  };

  const insertStepTemplate = (prefix: string) => {
    const el = stepsTextareaRef.current;
    const needsLeadingNewline = stepsText.length > 0 && !stepsText.endsWith('\n');
    if (!el) {
      setStepsText((prev) => `${prev}${needsLeadingNewline ? '\n' : ''}${prefix}`);
      return;
    }
    const start = el.selectionStart ?? stepsText.length;
    const end = el.selectionEnd ?? stepsText.length;
    const before = stepsText.slice(0, start);
    const after = stepsText.slice(end);
    const pre = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
    const post = after.length > 0 && !after.startsWith('\n') ? '\n' : '';
    const nextValue = `${before}${pre}${prefix}${post}${after}`;
    setStepsText(nextValue);
    window.requestAnimationFrame(() => {
      el.focus();
      const cursor = before.length + pre.length + prefix.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  useEffect(() => {
    let cancelled = false;
    const resolveList = async (list: ManualDiagramAttachment[]) => {
      if (list.length === 0) return [];
      const resolved = await Promise.all(
        list.map(async (d) => ({
          url: await resolveLocalMediaUrl(d.imageUrl),
          caption: d.caption,
        }))
      );
      return resolved.filter((d) => Boolean(d.url));
    };

    void Promise.all([
      resolveList(activeDiagrams),
      resolveList(activeFunctionDiagrams),
      resolveList(activeOverviewDiagrams),
    ]).then(([workList, fnList, ovList]) => {
      if (!cancelled) {
        setResolvedPrintDiagrams(workList);
        setResolvedFunctionPrintDiagrams(fnList);
        setResolvedOverviewPrintDiagrams(ovList);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeDiagrams, activeFunctionDiagrams, activeOverviewDiagrams]);

  const parsedTools = useMemo(() => {
    if (!active?.specialTools?.trim()) return [];
    return active.specialTools
      .split(/[,;\n]+/)
      .map((raw) => raw.trim())
      .filter(Boolean)
      .map((item) => {
        const match = item.match(/^([0-9]{2,6}(?:\s+[0-9]{2,4})?|[A-Z0-9-]{3,12})\s+(.+)$/);
        if (match) {
          return { number: match[1].trim(), designation: match[2].trim() };
        }
        return { number: 'STD', designation: item };
      });
  }, [active?.specialTools]);

  const openModal = (
    entry: ManualEntry | null,
    initialTab?: 'work' | 'function' | 'spec' | 'overview' | 'meta'
  ) => {
    setEditing(entry);
    const targetGrp = entry?.groupCode || selectedGroupCode;
    const nextIdx = (countsByGroup[targetGrp] || 0) + 1;
    setDocCode(entry?.docCode || `WM-${targetGrp}-${String(nextIdx).padStart(3, '0')}`);
    setGroupCode(targetGrp);
    setTitle(entry?.title || '');
    setSpecialTools(entry?.specialTools || '');
    setSafetyWarning(entry?.safetyWarning || '');
    setFunctionDescInput(entry?.functionDescription || '');
    setOverviewInput(entry?.overview || '');
    setStepsText(entry ? entry.steps.join('\n') : '');
    const initialTorques = entry
      ? entry.torques.map((t) => ({ component: t.component, spec: t.spec, note: t.note }))
      : [{ component: 'Baut Pengikat', spec: '47 Nm', note: 'Kencangkan bertahap' }];
    setTorqueRows(initialTorques);
    setTorqueBulkMode(false);
    setTorquesText(
      initialTorques.map((t) => `${t.component} | ${t.spec} | ${t.note}`).join('\n')
    );
    setEditTab(initialTab || (entry ? wsmTab : 'meta'));
    setDiagramsList(getManualDiagramsList(entry));
    setFunctionDiagramsList(getManualExtraDiagramsList(entry?.functionDiagrams));
    setOverviewDiagramsList(getManualExtraDiagramsList(entry?.overviewDiagrams));
    setTablesList(
      Array.isArray(entry?.tables) ? entry!.tables!.map((t) => sanitizeManualTableBlock(t)) : []
    );
    setDiagramError(null);
    setPdfDiagramPickerOpen(false);
    setPdfDiagramTarget('work');
    setVehicleIds(entry?.vehicleIds || (selectedVehicleId !== 'all' ? [selectedVehicleId] : []));
    setIncludeVinsText(formatVinListInput(entry?.includeVins));
    setExcludeVinsText(formatVinListInput(entry?.excludeVins));
    setModalOpen(true);
  };

  const openPdfPickerFor = (target: 'work' | 'function' | 'overview') => {
    setPdfDiagramTarget(target);
    setPdfDiagramPickerOpen(true);
  };

  const parseBulkTorqueText = (raw: string) =>
    raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [component = '', spec = '', note = ''] = line.split('|').map((p) => p.trim());
        return { component, spec, note };
      });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setEditTab('meta');
      setDiagramError('Judul Prosedur wajib diisi pada tab Info & Kendaraan.');
      return;
    }
    setSaving(true);
    setDiagramError(null);
    try {
      const steps = stepsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const torques = (torqueBulkMode ? parseBulkTorqueText(torquesText) : torqueRows)
        .map((t) => ({
          component: t.component.trim(),
          spec: t.spec.trim(),
          note: t.note.trim(),
        }))
        .filter((t) => t.component || t.spec || t.note);
      const sanitizeDiagrams = (list: ManualDiagramAttachment[]): ManualDiagramAttachment[] =>
        list
          .filter((d) => (d.imageUrl || '').trim())
          .map((d) => ({
            id: d.id,
            imageUrl: d.imageUrl.trim(),
            caption: (d.caption || '').trim() || undefined,
            ...(typeof d.linkedStep === 'number' && Number.isFinite(d.linkedStep) && d.linkedStep >= 1
              ? { linkedStep: Math.floor(d.linkedStep) }
              : {}),
          }));

      const cleanedDiagrams = sanitizeDiagrams(diagramsList);
      const cleanedFunctionDiagrams = sanitizeDiagrams(functionDiagramsList);
      const cleanedOverviewDiagrams = sanitizeDiagrams(overviewDiagramsList);
      const cleanedTables = tablesList.map((t) => sanitizeManualTableBlock(t));

      const record: ManualEntry = {
        id: editing?.id || `man_${Date.now()}`,
        docCode: docCode.trim() || `WM-${groupCode}-001`,
        groupCode,
        title: title.trim(),
        vehicleIds,
        includeVins: parseVinListInput(includeVinsText),
        excludeVins: parseVinListInput(excludeVinsText),
        specialTools: specialTools.trim(),
        safetyWarning: safetyWarning.trim(),
        functionDescription: functionDescInput.trim(),
        overview: overviewInput.trim(),
        steps,
        torques,
        diagrams: cleanedDiagrams,
        functionDiagrams: cleanedFunctionDiagrams,
        overviewDiagrams: cleanedOverviewDiagrams,
        tables: cleanedTables,
        imageUrl: cleanedDiagrams[0]?.imageUrl || '',
        imageCaption: cleanedDiagrams[0]?.caption || '',
        updatedAtIso: new Date().toISOString(),
      };

      const next = editing ? items.map((i) => (i.id === editing.id ? record : i)) : [record, ...items];
      await onSave(next);
      setSelectedGroupCode(groupCode);
      setSelectedId(record.id);
      setModalOpen(false);
    } catch (err) {
      setDiagramError(
        err instanceof Error ? err.message : 'Gagal menyimpan manual. Periksa ukuran data.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    await onSave(items.filter((i) => i.id !== id));
    setSelectedId(null);
    setConfirmDeleteId(null);
  };

  const handleSaveGroupTitle = async () => {
    const cleanTitle = groupTitleDraft.trim().slice(0, 80);
    if (!cleanTitle || !onSaveMainGroups) return;
    setSavingGroupTitle(true);
    try {
      const nextGroups = activeMainGroups.map((g) =>
        g.code === selectedGroupCode ? { ...g, title: cleanTitle } : g
      );
      await onSaveMainGroups(nextGroups);
      setEditingGroupTitle(false);
    } finally {
      setSavingGroupTitle(false);
    }
  };

  const scrollToSection = (sectionDomId: string) => {
    const el = document.getElementById(sectionDomId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <>
      <ScaniaMultiShell
        selectedGroupCode={selectedGroupCode}
        onSelectGroupCode={(code) => {
          setSelectedGroupCode(code);
          setSelectedId(null);
          setConfirmDeleteId(null);
          setEditingGroupTitle(false);
        }}
        mainGroups={activeMainGroups}
        onSaveMainGroups={onSaveMainGroups}
        treeOpen={treeOpen}
        onToggleTree={setTreeOpen}
        countsByGroup={countsByGroup}
        subgroups={filtered.map((m) => ({
          id: m.id,
          code: m.docCode,
          title: m.title,
        }))}
        activeSubgroupId={active?.id || null}
        onSelectSubgroup={(id) => {
          setSelectedId(id);
          setConfirmDeleteId(null);
        }}
        canEdit={canEdit}
        onAddSubgroup={() => openModal(null)}
        addButtonLabel={`Tambah Manual Grup ${selectedGroupCode}`}
        breadcrumb={
          <>
            <span className="text-slate-600 font-medium">WSM</span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            {editingGroupTitle ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={groupTitleDraft}
                  onChange={(e) => setGroupTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveGroupTitle();
                    } else if (e.key === 'Escape') {
                      setEditingGroupTitle(false);
                    }
                  }}
                  className="border border-slate-300 rounded px-2 py-0.5 text-xs font-semibold text-slate-900 focus:outline-none focus:border-[#041E42]"
                />
                <button
                  type="button"
                  disabled={savingGroupTitle}
                  onClick={() => void handleSaveGroupTitle()}
                  className="px-2 py-0.5 bg-[#041E42] text-white text-[11px] font-semibold rounded cursor-pointer disabled:opacity-50"
                >
                  Simpan
                </button>
                <button
                  type="button"
                  onClick={() => setEditingGroupTitle(false)}
                  className="px-2 py-0.5 border border-slate-300 text-[11px] rounded cursor-pointer"
                >
                  Batal
                </button>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setTreeOpen(true)}
                  className="font-semibold text-[#0070D2] hover:underline cursor-pointer"
                >
                  {selectedGroupCode} {currentGroupDef.title}
                </button>
                {canEdit && onSaveMainGroups && (
                  <button
                    type="button"
                    onClick={() => {
                      setGroupTitleDraft(currentGroupDef.title);
                      setEditingGroupTitle(true);
                    }}
                    title="Ubah Nama Grup"
                    aria-label="Ubah Nama Grup"
                    className="p-0.5 text-slate-400 hover:text-[#041E42] rounded cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}

            {active && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <button
                  type="button"
                  onClick={() => setTreeOpen(true)}
                  className="font-mono text-[#0070D2] hover:underline font-medium cursor-pointer"
                >
                  {active.docCode}
                </button>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <span className="text-slate-500 truncate max-w-[260px]">{active.title}</span>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => openModal(active, 'meta')}
                    title="Ubah Kode & Judul Manual"
                    aria-label="Ubah Kode & Judul Manual"
                    className="p-0.5 text-slate-400 hover:text-[#041E42] rounded cursor-pointer shrink-0"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                )}
              </>
            )}
          </>
        }
        topBanner={
          globalQuery.trim() && crossGroupMatches.length > 0 ? (
            <div>
              <p className="text-xs font-semibold text-slate-700 mb-2">
                Hasil Pencarian Manual Lintas Grup ({crossGroupMatches.length} dokumen ditemukan)
              </p>
              <div className="flex flex-wrap gap-2">
                {crossGroupMatches.slice(0, 8).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setSelectedGroupCode(m.groupCode || '00');
                      setSelectedId(m.id);
                      setTreeOpen(false);
                    }}
                    className="text-left px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-xs transition-colors cursor-pointer"
                  >
                    <span className="font-mono font-semibold text-[#D6001C] mr-1.5">
                      [{m.groupCode}]
                    </span>
                    <span className="font-medium text-slate-800">{m.title}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : undefined
        }
      >

        {/* Selected Manual Procedure Card with Scania WSM 4-Tab Bar */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 lg:p-5 bg-white print-expand">
          {!active ? (
            <div className="py-12 text-center">
              <BookOpen className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="mt-3 text-sm font-semibold text-slate-700">
                Belum ada dokumen manual pada Grup {selectedGroupCode} ({currentGroupDef.title}).
              </p>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => openModal(null)}
                  className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-[#041E42] text-white text-xs font-semibold rounded-lg cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Buat Manual Pertama untuk Grup {selectedGroupCode}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              {/* Scania 4-Tab Navigation + Print/Edit Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-0">
                <div className="flex flex-wrap items-end gap-1 -mb-px">
                  {(
                    [
                      { key: 'work', label: 'Work description' },
                      { key: 'function', label: 'Function description' },
                      { key: 'spec', label: 'Specification' },
                      { key: 'overview', label: 'Overview' },
                    ] as const
                  ).map((tab) => {
                    const isActiveTab = wsmTab === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => setWsmTab(tab.key)}
                        className={`px-4 py-2 text-xs font-semibold border border-b-0 rounded-t transition-colors cursor-pointer ${
                          isActiveTab
                            ? 'bg-[#64748B] text-white border-[#64748B]'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-slate-900'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2 pb-2 no-print">
                  {canPrintExport && (
                    <button
                      type="button"
                      onClick={() => {
                        const tabLabelMap = {
                          work: 'Work description',
                          function: 'Function description',
                          spec: 'Specification',
                          overview: 'Overview',
                        } as const;
                        const doc: PrintableDocumentSpec = {
                          kind: 'manual',
                          title: active.title,
                          docCode: active.docCode,
                          tabLabel: tabLabelMap[wsmTab],
                          metaLine: [
                            `Grup ${active.groupCode} (${currentGroupDef.title})`,
                            active.specialTools ? `Special Tools: ${active.specialTools}` : '',
                            activeVin ? `VIN ${activeVin}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · '),
                          summary: [
                            active.safetyWarning ? `PERINGATAN KESELAMATAN: ${active.safetyWarning}` : '',
                            wsmTab === 'function'
                              ? active.functionDescription?.trim() ||
                                `Prosedur ${active.docCode} (${active.title}) berada pada Main Group ${active.groupCode} — ${currentGroupDef.title}.`
                              : wsmTab === 'overview'
                              ? active.overview?.trim() ||
                                `Dokumen WSM ini mencakup ${active.steps.length} langkah kerja standar dan ${active.torques.length} spesifikasi pengencangan torsi untuk komponen pada grup ${active.groupCode} (${currentGroupDef.title}).`
                              : '',
                          ]
                            .filter(Boolean)
                            .join('\n\n'),
                          steps: parsedActiveSteps.map((s) => {
                            if (s.kind === 'heading') return `[${s.text}]`;
                            if (s.kind === 'warning') return `PERINGATAN: ${s.text}`;
                            if (s.kind === 'caution') return `PERHATIAN: ${s.text}`;
                            if (s.kind === 'note') return `CATATAN: ${s.text}`;
                            return s.text;
                          }),
                          specs: active.torques.map((t) => ({
                            label: t.component,
                            value: [t.spec, t.note].filter(Boolean).join(' — '),
                          })),
                          diagrams:
                            wsmTab === 'function'
                              ? resolvedFunctionPrintDiagrams
                              : wsmTab === 'overview'
                              ? resolvedOverviewPrintDiagrams
                              : resolvedPrintDiagrams,
                          tables: activeTables.filter((t) => t.section === wsmTab),
                        };
                        triggerPortalPrint(doc, () => setPrintPreviewDoc(doc));
                      }}
                      title="Cetak Prosedur"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#0284C7]/40 rounded text-xs font-semibold text-[#041E42] hover:bg-slate-50 cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Cetak</span>
                    </button>
                  )}
                  {canEdit && (
                    <>
                      <button
                        type="button"
                        onClick={() => openModal(active, wsmTab)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#041E42] text-white rounded text-xs font-semibold cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>
                          {wsmTab === 'work'
                            ? 'Edit Prosedur'
                            : wsmTab === 'function'
                            ? 'Edit Deskripsi'
                            : wsmTab === 'spec'
                            ? 'Edit Spesifikasi'
                            : 'Edit Overview'}
                        </span>
                      </button>
                      {confirmDeleteId === active.id ? (
                        <div className="flex items-center gap-1 text-xs">
                          <button
                            type="button"
                            onClick={() => handleDelete(active.id)}
                            className="px-2.5 py-1.5 bg-red-600 text-white rounded font-semibold cursor-pointer"
                          >
                            Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2.5 py-1.5 border border-slate-300 rounded font-semibold cursor-pointer"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(active.id)}
                          title="Hapus Manual"
                          className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {/* Tab 1: Work description (Authentic Scania Procedure + Tools + Steps) */}
              {wsmTab === 'work' && (
                <div className="space-y-6">
                  <div className="border-b border-slate-200 pb-2">
                    <span className="inline-block bg-[#64748B] text-white text-xs font-semibold px-4 py-1.5 rounded-sm">
                      Procedure
                    </span>
                  </div>

                  <div>
                    <h2 className="text-lg font-bold text-slate-600 border-b border-slate-300 pb-1 inline-block">
                      {active.title} - Procedure
                    </h2>

                    {/* Clickable Anchor Links matching Scania Multi WSM */}
                    <div className="mt-3 flex flex-col items-start gap-1 text-xs">
                      {parsedTools.length > 0 && (
                        <button
                          type="button"
                          onClick={() => scrollToSection('wsm-tools')}
                          className="font-bold text-[#0284C7] hover:underline cursor-pointer"
                        >
                          Tools - Special equipment &amp; fixtures
                        </button>
                      )}
                      {active.safetyWarning && (
                        <button
                          type="button"
                          onClick={() => scrollToSection('wsm-safety')}
                          className="font-bold text-[#0284C7] hover:underline cursor-pointer"
                        >
                          Safety warning &amp; preparation
                        </button>
                      )}
                      {activeDiagrams.length > 0 && (
                        <button
                          type="button"
                          onClick={() => scrollToSection('wsm-diagrams')}
                          className="font-bold text-[#0284C7] hover:underline cursor-pointer"
                        >
                          Diagrams &amp; illustrations ({activeDiagrams.length})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => scrollToSection('wsm-steps')}
                        className="font-bold text-[#0284C7] hover:underline cursor-pointer"
                      >
                        Removal / Fitting / Work steps ({active.steps.length})
                      </button>
                      {active.torques.length > 0 && (
                        <button
                          type="button"
                          onClick={() => scrollToSection('wsm-torques')}
                          className="font-bold text-[#0284C7] hover:underline cursor-pointer"
                        >
                          Tightening torques ({active.torques.length})
                        </button>
                      )}
                    </div>
                  </div>

                  {parsedTools.length > 0 && (
                    <div id="wsm-tools" className="space-y-2 pt-2 border-t border-slate-200">
                      <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                        <span aria-hidden="true">▸</span>
                        <span>Tools</span>
                      </h3>
                      <div className="overflow-x-auto border border-slate-200 rounded">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#041E42] text-white">
                            <tr>
                              <th className="py-2.5 px-4 font-semibold w-40">Number</th>
                              <th className="py-2.5 px-4 font-semibold">Designation</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 bg-white">
                            {parsedTools.map((tool, idx) => (
                              <tr key={idx} className="hover:bg-slate-50">
                                <td className="py-2.5 px-4 font-mono font-semibold text-[#0284C7] tabular-nums">
                                  {tool.number}
                                </td>
                                <td className="py-2.5 px-4 text-slate-800">{tool.designation}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {active.safetyWarning && (
                    <div
                      id="wsm-safety"
                      className="p-4 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-3"
                    >
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <div className="text-xs sm:text-sm text-amber-950">
                        <span className="font-bold block mb-0.5">Peringatan Keselamatan Kerja</span>
                        {active.safetyWarning}
                      </div>
                    </div>
                  )}

                  {activeDiagrams.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 no-print">
                      <span className="text-[11px] font-medium text-slate-500">
                        Tata letak gambar &amp; instruksi:
                      </span>
                      <div className="inline-flex items-center p-0.5 rounded-md bg-slate-100 border border-slate-200 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setAndPersistWsmLayout('stacked')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded font-semibold cursor-pointer ${
                            wsmLayout === 'stacked'
                              ? 'bg-white text-[#041E42] shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <Rows3 className="w-3.5 h-3.5" />
                          <span>Tumpuk (Inline)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setAndPersistWsmLayout('split')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded font-semibold cursor-pointer ${
                            wsmLayout === 'split'
                              ? 'bg-white text-[#041E42] shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <Columns2 className="w-3.5 h-3.5" />
                          <span>Berdampingan (Sticky)</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {wsmLayout === 'split' && activeDiagrams.length > 0 ? (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                      {/* Sticky Diagram Viewer */}
                      <div
                        id="wsm-diagrams"
                        className="lg:col-span-5 lg:sticky lg:top-4 space-y-2.5"
                      >
                        {(() => {
                          const safeIdx = Math.max(
                            0,
                            Math.min(activeDiagrams.length - 1, splitDiagramIdx)
                          );
                          const currentDiag = activeDiagrams[safeIdx];
                          return (
                            <>
                              <ManualDiagramCard
                                key={currentDiag.id || safeIdx}
                                diagram={currentDiag}
                                index={safeIdx}
                                fallbackTitle={active.title}
                                onZoom={(url, caption) => openWorkDiagramZoom(safeIdx, url, caption)}
                              />
                              {activeDiagrams.length > 1 && (
                                <div className="flex flex-wrap items-center gap-1.5 no-print">
                                  {activeDiagrams.map((d, i) => (
                                    <button
                                      key={d.id || i}
                                      type="button"
                                      onClick={() => setSplitDiagramIdx(i)}
                                      className={`px-2 py-1 rounded border text-[11px] font-mono font-semibold cursor-pointer transition-colors ${
                                        i === safeIdx
                                          ? 'bg-[#041E42] text-white border-[#041E42]'
                                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                                      }`}
                                      title={d.caption || `Gambar ${i + 1}`}
                                    >
                                      Gbr {i + 1}
                                      {d.linkedStep ? ` · L${d.linkedStep}` : ''}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </>
                          );
                        })()}
                      </div>

                      {/* Scrollable Rich Steps Column */}
                      <div id="wsm-steps" className="lg:col-span-7 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-bold text-slate-900">
                            Langkah Kerja Standar
                          </h4>
                          {actionStepCount > 0 && (
                            <div className="flex items-center gap-2 text-[11px] no-print">
                              <span className="font-mono font-semibold text-slate-600 tabular-nums">
                                {completedSteps.filter((n) => n >= 1 && n <= actionStepCount).length} / {actionStepCount} selesai
                              </span>
                              {completedSteps.length > 0 && (
                                <button
                                  type="button"
                                  onClick={resetCompletedSteps}
                                  className="inline-flex items-center gap-1 text-[#0284C7] hover:underline font-semibold cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>Reset</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        {actionStepCount > 0 && completedSteps.length > 0 && (
                          <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden no-print">
                            <div
                              className="h-full bg-emerald-600 transition-all duration-200"
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.round(
                                    (completedSteps.filter((n) => n >= 1 && n <= actionStepCount)
                                      .length /
                                      actionStepCount) *
                                      100
                                  )
                                )}%`,
                              }}
                            />
                          </div>
                        )}
                        <ol className="space-y-2.5 text-sm text-slate-700">
                          {parsedActiveSteps.map((entry, idx) => {
                            if (entry.kind === 'heading') {
                              return (
                                <li
                                  key={idx}
                                  className="pt-3 pb-1 border-b border-slate-300 text-xs sm:text-sm font-bold uppercase tracking-wide text-[#041E42]"
                                >
                                  {entry.text}
                                </li>
                              );
                            }
                            if (entry.kind === 'warning') {
                              return (
                                <li
                                  key={idx}
                                  className="p-3 rounded-lg bg-amber-50 border border-amber-300 flex items-start gap-2.5 text-xs sm:text-sm text-amber-950"
                                >
                                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                                  <div>
                                    <span className="font-bold uppercase tracking-wide text-[11px] block mb-0.5">
                                      Peringatan
                                    </span>
                                    {entry.text}
                                  </div>
                                </li>
                              );
                            }
                            if (entry.kind === 'caution') {
                              return (
                                <li
                                  key={idx}
                                  className="p-3 rounded-lg bg-orange-50 border border-orange-200 flex items-start gap-2.5 text-xs sm:text-sm text-orange-950"
                                >
                                  <AlertTriangle className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
                                  <div>
                                    <span className="font-bold uppercase tracking-wide text-[11px] block mb-0.5">
                                      Perhatian
                                    </span>
                                    {entry.text}
                                  </div>
                                </li>
                              );
                            }
                            if (entry.kind === 'note') {
                              return (
                                <li
                                  key={idx}
                                  className="p-3 rounded-lg bg-sky-50 border border-sky-200 flex items-start gap-2.5 text-xs sm:text-sm text-sky-950"
                                >
                                  <Info className="w-4 h-4 text-[#0284C7] shrink-0 mt-0.5" />
                                  <div>
                                    <span className="font-bold uppercase tracking-wide text-[11px] block mb-0.5">
                                      Catatan
                                    </span>
                                    {entry.text}
                                  </div>
                                </li>
                              );
                            }
                            const num = entry.stepNumber || 1;
                            const isDone = completedSteps.includes(num);
                            const linked = diagramsByStep.get(num) || [];
                            const referencedIndices = extractReferencedDiagramIndices(
                              entry.text,
                              activeDiagrams.length
                            );
                            const chipIndices = Array.from(
                              new Set([...linked.map((l) => l.index), ...referencedIndices])
                            ).sort((a, b) => a - b);
                            return (
                              <li
                                key={idx}
                                onClick={() => {
                                  if (linked.length > 0) setSplitDiagramIdx(linked[0].index);
                                }}
                                className={`flex items-start gap-3 p-2 -mx-2 rounded-lg transition-colors ${
                                  linked.length > 0 ? 'hover:bg-sky-50/60 cursor-pointer' : ''
                                } ${isDone ? 'bg-emerald-50/45' : ''}`}
                              >
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleCompletedStep(num);
                                  }}
                                  title={
                                    isDone
                                      ? `Langkah ${num} selesai — klik untuk batal`
                                      : `Tandai langkah ${num} selesai`
                                  }
                                  className={`font-mono text-xs font-bold w-6 h-6 rounded flex items-center justify-center shrink-0 mt-0.5 tabular-nums cursor-pointer transition-colors ${
                                    isDone
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-[#041E42] text-white hover:bg-[#0284C7]'
                                  }`}
                                >
                                  {isDone ? <Check className="w-3.5 h-3.5" /> : num}
                                </button>
                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <span
                                    className={`leading-relaxed block ${
                                      isDone ? 'line-through text-slate-400' : 'text-slate-700'
                                    }`}
                                  >
                                    {entry.text}
                                  </span>
                                  {chipIndices.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5 no-print">
                                      {chipIndices.map((dIdx) => (
                                        <button
                                          key={dIdx}
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setSplitDiagramIdx(dIdx);
                                          }}
                                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer ${
                                            splitDiagramIdx === dIdx
                                              ? 'bg-[#0284C7] text-white border-[#0284C7]'
                                              : 'bg-sky-50 text-[#0284C7] border-sky-200 hover:bg-sky-100'
                                          }`}
                                        >
                                          <ImageIcon className="w-3 h-3" />
                                          <span>Tampilkan Gambar {dIdx + 1}</span>
                                        </button>
                                      ))}
                                    </div>
                                  )}
                                  {(workTablesByStep.get(num) || []).length > 0 && (
                                    <div className="pt-1.5 space-y-2">
                                      {(workTablesByStep.get(num) || []).map((tbl, tIdx) => (
                                        <ManualTableView key={tbl.id || tIdx} table={tbl} compact />
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ol>
                      </div>
                    </div>
                  ) : (
                    <>
                      {unlinkedActiveDiagrams.length > 0 && (
                        <div id="wsm-diagrams" className="space-y-3">
                          <h4 className="text-sm font-bold text-slate-900">
                            Gambar &amp; Diagram Prosedur ({unlinkedActiveDiagrams.length})
                          </h4>
                          <div
                            className={`grid gap-4 ${
                              unlinkedActiveDiagrams.length > 1
                                ? 'grid-cols-1 lg:grid-cols-2'
                                : 'grid-cols-1'
                            }`}
                          >
                            {unlinkedActiveDiagrams.map(({ diag, index }) => (
                              <ManualDiagramCard
                                key={diag.id || index}
                                diagram={diag}
                                index={index}
                                fallbackTitle={active.title}
                                onZoom={(url, caption) => openWorkDiagramZoom(index, url, caption)}
                              />
                            ))}
                          </div>
                        </div>
                      )}

                      <div id="wsm-steps" className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-bold text-slate-900">
                            Langkah Kerja Standar
                          </h4>
                          {actionStepCount > 0 && (
                            <div className="flex items-center gap-2 text-[11px] no-print">
                              <span className="font-mono font-semibold text-slate-600 tabular-nums">
                                {completedSteps.filter((n) => n >= 1 && n <= actionStepCount).length} / {actionStepCount} selesai
                              </span>
                              {completedSteps.length > 0 && (
                                <button
                                  type="button"
                                  onClick={resetCompletedSteps}
                                  className="inline-flex items-center gap-1 text-[#0284C7] hover:underline font-semibold cursor-pointer"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>Reset</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        {actionStepCount > 0 && completedSteps.length > 0 && (
                          <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden no-print">
                            <div
                              className="h-full bg-emerald-600 transition-all duration-200"
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.round(
                                    (completedSteps.filter((n) => n >= 1 && n <= actionStepCount)
                                      .length /
                                      actionStepCount) *
                                      100
                                  )
                                )}%`,
                              }}
                            />
                          </div>
                        )}
                        <ol className="space-y-2.5 text-sm text-slate-700">
                          {parsedActiveSteps.map((entry, idx) => {
                            if (entry.kind === 'heading') {
                              return (
                                <li
                                  key={idx}
                                  className="pt-3 pb-1 border-b border-slate-300 text-xs sm:text-sm font-bold uppercase tracking-wide text-[#041E42]"
                                >
                                  {entry.text}
                                </li>
                              );
                            }
                            if (entry.kind === 'warning') {
                              return (
                                <li
                                  key={idx}
                                  className="p-3 rounded-lg bg-amber-50 border border-amber-300 flex items-start gap-2.5 text-xs sm:text-sm text-amber-950"
                                >
                                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                                  <div>
                                    <span className="font-bold uppercase tracking-wide text-[11px] block mb-0.5">
                                      Peringatan
                                    </span>
                                    {entry.text}
                                  </div>
                                </li>
                              );
                            }
                            if (entry.kind === 'caution') {
                              return (
                                <li
                                  key={idx}
                                  className="p-3 rounded-lg bg-orange-50 border border-orange-200 flex items-start gap-2.5 text-xs sm:text-sm text-orange-950"
                                >
                                  <AlertTriangle className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
                                  <div>
                                    <span className="font-bold uppercase tracking-wide text-[11px] block mb-0.5">
                                      Perhatian
                                    </span>
                                    {entry.text}
                                  </div>
                                </li>
                              );
                            }
                            if (entry.kind === 'note') {
                              return (
                                <li
                                  key={idx}
                                  className="p-3 rounded-lg bg-sky-50 border border-sky-200 flex items-start gap-2.5 text-xs sm:text-sm text-sky-950"
                                >
                                  <Info className="w-4 h-4 text-[#0284C7] shrink-0 mt-0.5" />
                                  <div>
                                    <span className="font-bold uppercase tracking-wide text-[11px] block mb-0.5">
                                      Catatan
                                    </span>
                                    {entry.text}
                                  </div>
                                </li>
                              );
                            }
                            const num = entry.stepNumber || 1;
                            const isDone = completedSteps.includes(num);
                            const linked = diagramsByStep.get(num) || [];
                            const linkedIdxSet = new Set(linked.map((l) => l.index));
                            const refOnlyIndices = extractReferencedDiagramIndices(
                              entry.text,
                              activeDiagrams.length
                            ).filter((dIdx) => !linkedIdxSet.has(dIdx));
                            return (
                              <li key={idx} className="space-y-2">
                                <div className="flex items-start gap-3">
                                  <button
                                    type="button"
                                    onClick={() => toggleCompletedStep(num)}
                                    title={
                                      isDone
                                        ? `Langkah ${num} selesai — klik untuk batal`
                                        : `Tandai langkah ${num} selesai`
                                    }
                                    className={`font-mono text-xs font-bold w-6 h-6 rounded flex items-center justify-center shrink-0 mt-0.5 tabular-nums cursor-pointer transition-colors ${
                                      isDone
                                        ? 'bg-emerald-600 text-white'
                                        : 'bg-[#041E42] text-white hover:bg-[#0284C7]'
                                    }`}
                                  >
                                    {isDone ? <Check className="w-3.5 h-3.5" /> : num}
                                  </button>
                                  <div className="min-w-0 flex-1 space-y-1.5">
                                    <span
                                      className={`leading-relaxed block ${
                                        isDone ? 'line-through text-slate-400' : 'text-slate-700'
                                      }`}
                                    >
                                      {entry.text}
                                    </span>
                                    {refOnlyIndices.length > 0 && (
                                      <div className="flex flex-wrap gap-1.5 no-print">
                                        {refOnlyIndices.map((dIdx) => (
                                          <button
                                            key={dIdx}
                                            type="button"
                                            onClick={() => openWorkDiagramZoom(dIdx)}
                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#0284C7] hover:bg-sky-100 text-[11px] font-semibold cursor-pointer"
                                          >
                                            <ImageIcon className="w-3 h-3" />
                                            <span>Lihat Gambar {dIdx + 1}</span>
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                {linked.length > 0 && (
                                  <div
                                    className={`pl-9 grid gap-3 ${
                                      linked.length > 1
                                        ? 'grid-cols-1 md:grid-cols-2'
                                        : 'grid-cols-1 max-w-2xl'
                                    }`}
                                  >
                                    {linked.map(({ diag, index }) => (
                                      <ManualDiagramCard
                                        key={diag.id || index}
                                        diagram={diag}
                                        index={index}
                                        fallbackTitle={active.title}
                                        compact
                                        onZoom={(url, caption) =>
                                          openWorkDiagramZoom(index, url, caption)
                                        }
                                      />
                                    ))}
                                  </div>
                                )}
                                {(workTablesByStep.get(num) || []).length > 0 && (
                                  <div className="pl-9 space-y-3">
                                    {(workTablesByStep.get(num) || []).map((tbl, tIdx) => (
                                      <ManualTableView key={tbl.id || tIdx} table={tbl} compact />
                                    ))}
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ol>
                      </div>
                    </>
                  )}

                  {active.torques.length > 0 && (
                    <div id="wsm-torques">
                      <h4 className="text-sm font-bold text-slate-900 mb-2">Tabel Spesifikasi Torsi</h4>
                      <div className="overflow-x-auto border border-slate-200 rounded-lg">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#041E42] text-white">
                            <tr>
                              <th className="py-2.5 px-3 font-semibold">Komponen / Baut</th>
                              <th className="py-2.5 px-3 font-semibold">Nilai Torsi</th>
                              <th className="py-2.5 px-3 font-semibold">Catatan</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {active.torques.map((t, i) => (
                              <tr key={i} className="hover:bg-slate-50">
                                <td className="py-2.5 px-3 font-medium text-slate-900">{t.component}</td>
                                <td className="py-2.5 px-3 font-mono font-semibold text-[#D6001C] tabular-nums">
                                  {t.spec}
                                </td>
                                <td className="py-2.5 px-3 text-slate-600">{t.note}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {activeWorkTablesUnlinked.length > 0 && (
                    <div className="space-y-4">
                      {activeWorkTablesUnlinked.map((tbl, tIdx) => (
                        <ManualTableView key={tbl.id || tIdx} table={tbl} />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Tab 2: Function description */}
              {wsmTab === 'function' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-slate-900">
                      Function description — {active.title}
                    </h3>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => openModal(active, 'function')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 rounded text-xs font-semibold text-[#041E42] cursor-pointer no-print"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit Function Description</span>
                      </button>
                    )}
                  </div>
                  <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                    {active.functionDescription?.trim() ||
                      `Prosedur ${active.docCode} (${active.title}) berada pada Main Group ${active.groupCode} — ${currentGroupDef.title}. Gunakan panel Work description untuk urutan pembongkaran, pemasangan, dan pemeriksaan sesuai standar bengkel, serta tab Specification untuk referensi torsi dan special tools.`}
                  </div>

                  {activeFunctionDiagrams.length > 0 && (
                    <div className="space-y-3">
                      <h4 className="text-sm font-bold text-slate-900">
                        Gambar &amp; Ilustrasi Cara Kerja ({activeFunctionDiagrams.length})
                      </h4>
                      <div
                        className={`grid gap-4 ${
                          activeFunctionDiagrams.length > 1
                            ? 'grid-cols-1 lg:grid-cols-2'
                            : 'grid-cols-1'
                        }`}
                      >
                        {activeFunctionDiagrams.map((diag, idx) => (
                          <ManualDiagramCard
                            key={diag.id || idx}
                            diagram={diag}
                            index={idx}
                            fallbackTitle={`${active.title} — Function Description`}
                            onZoom={(url, caption) => {
                              const fallbackList = resolvedFunctionPrintDiagrams.map((d, i) => ({
                                url: d.url,
                                caption:
                                  (d.caption || '').trim() ||
                                  `${active.title} — Function Description — Gambar ${i + 1}`,
                              }));
                              setZoomedDiagram({
                                list: fallbackList.length > idx ? fallbackList : [{ url, caption }],
                                index: fallbackList.length > idx ? idx : 0,
                              });
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {activeFunctionTables.length > 0 && (
                    <div className="space-y-4">
                      {activeFunctionTables.map((tbl, tIdx) => (
                        <ManualTableView key={tbl.id || tIdx} table={tbl} />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Tab 3: Specification */}
              {wsmTab === 'spec' && (
                <div className="space-y-5">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <h3 className="text-base font-bold text-slate-900">
                        Specification — Tightening Torques ({active.docCode})
                      </h3>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => openModal(active, 'spec')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 rounded text-xs font-semibold text-[#041E42] cursor-pointer no-print"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit Specification &amp; Tools</span>
                        </button>
                      )}
                    </div>
                    {active.torques.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Belum ada spesifikasi torsi tercatat untuk dokumen ini.
                      </p>
                    ) : (
                      <div className="overflow-x-auto border border-slate-200 rounded-lg">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#041E42] text-white">
                            <tr>
                              <th className="py-2.5 px-3 font-semibold">Komponen / Baut</th>
                              <th className="py-2.5 px-3 font-semibold">Nilai Torsi</th>
                              <th className="py-2.5 px-3 font-semibold">Catatan</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {active.torques.map((t, i) => (
                              <tr key={i}>
                                <td className="py-2.5 px-3 font-medium text-slate-900">{t.component}</td>
                                <td className="py-2.5 px-3 font-mono font-semibold text-[#D6001C] tabular-nums">
                                  {t.spec}
                                </td>
                                <td className="py-2.5 px-3 text-slate-600">{t.note}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {parsedTools.length > 0 && (
                    <div>
                      <h4 className="text-sm font-bold text-slate-900 mb-2">Special Tools Specification</h4>
                      <div className="overflow-x-auto border border-slate-200 rounded-lg">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                            <tr>
                              <th className="py-2 px-3 font-semibold w-40">Tool Number</th>
                              <th className="py-2 px-3 font-semibold">Designation</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {parsedTools.map((tool, i) => (
                              <tr key={i}>
                                <td className="py-2 px-3 font-mono font-semibold text-[#041E42]">
                                  {tool.number}
                                </td>
                                <td className="py-2 px-3 text-slate-700">{tool.designation}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {activeSpecTables.length > 0 && (
                    <div className="space-y-4">
                      {activeSpecTables.map((tbl, tIdx) => (
                        <ManualTableView key={tbl.id || tIdx} table={tbl} />
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Tab 4: Overview */}
              {wsmTab === 'overview' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-slate-900">Overview — {active.title}</h3>
                    {canEdit && (
                      <div className="flex items-center gap-2 no-print">
                        <button
                          type="button"
                          onClick={() => openModal(active, 'overview')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 rounded text-xs font-semibold text-[#041E42] cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit Overview</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openModal(active, 'meta')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 rounded text-xs font-semibold text-slate-700 cursor-pointer"
                        >
                          <span>Edit Info &amp; Kendaraan</span>
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                      <span className="text-slate-500 block">Kode Dokumen</span>
                      <span className="font-mono font-bold text-slate-900 mt-0.5 block">
                        {active.docCode}
                      </span>
                    </div>
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                      <span className="text-slate-500 block">Main Group</span>
                      <span className="font-semibold text-slate-900 mt-0.5 block">
                        {active.groupCode} — {currentGroupDef.title}
                      </span>
                    </div>
                    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50">
                      <span className="text-slate-500 block">Pembaruan Terakhir</span>
                      <span className="font-mono text-slate-900 mt-0.5 block tabular-nums">
                        {new Date(active.updatedAtIso).toLocaleDateString('id-ID')}
                      </span>
                    </div>
                  </div>
                  <div className="p-4 rounded-lg border border-slate-200 bg-white text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                    {active.overview?.trim() ||
                      `Dokumen WSM ini mencakup ${active.steps.length} langkah kerja standar dan ${active.torques.length} spesifikasi pengencangan torsi untuk komponen pada grup ${active.groupCode} (${currentGroupDef.title}).`}
                  </div>

                  {activeOverviewDiagrams.length > 0 && (
                    <div className="space-y-3">
                      <h4 className="text-sm font-bold text-slate-900">
                        Gambar &amp; Ilustrasi Overview ({activeOverviewDiagrams.length})
                      </h4>
                      <div
                        className={`grid gap-4 ${
                          activeOverviewDiagrams.length > 1
                            ? 'grid-cols-1 lg:grid-cols-2'
                            : 'grid-cols-1'
                        }`}
                      >
                        {activeOverviewDiagrams.map((diag, idx) => (
                          <ManualDiagramCard
                            key={diag.id || idx}
                            diagram={diag}
                            index={idx}
                            fallbackTitle={`${active.title} — Overview`}
                            onZoom={(url, caption) => {
                              const fallbackList = resolvedOverviewPrintDiagrams.map((d, i) => ({
                                url: d.url,
                                caption:
                                  (d.caption || '').trim() ||
                                  `${active.title} — Overview — Gambar ${i + 1}`,
                              }));
                              setZoomedDiagram({
                                list: fallbackList.length > idx ? fallbackList : [{ url, caption }],
                                index: fallbackList.length > idx ? idx : 0,
                              });
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {activeOverviewTables.length > 0 && (
                    <div className="space-y-4">
                      {activeOverviewTables.map((tbl, tIdx) => (
                        <ManualTableView key={tbl.id || tIdx} table={tbl} />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </ScaniaMultiShell>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 bg-[#041E42] text-white flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold truncate">
                  {editing ? `Edit Manual — ${editing.docCode}` : 'Tambah Manual Bengkel'}
                </h3>
                <p className="text-[11px] text-slate-300 truncate">
                  Pilih tab di bawah untuk mengedit setiap bagian secara terpisah.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Tutup jendela edit manual"
                className="p-1.5 rounded text-slate-200 hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Separated Modal Editor Tabs */}
            <div className="px-4 pt-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap gap-1 shrink-0">
              {(
                [
                  { key: 'meta', label: 'Info & Kendaraan' },
                  {
                    key: 'work',
                    label: `Work Description${diagramsList.length > 0 ? ` (${diagramsList.length} gbr)` : ''}`,
                  },
                  {
                    key: 'function',
                    label: `Function Description${functionDiagramsList.length > 0 ? ` (${functionDiagramsList.length} gbr)` : ''}`,
                  },
                  {
                    key: 'spec',
                    label: `Specification (${torqueBulkMode ? parseBulkTorqueText(torquesText).length : torqueRows.length})`,
                  },
                  {
                    key: 'overview',
                    label: `Overview${overviewDiagramsList.length > 0 ? ` (${overviewDiagramsList.length} gbr)` : ''}`,
                  },
                ] as const
              ).map((tab) => {
                const isActive = editTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setEditTab(tab.key)}
                    className={`px-3 py-2 text-xs font-semibold border border-b-0 rounded-t-md transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-white text-[#041E42] border-slate-200 shadow-xs'
                        : 'bg-slate-100/70 text-slate-600 border-transparent hover:bg-white/60 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleSave} className="flex-1 min-h-0 flex flex-col overflow-hidden text-xs">
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {diagramError && (
                  <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
                    {diagramError}
                  </div>
                )}

                {/* TAB: INFO & KENDARAAN */}
                {editTab === 'meta' && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Kode Dokumen</label>
                        <input
                          required
                          value={docCode}
                          onChange={(e) => setDocCode(e.target.value)}
                          className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block font-semibold text-slate-700 mb-1">
                          Sub-Menu / Main Group
                        </label>
                        <select
                          value={groupCode}
                          onChange={(e) => setGroupCode(e.target.value)}
                          className="w-full border border-slate-300 rounded-md px-3 py-2 bg-white"
                        >
                          {activeMainGroups.map((g) => (
                            <option key={g.code} value={g.code}>
                              {g.code} - {g.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Judul Prosedur</label>
                      <input
                        required
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        placeholder="Contoh: Penggantian Cylinder Head & Penyetelan Katup"
                        className="w-full border border-slate-300 rounded-md px-3 py-2"
                      />
                    </div>
                    <VehicleTagsPicker
                      vehicles={vehicles}
                      selectedIds={vehicleIds}
                      onChange={setVehicleIds}
                    />
                    <VinScopeInputs
                      vehicles={vehicles}
                      selectedVehicleIds={vehicleIds}
                      includeVinsText={includeVinsText}
                      excludeVinsText={excludeVinsText}
                      onChangeIncludeVinsText={setIncludeVinsText}
                      onChangeExcludeVinsText={setExcludeVinsText}
                    />
                  </div>
                )}

                {/* TAB: WORK DESCRIPTION (Keselamatan, Gambar/Vektor, Langkah Kerja) */}
                {editTab === 'work' && (
                  <div className="space-y-4">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Peringatan Keselamatan
                      </label>
                      <textarea
                        rows={2}
                        value={safetyWarning}
                        onChange={(e) => setSafetyWarning(e.target.value)}
                        placeholder="Peringatan keselamatan sebelum pembongkaran / pemasangan..."
                        className="w-full border border-slate-300 rounded-md px-3 py-2"
                      />
                    </div>

                    {/* Gambar & Diagram Vektor SVG / Foto Shop Manual */}
                    <ManualDiagramListEditor
                      title="Gambar & Diagram Prosedur (Vektor SVG / Foto)"
                      subtitle="Unggah file SVG/gambar, atau ekstrak dari PDF. Anda juga bisa menautkan tiap gambar langsung ke nomor langkah tertentu."
                      items={diagramsList}
                      uploading={diagramUploading}
                      stepCount={editorActionStepCount}
                      onChangeItems={setDiagramsList}
                      onSetUploading={setDiagramUploading}
                      onSetError={setDiagramError}
                      onOpenPdfPicker={() => openPdfPickerFor('work')}
                      captionPlaceholder="Keterangan gambar (mis. Urutan pengencangan baut cylinder head)"
                    />

                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="font-semibold text-slate-700">
                          Langkah Kerja (1 baris per langkah)
                        </label>
                        <div className="flex flex-wrap items-center gap-1 text-[10px]">
                          <button
                            type="button"
                            onClick={() => insertStepTemplate('## ')}
                            className="px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-[#041E42] cursor-pointer"
                          >
                            + Bagian
                          </button>
                          <button
                            type="button"
                            onClick={() => insertStepTemplate('PERINGATAN: ')}
                            className="px-2 py-0.5 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 font-semibold text-amber-900 cursor-pointer"
                          >
                            + Peringatan
                          </button>
                          <button
                            type="button"
                            onClick={() => insertStepTemplate('PERHATIAN: ')}
                            className="px-2 py-0.5 rounded border border-orange-200 bg-orange-50 hover:bg-orange-100 font-semibold text-orange-900 cursor-pointer"
                          >
                            + Perhatian
                          </button>
                          <button
                            type="button"
                            onClick={() => insertStepTemplate('CATATAN: ')}
                            className="px-2 py-0.5 rounded border border-sky-200 bg-sky-50 hover:bg-sky-100 font-semibold text-[#0284C7] cursor-pointer"
                          >
                            + Catatan
                          </button>
                        </div>
                      </div>
                      <textarea
                        ref={stepsTextareaRef}
                        rows={8}
                        value={stepsText}
                        onChange={(e) => setStepsText(e.target.value)}
                        placeholder={`## Pembongkaran\nPERINGATAN: Lepas kabel negatif aki sebelum mulai.\nLepaskan cover valve (lihat Gambar 1).\n## Pemasangan\nCATATAN: Gunakan gasket baru.`}
                        className="w-full border border-slate-300 rounded-md px-3 py-2 leading-relaxed"
                      />
                      <p className="text-[11px] text-slate-500">
                        Tips: Awali baris dengan <strong>##</strong> untuk sub-judul,{' '}
                        <strong>PERINGATAN:</strong> / <strong>PERHATIAN:</strong> /{' '}
                        <strong>CATATAN:</strong> untuk kotak khusus (tidak memakan nomor langkah).
                        Sebut <strong>Gambar 1</strong> dst. untuk tautan klik cepat.
                      </p>
                    </div>

                    <ManualTableListEditor
                      section="work"
                      title="Tabel Prosedur / Data Kerja (Dukung Gabung Sel)"
                      items={getEditorTablesForSection('work')}
                      stepCount={editorActionStepCount}
                      onChangeItems={(next) => setEditorTablesForSection('work', next)}
                      onOpenPdfCrop={() => openPdfPickerFor('work')}
                    />
                  </div>
                )}

                {/* TAB: FUNCTION DESCRIPTION */}
                {editTab === 'function' && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <label className="block font-semibold text-slate-800">
                        Function Description — Cara Kerja Sistem &amp; Komponen
                      </label>
                      <p className="text-[11px] text-slate-500">
                        Jelaskan prinsip kerja komponen, aliran fluida/udara/sinyal, dan logika sistem.
                      </p>
                      <textarea
                        rows={9}
                        value={functionDescInput}
                        onChange={(e) => setFunctionDescInput(e.target.value)}
                        placeholder="Tuliskan penjelasan cara kerja sistem secara lengkap..."
                        className="w-full border border-slate-300 rounded-md px-3 py-2.5 text-xs leading-relaxed"
                      />
                    </div>

                    <ManualDiagramListEditor
                      title="Gambar & Skema Function Description (Vektor SVG / Foto)"
                      subtitle="Tambahkan diagram aliran sistem, skema kerja, atau ilustrasi vektor dari file PDF Shop Manual."
                      items={functionDiagramsList}
                      uploading={diagramUploading}
                      onChangeItems={setFunctionDiagramsList}
                      onSetUploading={setDiagramUploading}
                      onSetError={setDiagramError}
                      onOpenPdfPicker={() => openPdfPickerFor('function')}
                      captionPlaceholder="Keterangan gambar (mis. Skema aliran fluida atau prinsip kerja katup)"
                    />

                    <ManualTableListEditor
                      section="function"
                      title="Tabel Function Description (Dukung Gabung Sel)"
                      items={getEditorTablesForSection('function')}
                      onChangeItems={(next) => setEditorTablesForSection('function', next)}
                      onOpenPdfCrop={() => openPdfPickerFor('function')}
                    />
                  </div>
                )}

                {/* TAB: SPECIFICATION (Special Tools & Torsi) */}
                {editTab === 'spec' && (
                  <div className="space-y-4">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Special Tools (Pisahkan koma atau baris baru, mis. 99582 Puller)
                      </label>
                      <textarea
                        rows={2}
                        value={specialTools}
                        onChange={(e) => setSpecialTools(e.target.value)}
                        placeholder="99582 Puller, 99309 Flywheel Turning Tool..."
                        className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="font-semibold text-slate-800">
                          Spesifikasi Pengencangan / Torsi
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (!torqueBulkMode) {
                                setTorquesText(
                                  torqueRows
                                    .map((t) => `${t.component} | ${t.spec} | ${t.note}`)
                                    .join('\n')
                                );
                                setTorqueBulkMode(true);
                              } else {
                                setTorqueRows(parseBulkTorqueText(torquesText));
                                setTorqueBulkMode(false);
                              }
                            }}
                            className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
                          >
                            {torqueBulkMode ? 'Mode Tabel Baris' : 'Mode Teks Massal'}
                          </button>
                          {!torqueBulkMode && (
                            <button
                              type="button"
                              onClick={() =>
                                setTorqueRows((prev) => [
                                  ...prev,
                                  { component: '', spec: '', note: '' },
                                ])
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#041E42] text-white text-[11px] font-semibold cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                              <span>Tambah Baris</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {torqueBulkMode ? (
                        <div>
                          <p className="text-[11px] text-slate-500 mb-1">
                            Format 1 baris per item: Komponen | Nilai Torsi | Catatan
                          </p>
                          <textarea
                            rows={8}
                            value={torquesText}
                            onChange={(e) => setTorquesText(e.target.value)}
                            className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                          />
                        </div>
                      ) : torqueRows.length === 0 ? (
                        <p className="p-3 rounded border border-dashed border-slate-300 text-center text-[11px] text-slate-500">
                          Belum ada baris spesifikasi torsi. Klik "Tambah Baris".
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {torqueRows.map((row, idx) => (
                            <div
                              key={idx}
                              className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2 rounded border border-slate-200 bg-slate-50/70 items-center"
                            >
                              <input
                                type="text"
                                value={row.component}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setTorqueRows((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, component: val } : r))
                                  );
                                }}
                                placeholder="Komponen / Baut"
                                className="sm:col-span-5 border border-slate-300 bg-white rounded px-2.5 py-1.5 text-xs"
                              />
                              <input
                                type="text"
                                value={row.spec}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setTorqueRows((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, spec: val } : r))
                                  );
                                }}
                                placeholder="Nilai Torsi (47 Nm)"
                                className="sm:col-span-3 border border-slate-300 bg-white rounded px-2.5 py-1.5 font-mono text-xs"
                              />
                              <input
                                type="text"
                                value={row.note}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setTorqueRows((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, note: val } : r))
                                  );
                                }}
                                placeholder="Catatan"
                                className="sm:col-span-3 border border-slate-300 bg-white rounded px-2.5 py-1.5 text-xs"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setTorqueRows((prev) => prev.filter((_, i) => i !== idx))
                                }
                                title="Hapus baris"
                                className="sm:col-span-1 p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer justify-self-end"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <ManualTableListEditor
                      section="spec"
                      title="Tabel Spesifikasi Custom (Dukung Gabung Sel)"
                      subtitle="Ideal untuk tabel batas keausan, celah katup, dimensi, atau data multi-kolom dengan header bertingkat."
                      items={getEditorTablesForSection('spec')}
                      onChangeItems={(next) => setEditorTablesForSection('spec', next)}
                    />
                  </div>
                )}

                {/* TAB: OVERVIEW */}
                {editTab === 'overview' && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <label className="block font-semibold text-slate-800">
                        Overview — Ringkasan &amp; Ruang Lingkup Dokumen
                      </label>
                      <p className="text-[11px] text-slate-500">
                        Ringkasan isi dokumen, varian yang tercakup, atau catatan umum bengkel.
                      </p>
                      <textarea
                        rows={8}
                        value={overviewInput}
                        onChange={(e) => setOverviewInput(e.target.value)}
                        placeholder="Ringkasan ruang lingkup dokumen manual..."
                        className="w-full border border-slate-300 rounded-md px-3 py-2.5 text-xs leading-relaxed"
                      />
                    </div>

                    <ManualDiagramListEditor
                      title="Gambar & Ilustrasi Overview (Vektor SVG / Foto)"
                      subtitle="Tambahkan gambar ikhtisar komponen, lokasi unit, atau ilustrasi vektor dari file PDF."
                      items={overviewDiagramsList}
                      uploading={diagramUploading}
                      onChangeItems={setOverviewDiagramsList}
                      onSetUploading={setDiagramUploading}
                      onSetError={setDiagramError}
                      onOpenPdfPicker={() => openPdfPickerFor('overview')}
                      captionPlaceholder="Keterangan gambar (mis. Lokasi komponen pada sasis atau ikhtisar unit)"
                    />

                    <ManualTableListEditor
                      section="overview"
                      title="Tabel Ringkasan Overview (Dukung Gabung Sel)"
                      items={getEditorTablesForSection('overview')}
                      onChangeItems={(next) => setEditorTablesForSection('overview', next)}
                      onOpenPdfCrop={() => openPdfPickerFor('overview')}
                    />
                  </div>
                )}
              </div>

              <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <span className="text-[11px] text-slate-500">
                  {title.trim() ? `${docCode} · ${title.trim()}` : 'Isi Judul Prosedur di Info & Kendaraan'}
                </span>
                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="px-4 py-2 border border-slate-300 bg-white rounded-md font-semibold cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={saving || diagramUploading}
                    className="px-4 py-2 bg-[#041E42] text-white rounded-md font-semibold cursor-pointer"
                  >
                    {saving ? 'Menyimpan...' : 'Simpan Manual'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      <ManualPdfDiagramPickerModal
        open={pdfDiagramPickerOpen}
        onClose={() => setPdfDiagramPickerOpen(false)}
        onAddDiagram={({ imageUrl, caption }) => {
          const item: ManualDiagramAttachment = {
            id: `man_img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            imageUrl,
            caption,
          };
          if (pdfDiagramTarget === 'function') {
            setFunctionDiagramsList((prev) => [...prev, item]);
          } else if (pdfDiagramTarget === 'overview') {
            setOverviewDiagramsList((prev) => [...prev, item]);
          } else {
            setDiagramsList((prev) => [...prev, item]);
          }
        }}
      />

      <ManualDiagramZoomLightbox
        target={zoomedDiagram}
        onChangeIndex={(nextIdx) =>
          setZoomedDiagram((prev) => (prev ? { ...prev, index: nextIdx } : null))
        }
        onClose={() => setZoomedDiagram(null)}
      />

      <PrintPreviewModal doc={printPreviewDoc} onClose={() => setPrintPreviewDoc(null)} />
    </>
  );
};

/* 2. MAINTENANCE SCHEDULES */
export const MaintenanceView: React.FC<{
  items: MaintenanceSchedule[];
  vehicles: VehicleModel[];
  selectedVehicleId: string;
  activeVin?: string;
  globalQuery: string;
  canEdit: boolean;
  onSave: (next: MaintenanceSchedule[]) => Promise<void>;
}> = ({ items, vehicles, selectedVehicleId, activeVin = '', globalQuery, canEdit, onSave }) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MaintenanceSchedule | null>(null);
  const [intervalCode, setIntervalCode] = useState('S-Service');
  const [title, setTitle] = useState('');
  const [intervalKm, setIntervalKm] = useState('');
  const [summary, setSummary] = useState('');
  const [tasksText, setTasksText] = useState('');
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [includeVinsText, setIncludeVinsText] = useState('');
  const [excludeVinsText, setExcludeVinsText] = useState('');
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    return items.filter((i) => {
      const matchesVehicle = matchesVehicleAndVin({
        vehicleIds: i.vehicleIds,
        includeVins: i.includeVins,
        excludeVins: i.excludeVins,
        selectedVehicleId,
        activeVin,
      });
      if (!matchesVehicle) return false;
      if (!q) return true;
      return (
        i.title.toLowerCase().includes(q) ||
        i.intervalCode.toLowerCase().includes(q) ||
        i.tasks.some((t) => t.task.toLowerCase().includes(q))
      );
    });
  }, [items, selectedVehicleId, activeVin, globalQuery]);

  const openModal = (entry: MaintenanceSchedule | null) => {
    setEditing(entry);
    setIntervalCode(entry?.intervalCode || 'M-Service');
    setTitle(entry?.title || '');
    setIntervalKm(entry?.intervalKmOrHours || 'Setiap 60.000 km');
    setSummary(entry?.summary || '');
    setVehicleIds(
      entry?.vehicleIds || (selectedVehicleId !== 'all' ? [selectedVehicleId] : [])
    );
    setIncludeVinsText(formatVinListInput(entry?.includeVins));
    setExcludeVinsText(formatVinListInput(entry?.excludeVins));
    setTasksText(
      entry
        ? entry.tasks
            .map((t) => `${t.task} | ${t.fluidOrPart} | ${t.specification} | ${t.capacityOrQty}`)
            .join('\n')
        : 'Ganti Oli Mesin | Filter 2022275 | LDF-3 10W-40 | 40 Liter'
    );
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      const tasks = tasksText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const [task = '', fluidOrPart = '', specification = '', capacityOrQty = ''] = l
            .split('|')
            .map((p) => p.trim());
          return { task, fluidOrPart, specification, capacityOrQty };
        });

      const rec: MaintenanceSchedule = {
        id: editing?.id || `mnt_${Date.now()}`,
        intervalCode: intervalCode.trim(),
        title: title.trim(),
        intervalKmOrHours: intervalKm.trim(),
        vehicleIds,
        includeVins: parseVinListInput(includeVinsText),
        excludeVins: parseVinListInput(excludeVinsText),
        summary: summary.trim(),
        tasks,
        updatedAtIso: new Date().toISOString(),
      };
      await onSave(editing ? items.map((i) => (i.id === editing.id ? rec : i)) : [...items, rec]);
      setModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Jadwal Perawatan &amp; Kapasitas Fluida</h2>
          <p className="text-xs text-slate-500">
            Program perawatan berkala S / M / L / XL, jenis pelumas, dan daftar periksa teknisi
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => openModal(null)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#041E42] text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah Jadwal</span>
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <CalendarClock className="w-10 h-10 text-slate-300 mx-auto" />
          <p className="mt-3 text-sm font-semibold text-slate-700">Belum ada jadwal perawatan.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((sch) => (
            <div key={sch.id} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-mono text-[#D6001C] font-semibold">
                    {sch.intervalCode} · {sch.intervalKmOrHours}
                  </div>
                  <h3 className="text-base font-bold text-slate-900 mt-0.5">{sch.title}</h3>
                  {sch.summary && <p className="text-xs text-slate-600 mt-1">{sch.summary}</p>}
                </div>
                {canEdit && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openModal(sch)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onSave(items.filter((x) => x.id !== sch.id))}
                      className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-4 font-semibold">Item Perawatan</th>
                      <th className="py-2.5 px-4 font-semibold">Part / Fluida</th>
                      <th className="py-2.5 px-4 font-semibold">Spesifikasi</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Kapasitas / Qty</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sch.tasks.map((t, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-medium text-slate-900">{t.task}</td>
                        <td className="py-2.5 px-4 font-mono text-slate-700">{t.fluidOrPart}</td>
                        <td className="py-2.5 px-4 text-slate-600">{t.specification}</td>
                        <td className="py-2.5 px-4 text-right font-mono font-semibold text-[#041E42] tabular-nums">
                          {t.capacityOrQty}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-base font-bold text-slate-900">
              {editing ? 'Edit Jadwal Perawatan' : 'Tambah Jadwal Perawatan'}
            </h3>
            <form onSubmit={handleSave} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Kode Interval</label>
                  <input
                    required
                    value={intervalCode}
                    onChange={(e) => setIntervalCode(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Jarak / Jam Operasi</label>
                  <input
                    required
                    value={intervalKm}
                    onChange={(e) => setIntervalKm(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Judul Paket Servis</label>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Ringkasan</label>
                <input
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Daftar Tugas (Format: Item | Part/Fluida | Spesifikasi | Kapasitas)
                </label>
                <textarea
                  rows={5}
                  value={tasksText}
                  onChange={(e) => setTasksText(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                />
              </div>
              <VehicleTagsPicker
                vehicles={vehicles}
                selectedIds={vehicleIds}
                onChange={setVehicleIds}
              />
              <VinScopeInputs
                vehicles={vehicles}
                selectedVehicleIds={vehicleIds}
                includeVinsText={includeVinsText}
                excludeVinsText={excludeVinsText}
                onChangeIncludeVinsText={setIncludeVinsText}
                onChangeExcludeVinsText={setExcludeVinsText}
              />
              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-[#041E42] text-white rounded-md font-semibold cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Jadwal'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

/* 3. WIRING DIAGRAMS */
export const WiringView: React.FC<{
  items: WiringDiagram[];
  vehicles?: VehicleModel[];
  mainGroups?: MainGroupDef[];
  onSaveMainGroups?: (nextGroups: MainGroupDef[]) => Promise<void>;
  selectedVehicleId?: string;
  activeVin?: string;
  globalQuery: string;
  canEdit: boolean;
  onSave: (next: WiringDiagram[]) => Promise<void>;
  openTreeSignal?: number;
}> = ({ items, vehicles = [], mainGroups, onSaveMainGroups, selectedVehicleId = 'all', activeVin = '', globalQuery, canEdit, onSave, openTreeSignal = 0 }) => {
  const activeMainGroups = useMemo(
    () => (mainGroups && mainGroups.length > 0 ? mainGroups : SCANIA_MAIN_GROUPS),
    [mainGroups]
  );
  const [selectedGroupCode, setSelectedGroupCode] = useState<string>(
    () => activeMainGroups[1]?.code || activeMainGroups[0]?.code || '01'
  );
  const [treeOpen, setTreeOpen] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth >= 1024
  );

  useEffect(() => {
    if (
      activeMainGroups.length > 0 &&
      !activeMainGroups.some((g) => g.code === selectedGroupCode)
    ) {
      setSelectedGroupCode(activeMainGroups[0].code);
    }
  }, [activeMainGroups, selectedGroupCode]);

  useEffect(() => {
    if (openTreeSignal > 0) {
      setTreeOpen(true);
    }
  }, [openTreeSignal]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<WiringDiagram | null>(null);
  const [editingGroupTitle, setEditingGroupTitle] = useState(false);
  const [groupTitleDraft, setGroupTitleDraft] = useState('');
  const [savingGroupTitle, setSavingGroupTitle] = useState(false);
  const [diagramCode, setDiagramCode] = useState('WD-01-001');
  const [groupCode, setGroupCode] = useState('01');
  const [system, setSystem] = useState('');
  const [title, setTitle] = useState('');
  const [schematicUrl, setSchematicUrl] = useState(IMG_WIRING_SCHEMATIC);
  const [notes, setNotes] = useState('');
  const [pinsText, setPinsText] = useState('');
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [includeVinsText, setIncludeVinsText] = useState('');
  const [excludeVinsText, setExcludeVinsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const vehicleFilteredItems = useMemo(() => {
    return items.filter((w) =>
      matchesVehicleAndVin({
        vehicleIds: w.vehicleIds,
        includeVins: w.includeVins,
        excludeVins: w.excludeVins,
        selectedVehicleId,
        activeVin,
      })
    );
  }, [items, selectedVehicleId, activeVin]);

  const countsByGroup = useMemo(() => {
    const map: Record<string, number> = {};
    for (const grp of activeMainGroups) {
      map[grp.code] = 0;
    }
    for (const w of vehicleFilteredItems) {
      const code = w.groupCode || '14';
      map[code] = (map[code] || 0) + 1;
    }
    return map;
  }, [activeMainGroups, vehicleFilteredItems]);

  const filtered = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    return vehicleFilteredItems.filter((w) => {
      if ((w.groupCode || '14') !== selectedGroupCode) return false;
      if (!q) return true;
      return (
        w.title.toLowerCase().includes(q) ||
        w.diagramCode.toLowerCase().includes(q) ||
        w.system.toLowerCase().includes(q) ||
        w.pins.some((p) => p.functionName.toLowerCase().includes(q))
      );
    });
  }, [vehicleFilteredItems, selectedGroupCode, globalQuery]);

  const crossGroupMatches = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    if (!q) return [];
    return vehicleFilteredItems.filter(
      (w) =>
        w.title.toLowerCase().includes(q) ||
        w.diagramCode.toLowerCase().includes(q) ||
        w.system.toLowerCase().includes(q) ||
        w.pins.some((p) => p.functionName.toLowerCase().includes(q))
    );
  }, [vehicleFilteredItems, globalQuery]);

  const currentGroupDef =
    activeMainGroups.find((g) => g.code === selectedGroupCode) ||
    activeMainGroups[0] ||
    SCANIA_MAIN_GROUPS[1];

  const active = filtered.find((w) => w.id === selectedId) || filtered[0] || null;
  const resolvedSchematicUrl = useResolvedMediaUrl(active?.schematicUrl || IMG_WIRING_SCHEMATIC);

  const {
    scrollContainerRef: wiringScrollRef,
    zoom: wiringZoom,
    isPinching: isWiringPinching,
    zoomIn: wiringZoomIn,
    zoomOut: wiringZoomOut,
    resetZoom: resetWiringZoom,
  } = usePinchZoom({
    minZoom: 0.75,
    maxZoom: 10,
    resetKey: active?.id || null,
  });
  const wiringZoomRef = useRef<number>(1);
  wiringZoomRef.current = wiringZoom;
  const wiringImgRef = useRef<HTMLImageElement | null>(null);
  const [wiringBaseSize, setWiringBaseSize] = useState<{ width: number; height: number } | null>(
    null
  );
  const wiringBaseSizeRef = useRef<{ width: number; height: number } | null>(null);
  wiringBaseSizeRef.current = wiringBaseSize;

  useEffect(() => {
    setWiringBaseSize(null);
    wiringBaseSizeRef.current = null;
    const imgEl = wiringImgRef.current;
    if (!imgEl || !active) return;

    const updateSize = () => {
      if (wiringZoomRef.current !== 1 && wiringBaseSizeRef.current !== null) return;
      const w = imgEl.clientWidth;
      const h = imgEl.clientHeight;
      if (w > 0 && h > 0) {
        setWiringBaseSize((prev) =>
          prev && Math.abs(prev.width - w) < 0.5 && Math.abs(prev.height - h) < 0.5
            ? prev
            : { width: w, height: h }
        );
      }
    };

    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateSize());
    ro.observe(imgEl);
    return () => ro.disconnect();
  }, [active?.id, active?.schematicUrl]);

  const openModal = (entry: WiringDiagram | null) => {
    setEditing(entry);
    setSaveError(null);
    const targetGrp = entry?.groupCode || selectedGroupCode;
    const grpInfo = activeMainGroups.find((g) => g.code === targetGrp);
    const nextIdx = (countsByGroup[targetGrp] || 0) + 1;
    setDiagramCode(entry?.diagramCode || `WD-${targetGrp}-${String(nextIdx).padStart(3, '0')}`);
    setGroupCode(targetGrp);
    setSystem(entry?.system || grpInfo?.title || 'EMS / Powertrain');
    setTitle(entry?.title || '');
    setSchematicUrl(entry?.schematicUrl || IMG_WIRING_SCHEMATIC);
    setNotes(entry?.notes || '');
    setPinsText(
      entry
        ? entry.pins.map((p) => `${p.pin} | ${p.wireColor} | ${p.functionName} | ${p.signalSpec}`).join('\n')
        : 'J1-01 | RD/WH | Power Supply +24V | 24V DC'
    );
    setVehicleIds(entry?.vehicleIds || (selectedVehicleId !== 'all' ? [selectedVehicleId] : []));
    setIncludeVinsText(formatVinListInput(entry?.includeVins));
    setExcludeVinsText(formatVinListInput(entry?.excludeVins));
    setModalOpen(true);
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSaveError(null);
    try {
      const url = await compressImageFileToDataUrl(file, {
        maxSvgDataUrlLength: 60_000_000,
        targetWebpChars: 750_000,
      });
      setSchematicUrl(url);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Gagal memproses gambar atau SVG.');
    } finally {
      e.target.value = '';
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      const pins = pinsText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          const [pin = '', wireColor = '', functionName = '', signalSpec = ''] = l
            .split('|')
            .map((p) => p.trim());
          return { pin, wireColor, functionName, signalSpec };
        });

      const rec: WiringDiagram = {
        id: editing?.id || `wir_${Date.now()}`,
        diagramCode: diagramCode.trim() || `WD-${groupCode}-001`,
        groupCode,
        title: title.trim(),
        system: system.trim(),
        vehicleIds,
        includeVins: parseVinListInput(includeVinsText),
        excludeVins: parseVinListInput(excludeVinsText),
        schematicUrl: schematicUrl.trim() || IMG_WIRING_SCHEMATIC,
        notes: notes.trim(),
        pins,
        updatedAtIso: new Date().toISOString(),
      };
      await onSave(editing ? items.map((i) => (i.id === editing.id ? rec : i)) : [rec, ...items]);
      setSelectedGroupCode(groupCode);
      setSelectedId(rec.id);
      setModalOpen(false);
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Gagal menyimpan skema. Periksa ukuran data.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    await onSave(items.filter((x) => x.id !== id));
    setSelectedId(null);
    setConfirmDeleteId(null);
  };

  const handleSaveGroupTitle = async () => {
    const cleanTitle = groupTitleDraft.trim().slice(0, 80);
    if (!cleanTitle || !onSaveMainGroups) return;
    setSavingGroupTitle(true);
    try {
      const nextGroups = activeMainGroups.map((g) =>
        g.code === selectedGroupCode ? { ...g, title: cleanTitle } : g
      );
      await onSaveMainGroups(nextGroups);
      setEditingGroupTitle(false);
    } finally {
      setSavingGroupTitle(false);
    }
  };

  return (
    <>
      <ScaniaMultiShell
        selectedGroupCode={selectedGroupCode}
        onSelectGroupCode={(code) => {
          setSelectedGroupCode(code);
          setSelectedId(null);
          setConfirmDeleteId(null);
          setEditingGroupTitle(false);
        }}
        mainGroups={activeMainGroups}
        onSaveMainGroups={onSaveMainGroups}
        treeOpen={treeOpen}
        onToggleTree={setTreeOpen}
        countsByGroup={countsByGroup}
        subgroups={filtered.map((w) => ({
          id: w.id,
          code: w.diagramCode,
          title: w.title,
        }))}
        activeSubgroupId={active?.id || null}
        onSelectSubgroup={(id) => {
          setSelectedId(id);
          setConfirmDeleteId(null);
        }}
        canEdit={canEdit}
        onAddSubgroup={() => openModal(null)}
        addButtonLabel={`Tambah Diagram Grup ${selectedGroupCode}`}
        breadcrumb={
          <>
            <span className="text-slate-600 font-medium">Wiring</span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            {editingGroupTitle ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={groupTitleDraft}
                  onChange={(e) => setGroupTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveGroupTitle();
                    } else if (e.key === 'Escape') {
                      setEditingGroupTitle(false);
                    }
                  }}
                  className="border border-slate-300 rounded px-2 py-0.5 text-xs font-semibold text-slate-900 focus:outline-none focus:border-[#041E42]"
                />
                <button
                  type="button"
                  disabled={savingGroupTitle}
                  onClick={() => void handleSaveGroupTitle()}
                  className="px-2 py-0.5 bg-[#041E42] text-white text-[11px] font-semibold rounded cursor-pointer disabled:opacity-50"
                >
                  Simpan
                </button>
                <button
                  type="button"
                  onClick={() => setEditingGroupTitle(false)}
                  className="px-2 py-0.5 border border-slate-300 text-[11px] rounded cursor-pointer"
                >
                  Batal
                </button>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setTreeOpen(true)}
                  className="font-semibold text-[#0070D2] hover:underline cursor-pointer"
                >
                  {selectedGroupCode} {currentGroupDef.title}
                </button>
                {canEdit && onSaveMainGroups && (
                  <button
                    type="button"
                    onClick={() => {
                      setGroupTitleDraft(currentGroupDef.title);
                      setEditingGroupTitle(true);
                    }}
                    title="Ubah Nama Grup"
                    aria-label="Ubah Nama Grup"
                    className="p-0.5 text-slate-400 hover:text-[#041E42] rounded cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}

            {active && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <button
                  type="button"
                  onClick={() => setTreeOpen(true)}
                  className="font-mono text-[#0070D2] hover:underline font-medium cursor-pointer"
                >
                  {active.diagramCode}
                </button>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <span className="text-slate-500 truncate max-w-[260px]">{active.title}</span>
              </>
            )}
          </>
        }
        topBanner={
          globalQuery.trim() && crossGroupMatches.length > 0 ? (
            <div>
              <p className="text-xs font-semibold text-slate-700 mb-2">
                Hasil Pencarian Wiring Lintas Grup ({crossGroupMatches.length} diagram ditemukan)
              </p>
              <div className="flex flex-wrap gap-2">
                {crossGroupMatches.slice(0, 8).map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => {
                      setSelectedGroupCode(w.groupCode || '14');
                      setSelectedId(w.id);
                      setTreeOpen(false);
                    }}
                    className="text-left px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-xs transition-colors cursor-pointer"
                  >
                    <span className="font-mono font-semibold text-[#D6001C] mr-1.5">
                      [{w.groupCode || '14'}]
                    </span>
                    <span className="font-medium text-slate-800">{w.title}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : undefined
        }
      >

        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 lg:p-4 bg-white">
        {!active ? (
          <div className="p-10 text-center">
            <Zap className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="mt-3 text-sm font-semibold text-slate-700">
              Belum ada diagram kelistrikan pada Grup {selectedGroupCode} ({currentGroupDef.title}).
            </p>
            {canEdit && (
              <button
                type="button"
                onClick={() => openModal(null)}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 bg-[#041E42] text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Tambah Diagram Pertama untuk Grup {selectedGroupCode}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            <div className="xl:col-span-7 border border-slate-200 rounded-lg overflow-hidden bg-white">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="font-mono text-xs font-semibold text-[#D6001C]">
                    {active.diagramCode}
                  </span>
                  <span className="mx-2 text-slate-300">|</span>
                  <span className="text-xs font-semibold text-slate-800">{active.system}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex items-center gap-0.5 bg-white border border-slate-200 rounded px-1 py-0.5">
                    <button
                      type="button"
                      onClick={wiringZoomIn}
                      title="Perbesar (+)"
                      className="p-1 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={wiringZoomOut}
                      title="Perkecil (-)"
                      className="p-1 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={resetWiringZoom}
                      title="Reset Zoom"
                      className="p-1 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                    >
                      <Maximize2 className="w-3 h-3" />
                    </button>
                    <span className="font-mono text-[11px] text-slate-500 px-1 tabular-nums">
                      {Math.round(wiringZoom * 100)}%
                    </span>
                  </div>
                  {canEdit && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openModal(active)}
                        className="px-2.5 py-1 border border-slate-300 bg-white rounded text-xs font-semibold cursor-pointer"
                      >
                        Edit
                      </button>
                      {confirmDeleteId === active.id ? (
                        <div className="flex items-center gap-1 text-xs">
                          <button
                            type="button"
                            onClick={() => handleDelete(active.id)}
                            className="px-2 py-1 bg-red-600 text-white rounded font-semibold cursor-pointer"
                          >
                            Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 border border-slate-300 bg-white rounded font-semibold cursor-pointer"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(active.id)}
                          title="Hapus Diagram"
                          className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="bg-white">
                <h3 className="text-sm font-bold text-slate-900 px-3 pt-3 pb-2">{active.title}</h3>
                <div
                  ref={wiringScrollRef}
                  style={{ touchAction: 'pan-x pan-y' }}
                  className="max-h-[65vh] overflow-auto px-3 pb-3 bg-white select-none"
                >
                  <div
                    style={
                      wiringZoom !== 1 && wiringBaseSize
                        ? {
                            width: `${wiringBaseSize.width * wiringZoom}px`,
                            height: `${wiringBaseSize.height * wiringZoom}px`,
                          }
                        : undefined
                    }
                    className={`relative mx-auto ${
                      wiringZoom !== 1 && wiringBaseSize ? '' : 'w-full'
                    }`}
                  >
                    <div
                      style={
                        wiringZoom !== 1 && wiringBaseSize
                          ? isWiringPinching
                            ? {
                                width: `${wiringBaseSize.width}px`,
                                height: `${wiringBaseSize.height}px`,
                                transform: `scale(${wiringZoom})`,
                                transformOrigin: '0 0',
                              }
                            : {
                                width: `${wiringBaseSize.width * wiringZoom}px`,
                                height: `${wiringBaseSize.height * wiringZoom}px`,
                              }
                          : undefined
                      }
                    >
                      <img
                        ref={wiringImgRef}
                        src={resolvedSchematicUrl || IMG_WIRING_SCHEMATIC}
                        alt={active.title}
                        referrerPolicy="no-referrer"
                        draggable={false}
                        onLoad={(e) => {
                          if (wiringZoomRef.current !== 1 && wiringBaseSizeRef.current !== null) {
                            return;
                          }
                          const w = e.currentTarget.clientWidth;
                          const h = e.currentTarget.clientHeight;
                          if (w > 0 && h > 0) {
                            setWiringBaseSize({ width: w, height: h });
                          }
                        }}
                        className={
                          wiringZoom !== 1 && wiringBaseSize
                            ? 'w-full h-full block rounded border border-slate-100 select-none'
                            : 'w-full h-auto block rounded border border-slate-100 select-none'
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>
              {active.notes && (
                <div className="px-4 py-3 bg-slate-50 border-t border-slate-100 text-xs text-slate-600">
                  {active.notes}
                </div>
              )}
            </div>

            <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                <h3 className="text-xs font-display font-bold uppercase tracking-wide text-slate-800">
                  Tabel Pinout Konektor ECU
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2.5 px-3">Pin</th>
                      <th className="py-2.5 px-3">Warna</th>
                      <th className="py-2.5 px-3">Fungsi Sirkuit</th>
                      <th className="py-2.5 px-3">Sinyal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {active.pins.map((p, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-mono font-semibold text-[#041E42]">{p.pin}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-700">{p.wireColor}</td>
                        <td className="py-2.5 px-3 font-medium text-slate-900">{p.functionName}</td>
                        <td className="py-2.5 px-3 font-mono text-slate-600">{p.signalSpec}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
        </div>
      </ScaniaMultiShell>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-xl w-full p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-base font-bold text-slate-900">
              {editing ? 'Edit Diagram Kelistrikan' : 'Tambah Diagram Kelistrikan'}
            </h3>
            <form onSubmit={handleSave} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Kode Diagram</label>
                  <input
                    required
                    value={diagramCode}
                    onChange={(e) => setDiagramCode(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Sub-Menu / Main Group</label>
                  <select
                    value={groupCode}
                    onChange={(e) => setGroupCode(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2 bg-white"
                  >
                    {activeMainGroups.map((g) => (
                      <option key={g.code} value={g.code}>
                        {g.code} - {g.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Sistem</label>
                  <input
                    required
                    value={system}
                    onChange={(e) => setSystem(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Judul Diagram</label>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Gambar Skema</label>
                <div className="flex items-center gap-2 mb-1.5">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 rounded cursor-pointer font-semibold">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Unggah Gambar / SVG</span>
                    <input type="file" accept="image/*,.svg" onChange={handleUpload} className="hidden" />
                  </label>
                </div>
                <input
                  value={schematicUrl}
                  onChange={(e) => setSchematicUrl(e.target.value)}
                  placeholder="URL gambar eksternal (disarankan) atau hasil unggahan"
                  className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono text-[11px]"
                />
                {(() => {
                  const usedBytes = estimateSectionPayloadBytes(items);
                  const usedKb = Math.round(usedBytes / 1024);
                  const limitMb = Math.round(LOCAL_SECTION_SAFE_BYTE_LIMIT / (1024 * 1024));
                  const pct = Math.min(100, Math.round((usedBytes / LOCAL_SECTION_SAFE_BYTE_LIMIT) * 100));
                  return (
                    <div className="mt-2 p-2 rounded bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                      <div className="flex items-center justify-between font-medium">
                        <span>Penyimpanan Lokal Wiring iPad (Maks {limitMb} MB):</span>
                        <span className={`font-mono font-semibold tabular-nums ${pct >= 80 ? 'text-red-600' : 'text-slate-800'}`}>
                          {usedKb >= 1024 ? `${(usedKb / 1024).toFixed(2)} MB` : `${usedKb} KB`} / {limitMb} MB ({pct}%)
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all ${pct >= 80 ? 'bg-red-600' : 'bg-[#041E42]'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>
              {saveError && (
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {saveError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Catatan Teknis</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Pinout (Format: Pin | Warna | Fungsi | Sinyal)
                </label>
                <textarea
                  rows={4}
                  value={pinsText}
                  onChange={(e) => setPinsText(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                />
              </div>
              <VehicleTagsPicker
                vehicles={vehicles}
                selectedIds={vehicleIds}
                onChange={setVehicleIds}
              />
              <VinScopeInputs
                vehicles={vehicles}
                selectedVehicleIds={vehicleIds}
                includeVinsText={includeVinsText}
                excludeVinsText={excludeVinsText}
                onChangeIncludeVinsText={setIncludeVinsText}
                onChangeExcludeVinsText={setExcludeVinsText}
              />
              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-[#041E42] text-white rounded-md font-semibold cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Diagram'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};

/* 4. FAULT CODES (DTC) */
export const FaultCodesView: React.FC<{
  items: FaultCodeEntry[];
  vehicles: VehicleModel[];
  selectedVehicleId: string;
  activeVin?: string;
  globalQuery: string;
  canEdit: boolean;
  onSave: (next: FaultCodeEntry[]) => Promise<void>;
  partCatalogIndex?: Map<string, PartCatalogMatch>;
  availableParts?: PartCatalogMatch[];
  onNavigateToPart?: (partNumber: string, match?: PartCatalogMatch) => void;
}> = ({
  items,
  vehicles,
  selectedVehicleId,
  activeVin = '',
  globalQuery,
  canEdit,
  onSave,
  partCatalogIndex,
  availableParts = [],
  onNavigateToPart,
}) => {
  const [ecuFilter, setEcuFilter] = useState<string>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<FaultCodeEntry | null>(null);
  const [ecu, setEcu] = useState('EMS');
  const [code, setCode] = useState('');
  const [fmi, setFmi] = useState('');
  const [severity, setSeverity] = useState<'Critical' | 'Warning' | 'Advisory'>('Warning');
  const [title, setTitle] = useState('');
  const [symptoms, setSymptoms] = useState('');
  const [causesText, setCausesText] = useState('');
  const [stepsText, setStepsText] = useState('');
  const [relatedPartsText, setRelatedPartsText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageCaption, setImageCaption] = useState('');
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [includeVinsText, setIncludeVinsText] = useState('');
  const [excludeVinsText, setExcludeVinsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const ecus = ['ALL', 'EMS', 'COO', 'OPC', 'BMS', 'APS', 'ICL', 'LAS'];

  const filtered = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    return items.filter((f) => {
      const matchesVehicle = matchesVehicleAndVin({
        vehicleIds: f.vehicleIds,
        includeVins: f.includeVins,
        excludeVins: f.excludeVins,
        selectedVehicleId,
        activeVin,
      });
      if (!matchesVehicle) return false;
      if (ecuFilter !== 'ALL' && f.ecu !== ecuFilter) return false;
      if (!q) return true;
      return (
        f.code.toLowerCase().includes(q) ||
        f.title.toLowerCase().includes(q) ||
        f.ecu.toLowerCase().includes(q) ||
        f.symptoms.toLowerCase().includes(q) ||
        (f.relatedPartNumbers || []).some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [items, selectedVehicleId, activeVin, ecuFilter, globalQuery]);

  const openModal = (entry: FaultCodeEntry | null) => {
    setEditing(entry);
    setSaveError(null);
    setEcu(entry?.ecu || 'EMS');
    setCode(entry?.code || '');
    setFmi(entry?.fmi || 'FMI 03');
    setSeverity(entry?.severity || 'Warning');
    setTitle(entry?.title || '');
    setSymptoms(entry?.symptoms || '');
    setRelatedPartsText(formatPartNumberListInput(entry?.relatedPartNumbers));
    setImageUrl(entry?.imageUrl || '');
    setImageCaption(entry?.imageCaption || '');
    setVehicleIds(
      entry?.vehicleIds || (selectedVehicleId !== 'all' ? [selectedVehicleId] : [])
    );
    setIncludeVinsText(formatVinListInput(entry?.includeVins));
    setExcludeVinsText(formatVinListInput(entry?.excludeVins));
    setCausesText(entry ? entry.possibleCauses.join('\n') : '');
    setStepsText(entry ? entry.diagnosticSteps.join('\n') : '');
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || !title.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const rec: FaultCodeEntry = {
        id: editing?.id || `dtc_${Date.now()}`,
        ecu,
        code: code.trim(),
        fmi: fmi.trim(),
        severity,
        title: title.trim(),
        vehicleIds,
        includeVins: parseVinListInput(includeVinsText),
        excludeVins: parseVinListInput(excludeVinsText),
        symptoms: symptoms.trim(),
        possibleCauses: causesText.split('\n').map((s) => s.trim()).filter(Boolean),
        diagnosticSteps: stepsText.split('\n').map((s) => s.trim()).filter(Boolean),
        relatedPartNumbers: parsePartNumberListInput(relatedPartsText),
        imageUrl: imageUrl.trim(),
        imageCaption: imageCaption.trim(),
        updatedAtIso: new Date().toISOString(),
      };
      await onSave(editing ? items.map((i) => (i.id === editing.id ? rec : i)) : [rec, ...items]);
      setModalOpen(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Gagal menyimpan kode DTC.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {ecus.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setEcuFilter(item)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                ecuFilter === item
                  ? 'bg-white text-[#041E42] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item}
            </button>
          ))}
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Impor CSV</span>
            </button>
            <button
              type="button"
              onClick={() => openModal(null)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#041E42] text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Tambah Kode DTC</span>
            </button>
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <Cpu className="w-10 h-10 text-slate-300 mx-auto" />
          <p className="mt-3 text-sm font-semibold text-slate-700">
            Tidak ada kode kesalahan DTC yang cocok.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((dtc) => (
            <div key={dtc.id} className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono font-bold text-[#041E42]">{dtc.ecu}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono font-bold text-[#D6001C]">{dtc.code}</span>
                    {dtc.fmi && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-slate-500">{dtc.fmi}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        dtc.severity === 'Critical'
                          ? 'text-red-700'
                          : dtc.severity === 'Warning'
                          ? 'text-amber-700'
                          : 'text-slate-600'
                      }`}
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {dtc.severity}
                    </span>
                  </div>
                  <h3 className="mt-1 text-base font-bold text-slate-900">{dtc.title}</h3>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openModal(dtc)}
                      className="px-2.5 py-1 border border-slate-300 rounded text-xs font-semibold cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => onSave(items.filter((x) => x.id !== dtc.id))}
                      className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="mt-3 flex flex-col md:flex-row gap-4 items-start">
                <div className="flex-1 min-w-0 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs leading-relaxed">
                  <div>
                    <p className="font-semibold text-slate-900 mb-1">Gejala</p>
                    <p className="text-slate-600">
                      <PartLinkedText
                        text={dtc.symptoms || '-'}
                        partIndex={partCatalogIndex}
                        onNavigateToPart={onNavigateToPart}
                      />
                    </p>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-900 mb-1">Kemungkinan Penyebab</p>
                    <ul className="list-disc pl-4 space-y-1 text-slate-600">
                      {dtc.possibleCauses.map((c, i) => (
                        <li key={i}>
                          <PartLinkedText
                            text={c}
                            partIndex={partCatalogIndex}
                            onNavigateToPart={onNavigateToPart}
                          />
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-900 mb-1">Tindakan Pemeriksaan</p>
                    <ol className="list-decimal pl-4 space-y-1 text-slate-600">
                      {dtc.diagnosticSteps.map((s, i) => (
                        <li key={i}>
                          <PartLinkedText
                            text={s}
                            partIndex={partCatalogIndex}
                            onNavigateToPart={onNavigateToPart}
                          />
                        </li>
                      ))}
                    </ol>
                  </div>
                </div>

                {dtc.imageUrl && (
                  <TechnicalImageAttachment
                    imageUrl={dtc.imageUrl}
                    imageCaption={dtc.imageCaption}
                    title={`${dtc.ecu} ${dtc.code} — ${dtc.title}`}
                  />
                )}
              </div>

              <RelatedPartNumbersBar
                partNumbers={dtc.relatedPartNumbers}
                partIndex={partCatalogIndex}
                onNavigateToPart={onNavigateToPart}
              />
            </div>
          ))}
        </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-xl w-full p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-base font-bold text-slate-900">
              {editing ? 'Edit Kode DTC' : 'Tambah Kode DTC'}
            </h3>
            <form onSubmit={handleSave} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">ECU</label>
                  <select
                    value={ecu}
                    onChange={(e) => setEcu(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 bg-white font-mono"
                  >
                    {ecus.filter((x) => x !== 'ALL').map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Kode DTC</label>
                  <input
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="1284"
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">FMI</label>
                  <input
                    value={fmi}
                    onChange={(e) => setFmi(e.target.value)}
                    placeholder="FMI 18"
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Severity</label>
                  <select
                    value={severity}
                    onChange={(e) =>
                      setSeverity(e.target.value as 'Critical' | 'Warning' | 'Advisory')
                    }
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    <option value="Critical">Critical</option>
                    <option value="Warning">Warning</option>
                    <option value="Advisory">Advisory</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Deskripsi Fault Code</label>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Gejala di Kendaraan</label>
                <input
                  value={symptoms}
                  onChange={(e) => setSymptoms(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Kemungkinan Penyebab (1 per baris)
                </label>
                <textarea
                  rows={3}
                  value={causesText}
                  onChange={(e) => setCausesText(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Langkah Diagnostik (1 per baris)
                </label>
                <textarea
                  rows={3}
                  value={stepsText}
                  onChange={(e) => setStepsText(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>

              <RelatedPartNumbersInput
                valueText={relatedPartsText}
                onChangeText={setRelatedPartsText}
                availableParts={availableParts}
              />

              <TechnicalImagePickerInput
                imageUrl={imageUrl}
                imageCaption={imageCaption}
                onChangeImageUrl={setImageUrl}
                onChangeImageCaption={setImageCaption}
                label="Gambar Lokasi Sensor / Part Terkait (Opsional)"
              />

              {saveError && (
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {saveError}
                </div>
              )}

              <VehicleTagsPicker
                vehicles={vehicles}
                selectedIds={vehicleIds}
                onChange={setVehicleIds}
              />
              <VinScopeInputs
                vehicles={vehicles}
                selectedVehicleIds={vehicleIds}
                includeVinsText={includeVinsText}
                excludeVinsText={excludeVinsText}
                onChangeIncludeVinsText={setIncludeVinsText}
                onChangeExcludeVinsText={setExcludeVinsText}
              />
              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-[#041E42] text-white rounded-md font-semibold cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan DTC'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <CsvImportModal
        open={importOpen}
        title="Impor CSV Kode Kesalahan (DTC)"
        description="Impor massal kode DTC beserta gejala, langkah diagnostik, dan part number terkait dari file CSV atau Excel."
        columnsHint="ECU, Code, FMI, Severity, Deskripsi, Gejala, Penyebab (pisah ;), Langkah (pisah ;), Part Terkait (pisah ;)"
        headerTokens={['ecu', 'code', 'fmi', 'severity']}
        sampleFilename="template-dtc-portal-ss9.csv"
        sampleCsv={
          'ECU,Code,FMI,Severity,Deskripsi,Gejala,Penyebab,Langkah,Part Terkait\n' +
          'EMS,1284,FMI 18,Warning,Fuel Rail Pressure Low,Tenaga mesin berkurang,Filter solar kotor; Kebocoran saluran bahan bakar,Periksa tekanan pompa; Ganti filter bahan bakar,2731875; 2418932'
        }
        existingCount={items.length}
        onClose={() => setImportOpen(false)}
        onImport={async (rows, mode) => {
          const imported: FaultCodeEntry[] = rows
            .map((cols, idx): FaultCodeEntry | null => {
              const codeVal = (cols[1] || '').trim();
              const titleVal = (cols[4] || '').trim();
              if (!codeVal || !titleVal) return null;
              const rawSev = (cols[3] || '').trim().toLowerCase();
              const sev: 'Critical' | 'Warning' | 'Advisory' =
                rawSev === 'critical'
                  ? 'Critical'
                  : rawSev === 'advisory'
                  ? 'Advisory'
                  : 'Warning';
              return {
                id: `dtc_${Date.now()}_${idx}`,
                ecu: (cols[0] || 'EMS').trim().toUpperCase(),
                code: codeVal,
                fmi: (cols[2] || '').trim(),
                severity: sev,
                title: titleVal,
                vehicleIds: selectedVehicleId !== 'all' ? [selectedVehicleId] : [],
                symptoms: (cols[5] || '').trim(),
                possibleCauses: (cols[6] || '')
                  .split(';')
                  .map((s) => s.trim())
                  .filter(Boolean),
                diagnosticSteps: (cols[7] || '')
                  .split(';')
                  .map((s) => s.trim())
                  .filter(Boolean),
                relatedPartNumbers: parsePartNumberListInput(cols[8] || ''),
                updatedAtIso: new Date().toISOString(),
              };
            })
            .filter((x): x is FaultCodeEntry => x !== null);

          if (imported.length === 0) {
            throw new Error('Pastikan kolom Code dan Deskripsi DTC terisi pada setiap baris.');
          }
          await onSave(mode === 'append' ? [...imported, ...items] : imported);
        }}
      />
    </div>
  );
};

/* 5. SERVICE BULLETINS */
export const BulletinsView: React.FC<{
  items: ServiceBulletin[];
  vehicles: VehicleModel[];
  selectedVehicleId: string;
  activeVin?: string;
  globalQuery: string;
  canEdit: boolean;
  onSave: (next: ServiceBulletin[]) => Promise<void>;
  partCatalogIndex?: Map<string, PartCatalogMatch>;
  availableParts?: PartCatalogMatch[];
  onNavigateToPart?: (partNumber: string, match?: PartCatalogMatch) => void;
}> = ({
  items,
  vehicles,
  selectedVehicleId,
  activeVin = '',
  globalQuery,
  canEdit,
  onSave,
  partCatalogIndex,
  availableParts = [],
  onNavigateToPart,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ServiceBulletin | null>(null);
  const [bulletinNo, setBulletinNo] = useState('');
  const [category, setCategory] = useState<'Technical Info' | 'Campaign' | 'Retrofit'>('Technical Info');
  const [title, setTitle] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().slice(0, 10));
  const [affectedChassis, setAffectedChassis] = useState('');
  const [summary, setSummary] = useState('');
  const [actionRequired, setActionRequired] = useState('');
  const [relatedPartsText, setRelatedPartsText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageCaption, setImageCaption] = useState('');
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [includeVinsText, setIncludeVinsText] = useState('');
  const [excludeVinsText, setExcludeVinsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    return items.filter((b) => {
      const matchesVehicle = matchesVehicleAndVin({
        vehicleIds: b.vehicleIds,
        includeVins: b.includeVins,
        excludeVins: b.excludeVins,
        selectedVehicleId,
        activeVin,
      });
      if (!matchesVehicle) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.bulletinNo.toLowerCase().includes(q) ||
        b.summary.toLowerCase().includes(q) ||
        (b.relatedPartNumbers || []).some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [items, selectedVehicleId, activeVin, globalQuery]);

  const openModal = (entry: ServiceBulletin | null) => {
    setEditing(entry);
    setSaveError(null);
    setBulletinNo(entry?.bulletinNo || 'TSI-26-001');
    setCategory(entry?.category || 'Technical Info');
    setTitle(entry?.title || '');
    setEffectiveDate(entry?.effectiveDate || new Date().toISOString().slice(0, 10));
    setAffectedChassis(entry?.affectedChassis || '');
    setSummary(entry?.summary || '');
    setActionRequired(entry?.actionRequired || '');
    setRelatedPartsText(formatPartNumberListInput(entry?.relatedPartNumbers));
    setImageUrl(entry?.imageUrl || '');
    setImageCaption(entry?.imageCaption || '');
    setVehicleIds(
      entry?.vehicleIds || (selectedVehicleId !== 'all' ? [selectedVehicleId] : [])
    );
    setIncludeVinsText(formatVinListInput(entry?.includeVins));
    setExcludeVinsText(formatVinListInput(entry?.excludeVins));
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const rec: ServiceBulletin = {
        id: editing?.id || `bul_${Date.now()}`,
        bulletinNo: bulletinNo.trim(),
        category,
        title: title.trim(),
        effectiveDate,
        affectedChassis: affectedChassis.trim(),
        vehicleIds,
        includeVins: parseVinListInput(includeVinsText),
        excludeVins: parseVinListInput(excludeVinsText),
        summary: summary.trim(),
        actionRequired: actionRequired.trim(),
        relatedPartNumbers: parsePartNumberListInput(relatedPartsText),
        imageUrl: imageUrl.trim(),
        imageCaption: imageCaption.trim(),
        updatedAtIso: new Date().toISOString(),
      };
      await onSave(editing ? items.map((i) => (i.id === editing.id ? rec : i)) : [rec, ...items]);
      setModalOpen(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Gagal menyimpan buletin.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Service Bulletins &amp; Kampanye Teknis</h2>
          <p className="text-xs text-slate-500">Pembaruan teknis pabrik, kampanye keselamatan, dan instruksi retrofit</p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => openModal(null)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#041E42] text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah Buletin</span>
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <FileText className="w-10 h-10 text-slate-300 mx-auto" />
          <p className="mt-3 text-sm font-semibold text-slate-700">Belum ada buletin teknis.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((b) => (
            <div key={b.id} className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono font-bold text-[#D6001C]">{b.bulletinNo}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-slate-700">{b.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{b.effectiveDate}</span>
                  </div>
                  <h3 className="mt-1 text-base font-bold text-slate-900">{b.title}</h3>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openModal(b)}
                      className="px-2.5 py-1 border border-slate-300 rounded text-xs font-semibold cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => onSave(items.filter((x) => x.id !== b.id))}
                      className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="mt-2.5 flex flex-col md:flex-row gap-4 items-start">
                <div className="flex-1 min-w-0">
                  <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                    <PartLinkedText
                      text={b.summary}
                      partIndex={partCatalogIndex}
                      onNavigateToPart={onNavigateToPart}
                    />
                  </p>
                  <div className="mt-3 pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="font-semibold text-slate-900">Sasis Terdampak: </span>
                      <span className="text-slate-600">{b.affectedChassis || '-'}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-slate-900">Tindakan Bengkel: </span>
                      <span className="text-slate-700">
                        <PartLinkedText
                          text={b.actionRequired || '-'}
                          partIndex={partCatalogIndex}
                          onNavigateToPart={onNavigateToPart}
                        />
                      </span>
                    </div>
                  </div>
                </div>

                {b.imageUrl && (
                  <TechnicalImageAttachment
                    imageUrl={b.imageUrl}
                    imageCaption={b.imageCaption}
                    title={`${b.bulletinNo} — ${b.title}`}
                  />
                )}
              </div>

              <RelatedPartNumbersBar
                partNumbers={b.relatedPartNumbers}
                partIndex={partCatalogIndex}
                onNavigateToPart={onNavigateToPart}
              />
            </div>
          ))}
        </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-xl w-full p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-base font-bold text-slate-900">
              {editing ? 'Edit Buletin Teknis' : 'Tambah Buletin Teknis'}
            </h3>
            <form onSubmit={handleSave} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">No. Buletin</label>
                  <input
                    required
                    value={bulletinNo}
                    onChange={(e) => setBulletinNo(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Kategori</label>
                  <select
                    value={category}
                    onChange={(e) =>
                      setCategory(e.target.value as 'Technical Info' | 'Campaign' | 'Retrofit')
                    }
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    <option value="Technical Info">Technical Info</option>
                    <option value="Campaign">Campaign</option>
                    <option value="Retrofit">Retrofit</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Tanggal Berlaku</label>
                  <input
                    type="date"
                    value={effectiveDate}
                    onChange={(e) => setEffectiveDate(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Judul</label>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Sasis Terdampak</label>
                <input
                  value={affectedChassis}
                  onChange={(e) => setAffectedChassis(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Ringkasan</label>
                <textarea
                  rows={2}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Tindakan Wajib</label>
                <input
                  value={actionRequired}
                  onChange={(e) => setActionRequired(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>

              <RelatedPartNumbersInput
                valueText={relatedPartsText}
                onChangeText={setRelatedPartsText}
                availableParts={availableParts}
              />

              <TechnicalImagePickerInput
                imageUrl={imageUrl}
                imageCaption={imageCaption}
                onChangeImageUrl={setImageUrl}
                onChangeImageCaption={setImageCaption}
                label="Gambar Lokasi / Foto Kampanye Teknis (Opsional)"
              />

              {saveError && (
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {saveError}
                </div>
              )}

              <VehicleTagsPicker
                vehicles={vehicles}
                selectedIds={vehicleIds}
                onChange={setVehicleIds}
              />
              <VinScopeInputs
                vehicles={vehicles}
                selectedVehicleIds={vehicleIds}
                includeVinsText={includeVinsText}
                excludeVinsText={excludeVinsText}
                onChangeIncludeVinsText={setIncludeVinsText}
                onChangeExcludeVinsText={setExcludeVinsText}
              />
              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-[#041E42] text-white rounded-md font-semibold cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Buletin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

/* 6. FLAT RATE TIMES */
export const FlatRatesView: React.FC<{
  items: FlatRateEntry[];
  vehicles: VehicleModel[];
  mainGroups?: MainGroupDef[];
  selectedVehicleId: string;
  activeVin?: string;
  globalQuery: string;
  canEdit: boolean;
  onSave: (next: FlatRateEntry[]) => Promise<void>;
}> = ({ items, vehicles, mainGroups, selectedVehicleId, activeVin = '', globalQuery, canEdit, onSave }) => {
  const activeMainGroups = useMemo(
    () => (mainGroups && mainGroups.length > 0 ? mainGroups : SCANIA_MAIN_GROUPS),
    [mainGroups]
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<FlatRateEntry | null>(null);
  const [opCode, setOpCode] = useState('');
  const [groupCode, setGroupCode] = useState(activeMainGroups[1]?.code || activeMainGroups[0]?.code || '01');
  const [description, setDescription] = useState('');
  const [standardHours, setStandardHours] = useState('1.0');
  const [notes, setNotes] = useState('');
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [includeVinsText, setIncludeVinsText] = useState('');
  const [excludeVinsText, setExcludeVinsText] = useState('');
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    return items.filter((f) => {
      const matchesVehicle = matchesVehicleAndVin({
        vehicleIds: f.vehicleIds,
        includeVins: f.includeVins,
        excludeVins: f.excludeVins,
        selectedVehicleId,
        activeVin,
      });
      if (!matchesVehicle) return false;
      if (!q) return true;
      return (
        f.opCode.toLowerCase().includes(q) ||
        f.description.toLowerCase().includes(q) ||
        f.groupCode.toLowerCase().includes(q)
      );
    });
  }, [items, selectedVehicleId, activeVin, globalQuery]);

  const openModal = (entry: FlatRateEntry | null) => {
    setEditing(entry);
    setOpCode(entry?.opCode || '01-01-10');
    setGroupCode(entry?.groupCode || '01');
    setDescription(entry?.description || '');
    setStandardHours(String(entry?.standardHours ?? 1.0));
    setNotes(entry?.notes || '');
    setVehicleIds(
      entry?.vehicleIds || (selectedVehicleId !== 'all' ? [selectedVehicleId] : [])
    );
    setIncludeVinsText(formatVinListInput(entry?.includeVins));
    setExcludeVinsText(formatVinListInput(entry?.excludeVins));
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!opCode.trim() || !description.trim()) return;
    setSaving(true);
    try {
      const rec: FlatRateEntry = {
        id: editing?.id || `fr_${Date.now()}`,
        opCode: opCode.trim(),
        groupCode,
        description: description.trim(),
        standardHours: Math.max(0.1, Number(standardHours) || 1.0),
        vehicleIds,
        includeVins: parseVinListInput(includeVinsText),
        excludeVins: parseVinListInput(excludeVinsText),
        notes: notes.trim(),
        updatedAtIso: new Date().toISOString(),
      };
      await onSave(editing ? items.map((i) => (i.id === editing.id ? rec : i)) : [...items, rec]);
      setModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden print-expand">
      <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900">
            Flat Rate Times / Waktu Kerja Standar
          </h2>
          <p className="text-xs text-slate-500">
            Referensi jam kerja standar bengkel per kode operasi
          </p>
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-semibold rounded-lg cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>Impor CSV</span>
            </button>
            <button
              type="button"
              onClick={() => openModal(null)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#041E42] text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Tambah Operasi</span>
            </button>
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-500">
            <tr>
              <th className="py-2.5 px-4 font-semibold">Op Code</th>
              <th className="py-2.5 px-4 font-semibold">Grup</th>
              <th className="py-2.5 px-4 font-semibold">Deskripsi Pekerjaan</th>
              <th className="py-2.5 px-4 font-semibold text-right">Std Jam</th>
              <th className="py-2.5 px-4 font-semibold">Catatan</th>
              {canEdit && <th className="py-2.5 px-4 font-semibold text-right">Aksi</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={canEdit ? 6 : 5} className="py-10 text-center text-slate-500">
                  Belum ada data waktu kerja standar.
                </td>
              </tr>
            ) : (
              filtered.map((fr) => (
                <tr key={fr.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono font-semibold text-[#041E42] whitespace-nowrap">
                    {fr.opCode}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-600">{fr.groupCode}</td>
                  <td className="py-2.5 px-4 font-medium text-slate-900">{fr.description}</td>
                  <td className="py-2.5 px-4 text-right font-mono font-bold text-[#D6001C] tabular-nums">
                    {fr.standardHours.toFixed(1)} h
                  </td>
                  <td className="py-2.5 px-4 text-slate-600">{fr.notes || '-'}</td>
                  {canEdit && (
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openModal(fr)}
                        className="p-1 text-slate-500 hover:text-[#041E42] cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onSave(items.filter((x) => x.id !== fr.id))}
                        className="p-1 text-red-600 hover:bg-red-50 rounded ml-1 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <h3 className="text-base font-bold text-slate-900">
              {editing ? 'Edit Operasi Flat Rate' : 'Tambah Operasi Flat Rate'}
            </h3>
            <form onSubmit={handleSave} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Op Code</label>
                  <input
                    required
                    value={opCode}
                    onChange={(e) => setOpCode(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Grup</label>
                  <select
                    value={groupCode}
                    onChange={(e) => setGroupCode(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    {activeMainGroups.map((g) => (
                      <option key={g.code} value={g.code}>
                        {g.code}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Std Jam</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    required
                    value={standardHours}
                    onChange={(e) => setStandardHours(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Deskripsi Pekerjaan</label>
                <input
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Catatan</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              <VehicleTagsPicker
                vehicles={vehicles}
                selectedIds={vehicleIds}
                onChange={setVehicleIds}
              />
              <VinScopeInputs
                vehicles={vehicles}
                selectedVehicleIds={vehicleIds}
                includeVinsText={includeVinsText}
                excludeVinsText={excludeVinsText}
                onChangeIncludeVinsText={setIncludeVinsText}
                onChangeExcludeVinsText={setExcludeVinsText}
              />
              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-[#041E42] text-white rounded-md font-semibold cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <CsvImportModal
        open={importOpen}
        title="Impor CSV Flat Rate Times"
        description="Impor daftar kode operasi dan jam kerja standar secara massal dari CSV atau Excel."
        columnsHint="Op Code, Grup (00-20), Deskripsi Pekerjaan, Std Jam, Catatan"
        headerTokens={['op', 'code', 'grup', 'deskripsi', 'jam']}
        sampleFilename="template-flat-rate-portal-ss9.csv"
        sampleCsv={
          'Op Code,Grup,Deskripsi Pekerjaan,Std Jam,Catatan\n' +
          '01-10-15,01,Penggantian Gasket Cylinder Head,6.5,Termasuk penyetelan katup\n' +
          '10-02-08,10,Ganti Brake Pad Poros Depan (Kiri/Kanan),1.4,Termasuk inspeksi kaliper'
        }
        existingCount={items.length}
        onClose={() => setImportOpen(false)}
        onImport={async (rows, mode) => {
          const imported: FlatRateEntry[] = rows
            .map((cols, idx) => {
              const opVal = (cols[0] || '').trim();
              const descVal = (cols[2] || '').trim();
              if (!opVal || !descVal) return null;
              const hours = Number((cols[3] || '1.0').replace(',', '.'));
              return {
                id: `fr_${Date.now()}_${idx}`,
                opCode: opVal,
                groupCode: (cols[1] || '01').trim().padStart(2, '0').slice(0, 2),
                description: descVal,
                standardHours: Math.max(0.1, Number.isFinite(hours) ? hours : 1.0),
                vehicleIds: selectedVehicleId !== 'all' ? [selectedVehicleId] : [],
                notes: (cols[4] || '').trim(),
                updatedAtIso: new Date().toISOString(),
              };
            })
            .filter((x): x is FlatRateEntry => x !== null);

          if (imported.length === 0) {
            throw new Error('Pastikan kolom Op Code dan Deskripsi Pekerjaan terisi.');
          }
          await onSave(mode === 'append' ? [...items, ...imported] : imported);
        }}
      />
    </div>
  );
};

/* 7. PICK LIST (PARTS REQUISITION) */
async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for restricted iframe contexts
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export const PickListView: React.FC<{
  items: PickListItem[];
  canPrintExport: boolean;
  onUpdateItems: (next: PickListItem[]) => Promise<void>;
}> = ({ items, canPrintExport, onUpdateItems }) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [editingQtyId, setEditingQtyId] = useState<string | null>(null);
  const [qtyDraft, setQtyDraft] = useState<string>('1');
  const [confirmClear, setConfirmClear] = useState(false);
  const [printPreviewDoc, setPrintPreviewDoc] = useState<PrintableDocumentSpec | null>(null);

  const triggerCopy = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    }
  };

  const copyAllForSpreadsheet = () => {
    const header = 'Part Number\tNama Part\tQuantity';
    const rows = items.map(
      (i) => `${i.partNumber.trim()}\t${i.description.replace(/[\r\n\t]+/g, ' ').trim()}\t${i.quantity}`
    );
    void triggerCopy('tsv', [header, ...rows].join('\n'));
  };

  const copyAllAsReadableText = () => {
    const lines = items.map(
      (i, idx) =>
        `${idx + 1}. ${i.partNumber.trim()} | ${i.description.replace(/[\r\n]+/g, ' ').trim()} | Qty: ${i.quantity}`
    );
    void triggerCopy('text', lines.join('\n'));
  };

  const commitQtyEdit = (itemId: string) => {
    const parsed = Math.min(999, Math.max(1, Number(qtyDraft) || 1));
    setEditingQtyId(null);
    void onUpdateItems(items.map((x) => (x.id === itemId ? { ...x, quantity: parsed } : x)));
  };

  const exportCsv = () => {
    const header = 'Part Number,Nama Part,Quantity,Group,Assembly,Note\n';
    const rows = items
      .map(
        (i) =>
          `"${i.partNumber}","${i.description.replace(/"/g, '""')}",${i.quantity},"${i.groupCode}","${i.assemblyTitle.replace(/"/g, '""')}","${(i.note || '').replace(/"/g, '""')}"`
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `portal-ss9-picklist-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden print-expand">
      <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900">
            Workshop Pick List (Daftar Permintaan Suku Cadang)
          </h2>
          <p className="text-xs text-slate-500">
            Blok langsung kolom Part Number, Nama Part &amp; Qty untuk copas, atau gunakan tombol Salin otomatis ke Excel/WhatsApp
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <button
            type="button"
            disabled={items.length === 0}
            onClick={copyAllForSpreadsheet}
            title="Salin Part Number, Nama Part, dan Quantity dalam format kolom (siap tempel ke Excel / Google Sheets)"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 border rounded-md text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
              copiedKey === 'tsv'
                ? 'bg-emerald-600 border-emerald-600 text-white'
                : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-800'
            }`}
          >
            {copiedKey === 'tsv' ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedKey === 'tsv' ? 'Tersalin (Excel)' : 'Salin Tabel (Excel)'}</span>
          </button>

          <button
            type="button"
            disabled={items.length === 0}
            onClick={copyAllAsReadableText}
            title="Salin daftar rapi untuk chat / WhatsApp"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 border rounded-md text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer ${
              copiedKey === 'text'
                ? 'bg-emerald-600 border-emerald-600 text-white'
                : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-800'
            }`}
          >
            {copiedKey === 'text' ? (
              <Check className="w-3.5 h-3.5" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copiedKey === 'text' ? 'Tersalin (Teks)' : 'Salin Teks (WA)'}</span>
          </button>

          {canPrintExport && (
            <>
              <button
                type="button"
                disabled={items.length === 0}
                onClick={exportCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 rounded-md text-xs font-semibold text-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Ekspor CSV</span>
              </button>
              <button
                type="button"
                disabled={items.length === 0}
                onClick={() => {
                  const doc: PrintableDocumentSpec = {
                    kind: 'picklist',
                    title: 'Workshop Pick List (Daftar Permintaan Suku Cadang)',
                    subtitle: `${items.length} jenis suku cadang`,
                    rows: items.map((i) => ({
                      partNumber: i.partNumber,
                      description: i.description,
                      groupCode: i.groupCode,
                      assemblyTitle: i.assemblyTitle,
                      quantity: i.quantity,
                      note: i.note,
                    })),
                  };
                  triggerPortalPrint(doc, () => setPrintPreviewDoc(doc));
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-50 text-white rounded-md text-xs font-semibold cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Cetak Daftar</span>
              </button>
            </>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="p-12 text-center">
          <Wrench className="w-10 h-10 text-slate-300 mx-auto" />
          <p className="mt-3 text-sm font-semibold text-slate-700">Pick List Masih Kosong</p>
          <p className="mt-1 text-xs text-slate-500">
            Klik tombol &ldquo;Pick&rdquo; pada tabel Spare Parts untuk menambahkan suku cadang ke daftar ini.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto print-expand">
          <table className="w-full text-left text-xs select-text">
            <thead className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 font-semibold">Part Number</th>
                <th className="py-2.5 px-4 font-semibold">Nama Part</th>
                <th className="py-2.5 px-4 font-semibold w-32">Quantity</th>
                <th className="py-2.5 px-4 font-semibold">Grup / Rakitan</th>
                <th className="py-2.5 px-4 font-semibold text-right no-print select-none">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => {
                const rowCopyKey = `row_${item.id}`;
                const partCopyKey = `part_${item.id}`;
                const isRowCopied = copiedKey === rowCopyKey;
                const isPartCopied = copiedKey === partCopyKey;
                return (
                  <tr key={item.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono font-semibold text-[#041E42] whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span className="select-text">{item.partNumber}</span>
                        <button
                          type="button"
                          onClick={() => void triggerCopy(partCopyKey, item.partNumber.trim())}
                          title="Salin Part Number"
                          className={`p-0.5 rounded transition-colors select-none no-print cursor-pointer ${
                            isPartCopied
                              ? 'text-emerald-600 bg-emerald-50'
                              : 'text-slate-400 hover:text-[#041E42] hover:bg-slate-100'
                          }`}
                        >
                          {isPartCopied ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-medium text-slate-900 select-text">
                      {item.description}
                    </td>
                    <td className="py-2.5 px-4">
                      {editingQtyId === item.id ? (
                        <input
                          type="number"
                          min={1}
                          max={999}
                          autoFocus
                          value={qtyDraft}
                          onChange={(e) => setQtyDraft(e.target.value)}
                          onBlur={() => commitQtyEdit(item.id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitQtyEdit(item.id);
                            } else if (e.key === 'Escape') {
                              setEditingQtyId(null);
                            }
                          }}
                          className="w-20 border border-[#041E42] rounded px-2 py-0.5 font-mono tabular-nums focus:outline-none"
                        />
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              const nextQty = Math.max(1, item.quantity - 1);
                              void onUpdateItems(
                                items.map((x) =>
                                  x.id === item.id ? { ...x, quantity: nextQty } : x
                                )
                              );
                            }}
                            title="Kurangi Qty"
                            className="w-5 h-5 inline-flex items-center justify-center rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold select-none no-print cursor-pointer"
                          >
                            -
                          </button>
                          <span
                            onClick={() => {
                              setEditingQtyId(item.id);
                              setQtyDraft(String(item.quantity));
                            }}
                            title="Klik untuk ubah angka Qty, atau blok untuk copas"
                            className="min-w-[2.25rem] text-center font-mono font-semibold text-slate-900 tabular-nums select-text cursor-text px-1 py-0.5 rounded hover:bg-slate-100"
                          >
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextQty = Math.min(999, item.quantity + 1);
                              void onUpdateItems(
                                items.map((x) =>
                                  x.id === item.id ? { ...x, quantity: nextQty } : x
                                )
                              );
                            }}
                            title="Tambah Qty"
                            className="w-5 h-5 inline-flex items-center justify-center rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold select-none no-print cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-500">
                      <span className="font-mono text-[#D6001C] mr-1">[{item.groupCode}]</span>
                      {item.assemblyTitle}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap no-print select-none">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            void triggerCopy(
                              rowCopyKey,
                              `${item.partNumber.trim()}\t${item.description.replace(/[\r\n\t]+/g, ' ').trim()}\t${item.quantity}`
                            )
                          }
                          title="Salin Part No, Nama Part & Qty baris ini"
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                            isRowCopied
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-100 hover:bg-[#041E42] hover:text-white text-slate-700'
                          }`}
                        >
                          {isRowCopied ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{isRowCopied ? 'Tersalin' : 'Salin'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateItems(items.filter((x) => x.id !== item.id))}
                          title="Hapus baris"
                          className="p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              Total {items.length} jenis suku cadang (
              <span className="font-mono font-semibold tabular-nums">
                {items.reduce((acc, i) => acc + i.quantity, 0)}
              </span>{' '}
              unit)
            </span>
            {confirmClear ? (
              <div className="inline-flex items-center gap-2 no-print">
                <span className="text-slate-700 font-medium">Kosongkan seluruh Pick List?</span>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClear(false);
                    void onUpdateItems([]);
                  }}
                  className="px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white rounded font-semibold cursor-pointer"
                >
                  Ya, Kosongkan
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="px-2.5 py-1 border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 rounded font-semibold cursor-pointer"
                >
                  Batal
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="text-red-600 hover:underline font-semibold cursor-pointer no-print"
              >
                Kosongkan Daftar
              </button>
            )}
          </div>
        </div>
      )}

      <PrintPreviewModal doc={printPreviewDoc} onClose={() => setPrintPreviewDoc(null)} />
    </div>
  );
};

/* 8. FIELD CONTRIBUTIONS (VIEWER CONTRIBUTOR NOTES) */
const CONTRIBUTION_MODULE_LABELS: Record<ContentModuleKey, string> = {
  parts: 'Spare Parts (00–20)',
  manuals: 'Workshop Manuals',
  maintenance: 'Maintenance Schedules',
  wiring: 'Wiring Diagrams',
  fault_codes: 'Fault Codes (DTC)',
  bulletins: 'Service Bulletins',
  flat_rates: 'Flat Rate Times',
};

export const FieldContributionsView: React.FC<{
  items: ViewerContribution[];
  vehicles: VehicleModel[];
  selectedVehicleId: string;
  activeVin?: string;
  globalQuery: string;
  currentUid: string;
  isEditor: boolean;
  canContribute: boolean;
  partCatalogIndex?: Map<string, PartCatalogMatch>;
  availableParts?: PartCatalogMatch[];
  onNavigateToPart?: (partNumber: string, match?: PartCatalogMatch) => void;
  onCreate: (params: {
    vehicleId: string;
    vin: string;
    targetModule: ContentModuleKey;
    targetCode: string;
    targetTitle: string;
    note: string;
    relatedPartNumbers?: string[];
    imageUrl?: string;
    imageCaption?: string;
  }) => Promise<void>;
  onUpdate: (params: {
    id: string;
    vehicleId: string;
    vin: string;
    targetModule: ContentModuleKey;
    targetCode: string;
    targetTitle: string;
    note: string;
    relatedPartNumbers?: string[];
    imageUrl?: string;
    imageCaption?: string;
    status: 'open' | 'reviewed' | 'resolved';
  }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}> = ({
  items,
  vehicles,
  selectedVehicleId,
  activeVin = '',
  globalQuery,
  currentUid,
  isEditor,
  canContribute,
  partCatalogIndex,
  availableParts = [],
  onNavigateToPart,
  onCreate,
  onUpdate,
  onDelete,
}) => {
  const [selectedVin, setSelectedVin] = useState<string>(activeVin);
  const [vinSearch, setVinSearch] = useState<string>('');
  const [customVinInput, setCustomVinInput] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'open' | 'reviewed' | 'resolved'>('ALL');
  const [targetModule, setTargetModule] = useState<ContentModuleKey>('parts');
  const [targetCode, setTargetCode] = useState('');
  const [targetTitle, setTargetTitle] = useState('');
  const [note, setNote] = useState('');
  const [relatedPartsText, setRelatedPartsText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageCaption, setImageCaption] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [editingItem, setEditingItem] = useState<ViewerContribution | null>(null);
  const [editModule, setEditModule] = useState<ContentModuleKey>('parts');
  const [editCode, setEditCode] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editRelatedPartsText, setEditRelatedPartsText] = useState('');
  const [editImageUrl, setEditImageUrl] = useState('');
  const [editImageCaption, setEditImageCaption] = useState('');
  const [editStatus, setEditStatus] = useState<'open' | 'reviewed' | 'resolved'>('open');
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Sync automatically if user picks a specific vehicle or enters via Gate 2 VIN
  useEffect(() => {
    if (activeVin) {
      setSelectedVin(activeVin.toUpperCase());
      return;
    }
    if (selectedVehicleId !== 'all') {
      const matched = vehicles.find((v) => v.id === selectedVehicleId);
      if (matched?.chassisCode) {
        const vins = extractVehicleVins(matched.chassisCode);
        setSelectedVin(vins[0] || matched.chassisCode.toUpperCase());
      }
    }
  }, [activeVin, selectedVehicleId, vehicles]);

  const vinDirectory = useMemo(() => {
    const map = new Map<
      string,
      { vin: string; vehicleId: string; modelSeries: string; engineType: string; count: number }
    >();

    for (const v of vehicles) {
      const vins = extractVehicleVins(v.chassisCode);
      for (const code of vins) {
        map.set(code, {
          vin: code,
          vehicleId: v.id,
          modelSeries: v.modelSeries,
          engineType: v.engineType || '-',
          count: 0,
        });
      }
    }

    for (const item of items) {
      const code = (item.vin || '').trim().toUpperCase();
      if (!code) continue;
      const existing = map.get(code);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(code, {
          vin: code,
          vehicleId: item.vehicleId || '',
          modelSeries: 'VIN Kustom / Tambahan',
          engineType: '-',
          count: 1,
        });
      }
    }

    const q = vinSearch.trim().toLowerCase();
    return Array.from(map.values()).filter((entry) => {
      if (!q) return true;
      return (
        entry.vin.toLowerCase().includes(q) ||
        entry.modelSeries.toLowerCase().includes(q) ||
        entry.engineType.toLowerCase().includes(q)
      );
    });
  }, [vehicles, items, vinSearch]);

  const activeVehicleInfo = useMemo(() => {
    if (!selectedVin) return null;
    const upper = selectedVin.trim().toUpperCase();
    return (
      vehicles.find((v) => extractVehicleVins(v.chassisCode).includes(upper)) || null
    );
  }, [vehicles, selectedVin]);

  const filtered = useMemo(() => {
    if (!selectedVin) return [];
    const q = globalQuery.trim().toLowerCase();
    const targetVinUpper = selectedVin.trim().toUpperCase();
    return items.filter((c) => {
      const itemVin = (c.vin || '').trim().toUpperCase();
      if (itemVin !== targetVinUpper) return false;
      if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.targetTitle.toLowerCase().includes(q) ||
        (c.targetCode || '').toLowerCase().includes(q) ||
        c.note.toLowerCase().includes(q) ||
        c.authorName.toLowerCase().includes(q) ||
        (c.relatedPartNumbers || []).some((p) => p.toLowerCase().includes(q))
      );
    });
  }, [items, selectedVin, statusFilter, globalQuery]);

  const handleOpenCustomVin = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = customVinInput.trim().toUpperCase();
    if (!clean) return;
    setSelectedVin(clean);
    setCustomVinInput('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVin || !targetTitle.trim() || !note.trim()) return;
    setSubmitting(true);
    try {
      await onCreate({
        vehicleId: activeVehicleInfo?.id || '',
        vin: selectedVin,
        targetModule,
        targetCode: targetCode.trim(),
        targetTitle: targetTitle.trim(),
        note: note.trim(),
        relatedPartNumbers: parsePartNumberListInput(relatedPartsText),
        imageUrl: imageUrl.trim(),
        imageCaption: imageCaption.trim(),
      });
      setTargetCode('');
      setTargetTitle('');
      setNote('');
      setRelatedPartsText('');
      setImageUrl('');
      setImageCaption('');
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (item: ViewerContribution) => {
    setEditingItem(item);
    setEditModule(item.targetModule);
    setEditCode(item.targetCode || '');
    setEditTitle(item.targetTitle);
    setEditNote(item.note);
    setEditRelatedPartsText(formatPartNumberListInput(item.relatedPartNumbers));
    setEditImageUrl(item.imageUrl || '');
    setEditImageCaption(item.imageCaption || '');
    setEditStatus(item.status);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem || !editTitle.trim() || !editNote.trim()) return;
    setSavingEdit(true);
    try {
      await onUpdate({
        id: editingItem.id,
        vehicleId: editingItem.vehicleId || activeVehicleInfo?.id || '',
        vin: editingItem.vin || selectedVin,
        targetModule: editModule,
        targetCode: editCode.trim(),
        targetTitle: editTitle.trim(),
        note: editNote.trim(),
        relatedPartNumbers: parsePartNumberListInput(editRelatedPartsText),
        imageUrl: editImageUrl.trim(),
        imageCaption: editImageCaption.trim(),
        status: isEditor ? editStatus : editingItem.status,
      });
      setEditingItem(null);
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* VIN Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              Catatan Lapangan Berdasarkan VIN Kendaraan
            </h2>
            <p className="text-xs text-slate-500">
              Filter atau pilih Nomor VIN / Sasis kendaraan terlebih dahulu untuk membuka menu tambah, edit, dan hapus informasi lapangan
            </p>
          </div>
          {selectedVin && (
            <button
              type="button"
              onClick={() => {
                setSelectedVin('');
                setConfirmDeleteId(null);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 rounded-md text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Tutup / Ganti Filter VIN</span>
            </button>
          )}
        </div>

        <div className="mt-3 grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
          <div className="md:col-span-4 relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={vinSearch}
              onChange={(e) => setVinSearch(e.target.value)}
              placeholder="Filter daftar VIN atau model (mis. YS2R6X4...)"
              className="w-full border border-slate-300 rounded-md pl-8 pr-3 py-2 font-mono text-xs focus:outline-none focus:border-[#041E42]"
            />
          </div>

          <div className="md:col-span-4 flex items-center gap-2 border border-slate-300 rounded-md px-3 py-2 bg-white">
            <Car className="w-3.5 h-3.5 text-[#041E42] shrink-0" />
            <select
              aria-label="Filter VIN untuk membuka catatan lapangan"
              value={selectedVin}
              onChange={(e) => setSelectedVin(e.target.value)}
              className="w-full bg-transparent font-mono font-semibold text-slate-800 focus:outline-none cursor-pointer"
            >
              <option value="">-- Pilih VIN untuk membuka menu --</option>
              {vinDirectory.map((entry) => (
                <option key={entry.vin} value={entry.vin}>
                  {entry.vin} ({entry.modelSeries}) [{entry.count}]
                </option>
              ))}
            </select>
          </div>

          <form onSubmit={handleOpenCustomVin} className="md:col-span-4 flex items-center gap-2">
            <input
              type="text"
              value={customVinInput}
              onChange={(e) => setCustomVinInput(e.target.value)}
              placeholder="Atau ketik VIN baru..."
              className="flex-1 border border-slate-300 rounded-md px-3 py-2 font-mono uppercase text-xs"
            />
            <button
              type="submit"
              className="px-3 py-2 bg-[#041E42] hover:bg-[#0A2D5E] text-white font-semibold rounded-md whitespace-nowrap cursor-pointer"
            >
              Buka VIN
            </button>
          </form>
        </div>
      </div>

      {/* Step 1: VIN Directory Selector when no VIN is opened yet */}
      {!selectedVin ? (
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3 mb-4">
            <h3 className="text-sm font-bold text-slate-900">
              Pilih Unit / Nomor VIN ({vinDirectory.length})
            </h3>
            <span className="text-xs text-slate-500">
              Klik salah satu kartu VIN untuk membuka menunya
            </span>
          </div>

          {vinDirectory.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              Tidak ada VIN yang cocok dengan filter pencarian. Anda dapat mengetikkan nomor VIN baru pada kolom &ldquo;Atau ketik VIN baru...&rdquo; di atas.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {vinDirectory.map((entry) => (
                <button
                  key={entry.vin}
                  type="button"
                  onClick={() => setSelectedVin(entry.vin)}
                  className="text-left p-4 rounded-xl border border-slate-200 hover:border-[#041E42] hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-[#D6001C]">
                      {entry.vin}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-[#041E42] tabular-nums">
                      {entry.count} catatan
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-bold text-slate-900">{entry.modelSeries}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{entry.engineType}</p>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* Step 2: Opened Menu for the Selected VIN */
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {canContribute && (
            <form
              onSubmit={handleSubmit}
              className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3.5 text-xs"
            >
              <div className="pb-2.5 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <MessageSquarePlus className="w-4 h-4 text-[#041E42]" />
                  <h3 className="text-sm font-bold text-slate-900">Tambah Informasi Catatan VIN</h3>
                </div>
                <div className="mt-1.5 font-mono text-xs font-bold text-[#D6001C]">
                  VIN: {selectedVin}
                </div>
                {activeVehicleInfo && (
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {activeVehicleInfo.modelSeries} · {activeVehicleInfo.engineType}
                  </p>
                )}
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Modul Terkait</label>
                <select
                  value={targetModule}
                  onChange={(e) => setTargetModule(e.target.value as ContentModuleKey)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2 bg-white"
                >
                  {(Object.keys(CONTRIBUTION_MODULE_LABELS) as ContentModuleKey[]).map((key) => (
                    <option key={key} value={key}>
                      {CONTRIBUTION_MODULE_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Kode / Part No.</label>
                  <input
                    type="text"
                    value={targetCode}
                    onChange={(e) => setTargetCode(e.target.value)}
                    placeholder="2418932"
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Judul / Subjek</label>
                  <input
                    type="text"
                    required
                    value={targetTitle}
                    onChange={(e) => setTargetTitle(e.target.value)}
                    placeholder="Contoh: Penggantian Gasket Exhaust"
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Informasi / Catatan Teknis Lapangan
                </label>
                <textarea
                  required
                  rows={4}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Tambahkan temuan perbaikan, part number yang diganti, atau riwayat pengerjaan unit..."
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>

              <RelatedPartNumbersInput
                valueText={relatedPartsText}
                onChangeText={setRelatedPartsText}
                availableParts={availableParts}
                label="Hyperlink Part Number ke Partbook"
              />

              <TechnicalImagePickerInput
                imageUrl={imageUrl}
                imageCaption={imageCaption}
                onChangeImageUrl={setImageUrl}
                onChangeImageCaption={setImageCaption}
                label="Foto Part / Lokasi di Lapangan (Opsional)"
                allowPresets={false}
              />

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold rounded-lg transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{submitting ? 'Menyimpan...' : 'Tambahkan ke Catatan VIN Ini'}</span>
              </button>
            </form>
          )}

          <div
            className={`${
              canContribute ? 'xl:col-span-8' : 'xl:col-span-12'
            } bg-white border border-slate-200 rounded-xl overflow-hidden`}
          >
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-mono font-bold text-[#D6001C]">
                  VIN: {selectedVin}
                  {activeVehicleInfo ? ` · ${activeVehicleInfo.modelSeries}` : ''}
                </div>
                <h3 className="text-base font-bold text-slate-900 mt-0.5">
                  Informasi &amp; Catatan Lapangan ({filtered.length})
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg text-xs">
                {(['ALL', 'open', 'reviewed', 'resolved'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                      statusFilter === st ? 'bg-white text-[#041E42] shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    {st === 'ALL'
                      ? 'Semua'
                      : st === 'open'
                      ? 'Open'
                      : st === 'reviewed'
                      ? 'Ditinjau'
                      : 'Selesai'}
                  </button>
                ))}
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="p-10 text-center">
                <MessageSquarePlus className="w-10 h-10 text-slate-300 mx-auto" />
                <p className="mt-3 text-sm font-semibold text-slate-700">
                  Belum ada catatan informasi pada VIN {selectedVin}.
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {canContribute
                    ? 'Gunakan formulir di sebelah kiri untuk menambahkan informasi atau catatan lapangan untuk VIN ini.'
                    : 'Belum ada informasi tercatat untuk VIN ini.'}
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filtered.map((item) => {
                  const isOwner = item.authorUid === currentUid;
                  const canModify = isEditor || (isOwner && item.status === 'open');
                  const canRemove = isEditor || isOwner;

                  return (
                    <div key={item.id} className="p-5 hover:bg-slate-50/60 transition-colors">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="font-semibold text-[#041E42]">
                              {CONTRIBUTION_MODULE_LABELS[item.targetModule]}
                            </span>
                            {item.targetCode && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono font-semibold text-[#D6001C]">
                                  <PartLinkedText
                                    text={item.targetCode}
                                    partIndex={partCatalogIndex}
                                    onNavigateToPart={onNavigateToPart}
                                  />
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span
                              className={`font-semibold ${
                                item.status === 'resolved'
                                  ? 'text-emerald-700'
                                  : item.status === 'reviewed'
                                  ? 'text-amber-700'
                                  : 'text-slate-700'
                              }`}
                            >
                              {item.status === 'resolved'
                                ? 'Selesai'
                                : item.status === 'reviewed'
                                ? 'Sedang Ditinjau'
                                : 'Open'}
                            </span>
                          </div>
                          <h4 className="mt-1 text-sm font-bold text-slate-900">
                            {item.targetTitle}
                          </h4>
                        </div>

                        <div className="flex items-center gap-1.5">
                          {canModify && (
                            <button
                              type="button"
                              onClick={() => openEditModal(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 bg-white rounded text-xs font-semibold hover:bg-slate-100 cursor-pointer"
                            >
                              <Edit3 className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                          )}
                          {canRemove &&
                            (confirmDeleteId === item.id ? (
                              <div className="flex items-center gap-1 text-xs">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await onDelete(item.id);
                                    setConfirmDeleteId(null);
                                  }}
                                  className="px-2 py-1 bg-red-600 text-white rounded font-semibold cursor-pointer"
                                >
                                  Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-2 py-1 border border-slate-300 rounded font-semibold cursor-pointer"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(item.id)}
                                title="Hapus Catatan"
                                className="p-1.5 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ))}
                        </div>
                      </div>

                      <div className="mt-2 flex flex-col md:flex-row gap-4 items-start">
                        <div className="flex-1 min-w-0">
                          <p className="text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                            <PartLinkedText
                              text={item.note}
                              partIndex={partCatalogIndex}
                              onNavigateToPart={onNavigateToPart}
                            />
                          </p>
                          <p className="mt-2 text-[11px] text-slate-500">
                            Oleh <span className="font-semibold text-slate-700">{item.authorName}</span> (
                            <span className="font-mono">{item.authorEmail}</span>)
                          </p>
                        </div>

                        {item.imageUrl && (
                          <TechnicalImageAttachment
                            imageUrl={item.imageUrl}
                            imageCaption={item.imageCaption}
                            title={item.targetTitle}
                          />
                        )}
                      </div>

                      <RelatedPartNumbersBar
                        partNumbers={item.relatedPartNumbers}
                        extraTextToScan={item.targetCode}
                        partIndex={partCatalogIndex}
                        onNavigateToPart={onNavigateToPart}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
            <h3 className="text-base font-bold text-slate-900">Edit Informasi Catatan VIN</h3>
            <p className="text-xs font-mono text-[#D6001C] mt-0.5">
              VIN: {editingItem.vin || selectedVin}
            </p>
            <form onSubmit={handleSaveEdit} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Modul Terkait</label>
                  <select
                    value={editModule}
                    onChange={(e) => setEditModule(e.target.value as ContentModuleKey)}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 bg-white"
                  >
                    {(Object.keys(CONTRIBUTION_MODULE_LABELS) as ContentModuleKey[]).map((key) => (
                      <option key={key} value={key}>
                        {CONTRIBUTION_MODULE_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Kode / Part No.</label>
                  <input
                    value={editCode}
                    onChange={(e) => setEditCode(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-2.5 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Judul / Subjek</label>
                <input
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>
              {isEditor && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status Peninjauan</label>
                  <select
                    value={editStatus}
                    onChange={(e) =>
                      setEditStatus(e.target.value as 'open' | 'reviewed' | 'resolved')
                    }
                    className="w-full border border-slate-300 rounded-md px-3 py-2 bg-white font-semibold"
                  >
                    <option value="open">Open</option>
                    <option value="reviewed">Ditinjau</option>
                    <option value="resolved">Selesai / Diterapkan</option>
                  </select>
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Isi Catatan</label>
                <textarea
                  required
                  rows={4}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>

              <RelatedPartNumbersInput
                valueText={editRelatedPartsText}
                onChangeText={setEditRelatedPartsText}
                availableParts={availableParts}
                label="Hyperlink Part Number ke Partbook"
              />

              <TechnicalImagePickerInput
                imageUrl={editImageUrl}
                imageCaption={editImageCaption}
                onChangeImageUrl={setEditImageUrl}
                onChangeImageCaption={setEditImageCaption}
                label="Foto Part / Lokasi di Lapangan (Opsional)"
                allowPresets={false}
              />

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-4 py-2 bg-[#041E42] text-white rounded-md font-semibold cursor-pointer"
                >
                  {savingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};


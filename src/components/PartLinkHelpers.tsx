import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Image as ImageIcon,
  Layers,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import { BUILTIN_DIAGRAM_PRESETS } from '../data/scaniaStructure';
import { compressImageFileToDataUrl } from '../services/portalService';
import { useResolvedMediaUrl } from '../hooks/useResolvedMediaUrl';
import {
  PartCatalogMatch,
  findPartMatch,
  formatPartNumberListInput,
  parsePartNumberListInput,
  tokenizeTextWithPartNumbers,
} from '../utils/partCatalogLookup';

export const PartLinkedText: React.FC<{
  text: string;
  partIndex?: Map<string, PartCatalogMatch>;
  onNavigateToPart?: (partNumber: string, match?: PartCatalogMatch) => void;
}> = ({ text, partIndex, onNavigateToPart }) => {
  const segments = useMemo(() => {
    if (!partIndex || !onNavigateToPart || !text) {
      return [{ type: 'text' as const, value: text }];
    }
    return tokenizeTextWithPartNumbers(text, partIndex);
  }, [text, partIndex, onNavigateToPart]);

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'text' || !onNavigateToPart) {
          return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
        }
        return (
          <button
            key={idx}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onNavigateToPart(seg.match.partNumber, seg.match);
            }}
            title={`Buka di Partbook: ${seg.match.partNumber} — ${seg.match.description} (Grup ${seg.match.groupCode} / ${seg.match.subgroupCode})`}
            className="inline-flex items-center gap-0.5 font-mono font-semibold text-[#0070D2] hover:text-[#041E42] underline decoration-[#0070D2]/50 hover:decoration-[#041E42] underline-offset-2 cursor-pointer"
          >
            <span>{seg.value}</span>
            <ArrowUpRight className="w-3 h-3 inline shrink-0" />
          </button>
        );
      })}
    </>
  );
};

export const RelatedPartNumbersBar: React.FC<{
  partNumbers?: string[];
  extraTextToScan?: string;
  partIndex?: Map<string, PartCatalogMatch>;
  onNavigateToPart?: (partNumber: string, match?: PartCatalogMatch) => void;
}> = ({ partNumbers = [], extraTextToScan = '', partIndex, onNavigateToPart }) => {
  const resolvedList = useMemo(() => {
    const merged = [...partNumbers.map((p) => p.trim().toUpperCase()).filter(Boolean)];
    if (extraTextToScan && partIndex) {
      const tokens = extraTextToScan.match(/\b([A-Za-z0-9][A-Za-z0-9-]{2,20}[A-Za-z0-9])\b/g) || [];
      for (const t of tokens) {
        const up = t.toUpperCase();
        if (/\d/.test(up) && partIndex.has(up) && !merged.includes(up)) {
          merged.push(up);
        }
      }
    }
    return merged;
  }, [partNumbers, extraTextToScan, partIndex]);

  if (resolvedList.length === 0 || !onNavigateToPart) return null;

  return (
    <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
      <span className="inline-flex items-center gap-1 font-semibold text-slate-700 shrink-0">
        <Layers className="w-3.5 h-3.5 text-[#041E42]" />
        <span>Partbook Terkait:</span>
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {resolvedList.map((partNo) => {
          const match = partIndex ? findPartMatch(partIndex, partNo) : undefined;
          return (
            <button
              key={partNo}
              type="button"
              onClick={() => onNavigateToPart(match?.partNumber || partNo, match)}
              title={
                match
                  ? `Buka ${match.partNumber} (${match.description}) di Grup ${match.groupCode} · ${match.subgroupCode} Pos ${match.pos}`
                  : `Cari part number ${partNo} di Partbook`
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-[#EEF2F6] hover:border-[#0070D2] text-left transition-colors cursor-pointer"
            >
              <span className="font-mono font-bold text-[#0070D2] tabular-nums">{partNo}</span>
              {match ? (
                <span className="text-[11px] text-slate-600 truncate max-w-[200px]">
                  · {match.description} ({match.groupCode}/{match.subgroupCode})
                </span>
              ) : (
                <span className="text-[11px] text-slate-400">· Cari di Partbook</span>
              )}
              <ArrowUpRight className="w-3 h-3 text-[#0070D2] shrink-0" />
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const TechnicalImageAttachment: React.FC<{
  imageUrl?: string;
  imageCaption?: string;
  title: string;
}> = ({ imageUrl, imageCaption, title }) => {
  const [failed, setFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const cleanUrl = useResolvedMediaUrl(imageUrl);

  useEffect(() => {
    setFailed(false);
  }, [cleanUrl]);

  if (!(imageUrl || '').trim()) return null;

  return (
    <>
      <div className="shrink-0">
        {failed ? (
          <div className="w-full md:w-56 h-36 rounded-lg border border-slate-200 bg-slate-50 flex flex-col items-center justify-center p-3 text-center">
            <ImageIcon className="w-6 h-6 text-slate-400" />
            <span className="mt-1.5 text-[11px] font-medium text-slate-600 line-clamp-2">
              {imageCaption || title}
            </span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            title="Klik untuk memperbesar gambar lokasi / part"
            className="group relative w-full md:w-56 rounded-lg border border-slate-200 bg-white overflow-hidden text-left hover:border-[#0070D2] transition-colors cursor-pointer"
          >
            <img
              src={cleanUrl}
              alt={imageCaption || title}
              referrerPolicy="no-referrer"
              onError={() => setFailed(true)}
              className="w-full h-36 object-contain bg-slate-50"
            />
            <span className="absolute top-2 right-2 p-1.5 rounded-md bg-slate-900/70 text-white opacity-90 group-hover:bg-[#041E42] transition-colors">
              <ZoomIn className="w-3.5 h-3.5" />
            </span>
            {imageCaption && (
              <div className="px-2.5 py-1.5 border-t border-slate-100 text-[11px] text-slate-600 line-clamp-2">
                {imageCaption}
              </div>
            )}
          </button>
        )}
      </div>

      {lightboxOpen && !failed && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/75 flex items-center justify-center p-4"
          onClick={() => setLightboxOpen(false)}
        >
          <div
            className="bg-white border border-slate-200 rounded-xl max-w-3xl w-full overflow-hidden shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h4 className="text-sm font-bold text-slate-900 truncate">{title}</h4>
                {imageCaption && (
                  <p className="text-xs text-slate-500 truncate">{imageCaption}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLightboxOpen(false)}
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                aria-label="Tutup pratinjau gambar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-slate-50 flex items-center justify-center max-h-[75vh] overflow-auto">
              <img
                src={cleanUrl}
                alt={imageCaption || title}
                referrerPolicy="no-referrer"
                className="max-h-[68vh] w-auto max-w-full object-contain rounded border border-slate-200 bg-white"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export const TechnicalImagePickerInput: React.FC<{
  imageUrl: string;
  imageCaption: string;
  onChangeImageUrl: (val: string) => void;
  onChangeImageCaption: (val: string) => void;
  label?: string;
  allowPresets?: boolean;
}> = ({
  imageUrl,
  imageCaption,
  onChangeImageUrl,
  onChangeImageCaption,
  label = 'Gambar Lokasi Part / Foto Referensi (Opsional)',
  allowPresets = true,
}) => {
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const resolvedPreviewUrl = useResolvedMediaUrl(imageUrl);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadErr(null);
    try {
      const compressed = await compressImageFileToDataUrl(file);
      onChangeImageUrl(compressed);
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : 'Gagal memproses gambar.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  return (
    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="font-semibold text-slate-800">{label}</label>
        {imageUrl.trim() && (
          <button
            type="button"
            onClick={() => {
              onChangeImageUrl('');
              onChangeImageCaption('');
            }}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 hover:underline cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Hapus Gambar</span>
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-100 rounded-md font-semibold text-slate-700 cursor-pointer">
          <Upload className="w-3.5 h-3.5" />
          <span>{uploading ? 'Mengonversi Vektor SVG...' : 'Unggah Foto / Diagram -> Vektor SVG'}</span>
          <input
            type="file"
            accept="image/*,.svg"
            onChange={handleFile}
            className="hidden"
          />
        </label>

        {allowPresets && (
          <select
            value=""
            onChange={(e) => {
              if (e.target.value) onChangeImageUrl(e.target.value);
            }}
            className="border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-slate-700"
          >
            <option value="">Pilih Diagram Bawaan...</option>
            {BUILTIN_DIAGRAM_PRESETS.map((p) => (
              <option key={p.url} value={p.url}>
                {p.label}
              </option>
            ))}
          </select>
        )}
      </div>

      <input
        type="text"
        value={imageUrl}
        onChange={(e) => onChangeImageUrl(e.target.value)}
        placeholder="Atau tempel URL gambar eksternal (https://...)"
        className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5 font-mono text-[11px]"
      />

      <input
        type="text"
        value={imageCaption}
        onChange={(e) => onChangeImageCaption(e.target.value)}
        placeholder="Keterangan gambar (mis. Lokasi sensor boost T122 di sisi kiri intake)"
        className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5 text-xs"
      />

      {uploadErr && <p className="text-[11px] text-red-600">{uploadErr}</p>}

      {imageUrl.trim() && (
        <div className="pt-1 flex items-center gap-3">
          <img
            src={resolvedPreviewUrl || undefined}
            alt={imageCaption || 'Pratinjau gambar'}
            referrerPolicy="no-referrer"
            className="w-24 h-16 object-contain rounded border border-slate-200 bg-white shrink-0"
          />
          <span className="text-[11px] text-slate-500">
            Gambar vektor siap ditampilkan dan dapat diperbesar saat diklik.
          </span>
        </div>
      )}
    </div>
  );
};

export const RelatedPartNumbersInput: React.FC<{
  valueText: string;
  onChangeText: (val: string) => void;
  availableParts?: PartCatalogMatch[];
  label?: string;
}> = ({
  valueText,
  onChangeText,
  availableParts = [],
  label = 'Part Number Terkait (Klik untuk langsung ke Partbook)',
}) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  const selectedTokens = useMemo(() => parsePartNumberListInput(valueText), [valueText]);

  const filteredSuggestions = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const list = q
      ? availableParts.filter(
          (p) =>
            p.partNumber.toLowerCase().includes(q) ||
            p.description.toLowerCase().includes(q) ||
            p.subgroupCode.toLowerCase().includes(q)
        )
      : availableParts;
    return list.slice(0, 18);
  }, [availableParts, searchTerm]);

  const togglePartNumber = (partNo: string) => {
    const norm = partNo.trim().toUpperCase();
    if (!norm) return;
    const exists = selectedTokens.includes(norm);
    const next = exists
      ? selectedTokens.filter((t) => t !== norm)
      : [...selectedTokens, norm];
    onChangeText(formatPartNumberListInput(next));
  };

  return (
    <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="font-semibold text-slate-800">{label}</label>
        {availableParts.length > 0 && (
          <button
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0070D2] hover:underline cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>{pickerOpen ? 'Tutup Daftar Partbook' : 'Pilih dari Partbook'}</span>
          </button>
        )}
      </div>

      <input
        type="text"
        value={valueText}
        onChange={(e) => onChangeText(e.target.value)}
        placeholder="Contoh: 2418932, 2481092 (pisah koma — otomatis menjadi hyperlink)"
        className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5 font-mono text-xs uppercase"
      />

      {pickerOpen && availableParts.length > 0 && (
        <div className="p-2.5 rounded-md border border-slate-200 bg-white space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Cari nomor part atau nama komponen di Partbook..."
              className="w-full border border-slate-300 rounded pl-8 pr-2.5 py-1 text-xs"
            />
          </div>
          <div className="max-h-36 overflow-y-auto divide-y divide-slate-100">
            {filteredSuggestions.length === 0 ? (
              <p className="py-2 text-center text-[11px] text-slate-500">
                Tidak ada part yang cocok.
              </p>
            ) : (
              filteredSuggestions.map((p, idx) => {
                const isSelected = selectedTokens.includes(p.partNumber.toUpperCase());
                return (
                  <button
                    key={`${p.assemblyId}_${p.pos}_${p.partNumber}_${idx}`}
                    type="button"
                    onClick={() => togglePartNumber(p.partNumber)}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 text-left hover:bg-slate-50 cursor-pointer ${
                      isSelected ? 'bg-[#EEF2F6]' : ''
                    }`}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono font-bold text-[#041E42] shrink-0">
                        {p.partNumber}
                      </span>
                      <span className="text-slate-600 truncate">{p.description}</span>
                    </div>
                    <span className="font-mono text-[10px] text-slate-400 shrink-0">
                      {isSelected ? 'Terpilih' : `[${p.groupCode}/${p.subgroupCode}]`}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

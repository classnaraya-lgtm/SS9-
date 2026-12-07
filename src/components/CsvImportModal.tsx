import React, { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, Upload, X } from 'lucide-react';
import {
  downloadCsvTemplate,
  looksLikeHeaderRow,
  parseDelimitedRows,
} from '../utils/csvImport';

interface CsvImportModalProps {
  open: boolean;
  title: string;
  description: string;
  columnsHint: string;
  headerTokens: string[];
  sampleCsv: string;
  sampleFilename: string;
  existingCount: number;
  onClose: () => void;
  onImport: (rows: string[][], mode: 'append' | 'replace') => Promise<void>;
}

export const CsvImportModal: React.FC<CsvImportModalProps> = ({
  open,
  title,
  description,
  columnsHint,
  headerTokens,
  sampleCsv,
  sampleFilename,
  existingCount,
  onClose,
  onImport,
}) => {
  const [rawText, setRawText] = useState('');
  const [skipHeader, setSkipHeader] = useState(true);
  const [mode, setMode] = useState<'append' | 'replace'>('append');
  const [importing, setImporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const parsedRows = useMemo(() => {
    const all = parseDelimitedRows(rawText);
    if (all.length === 0) return [];
    if (skipHeader && all.length > 1 && looksLikeHeaderRow(all[0], headerTokens)) {
      return all.slice(1);
    }
    if (skipHeader && all.length === 1 && looksLikeHeaderRow(all[0], headerTokens)) {
      return [];
    }
    return all;
  }, [rawText, skipHeader, headerTokens]);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const txt = await file.text();
      setRawText(txt);
    } catch {
      setErrorMsg('Gagal membaca berkas CSV.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedRows.length === 0) {
      setErrorMsg('Tidak ada baris data yang valid untuk diimpor.');
      return;
    }
    setImporting(true);
    setErrorMsg(null);
    try {
      await onImport(parsedRows, mode);
      setRawText('');
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Gagal mengimpor data CSV.'
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 max-h-[90vh] overflow-y-auto shadow-xl">
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-[#041E42]" />
              <span>{title}</span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">{description}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5 text-xs">
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-800">
                Urutan Kolom: <span className="font-mono text-[#041E42]">{columnsHint}</span>
              </span>
              <button
                type="button"
                onClick={() => downloadCsvTemplate(sampleFilename, sampleCsv)}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded text-[11px] font-semibold text-slate-700 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>Unduh Contoh CSV</span>
              </button>
            </div>
            <p className="text-[11px] text-slate-500">
              Mendukung file <strong>.csv</strong> (koma / titik koma) atau copy-paste langsung tabel baris dari <strong>Microsoft Excel / Google Sheets</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md font-semibold text-slate-800 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Pilih File CSV / TXT</span>
              <input
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/plain"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>

            <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={skipHeader}
                onChange={(e) => setSkipHeader(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Abaikan baris header pertama jika ada</span>
            </label>
          </div>

          <div>
            <textarea
              rows={7}
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                setErrorMsg(null);
              }}
              placeholder={sampleCsv}
              className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono text-[11px] focus:outline-none focus:border-[#041E42]"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="importMode"
                  checked={mode === 'append'}
                  onChange={() => setMode('append')}
                />
                <span className="font-medium text-slate-800">
                  Tambahkan ke daftar ({existingCount} ada)
                </span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="importMode"
                  checked={mode === 'replace'}
                  onChange={() => setMode('replace')}
                />
                <span className="font-medium text-red-700">Ganti seluruh isi daftar</span>
              </label>
            </div>

            <span className="font-mono font-bold text-[#041E42] tabular-nums">
              {parsedRows.length} baris siap diimpor
            </span>
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
              {errorMsg}
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 rounded-md font-semibold text-slate-700 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={importing || parsedRows.length === 0}
              className="px-4 py-2 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-50 text-white rounded-md font-semibold cursor-pointer"
            >
              {importing ? 'Mengimpor...' : `Impor ${parsedRows.length} Baris`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

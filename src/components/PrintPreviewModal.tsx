import React, { useEffect, useState } from 'react';
import { Download, FileText, Printer, Share2, X } from 'lucide-react';
import {
  PrintableDocumentSpec,
  buildPrintableHtmlFile,
  buildPrintablePdfFile,
  clearPortalPrintSheet,
  subscribePortalPrintSheet,
  tryPrintNowFromModal,
} from '../utils/printPortalDocument';
import { triggerBrowserBlobDownload } from '../services/driveBackup';
import { ManualTableView } from './ManualTableEditor';

interface PrintPreviewModalProps {
  doc: PrintableDocumentSpec | null;
  onClose: () => void;
}

export const PrintableDocumentBody: React.FC<{ doc: PrintableDocumentSpec }> = ({ doc }) => (
  <div className="bg-white text-xs text-slate-800 space-y-4">
    <div className="border-b-2 border-[#041E42] pb-2.5 flex items-start justify-between gap-4">
      <div>
        <p className="text-[10px] font-bold tracking-wider uppercase text-[#D6001C]">
          Portal SS9 · Lembar Cetak
        </p>
        <h4 className="text-lg font-bold text-[#041E42] mt-0.5">{doc.title}</h4>
        {doc.kind === 'parts' && <p className="text-slate-600">{doc.subtitle}</p>}
        {doc.kind === 'manual' && (
          <p className="text-slate-600">
            {doc.docCode} · {doc.tabLabel}
            {doc.metaLine ? ` · ${doc.metaLine}` : ''}
          </p>
        )}
        {doc.kind === 'picklist' && <p className="text-slate-600">{doc.subtitle}</p>}
      </div>
      <span className="text-[10px] text-slate-500 shrink-0">
        Dicetak: {new Date().toLocaleDateString('id-ID')}
      </span>
    </div>

    {doc.kind === 'parts' && (
      <>
        {doc.diagramUrl && (
          <div className="p-3 border border-slate-200 rounded-lg text-center break-inside-avoid">
            <img
              src={doc.diagramUrl}
              alt={doc.title}
              referrerPolicy="no-referrer"
              className="max-h-[420px] w-auto max-w-full mx-auto object-contain"
            />
            {doc.diagramCaption && (
              <p className="mt-1.5 text-[11px] text-slate-500">{doc.diagramCaption}</p>
            )}
          </div>
        )}
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <th className="py-2 px-2.5 w-14">Po.</th>
              <th className="py-2 px-2.5 w-36">Part Number</th>
              <th className="py-2 px-2.5">Deskripsi</th>
              <th className="py-2 px-2.5 text-right w-14">Qty</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {doc.rows.map((r, i) => (
              <tr key={`${r.pos}_${r.partNumber}_${i}`}>
                <td className="py-1.5 px-2.5 font-mono">{r.pos}</td>
                <td className="py-1.5 px-2.5 font-mono font-bold text-[#041E42]">{r.partNumber}</td>
                <td className="py-1.5 px-2.5">
                  <div>{r.description}</div>
                  {r.note && <div className="text-[11px] text-slate-500">{r.note}</div>}
                </td>
                <td className="py-1.5 px-2.5 font-mono text-right">{r.qty}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    )}

    {doc.kind === 'manual' && (
      <>
        {doc.summary && (
          <p className="p-3 bg-slate-50 border-l-2 border-[#041E42] text-slate-700 leading-relaxed whitespace-pre-line">
            {doc.summary}
          </p>
        )}
        {doc.diagrams && doc.diagrams.length > 0 && (
          <div className="space-y-3">
            <h5 className="font-bold text-[#041E42]">Gambar &amp; Diagram Prosedur</h5>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {doc.diagrams.map((d, idx) => (
                <div
                  key={idx}
                  className="p-2.5 border border-slate-200 rounded-lg text-center bg-white break-inside-avoid"
                >
                  <img
                    src={d.url}
                    alt={d.caption || doc.title}
                    referrerPolicy="no-referrer"
                    className="max-h-72 w-auto max-w-full mx-auto object-contain"
                  />
                  {d.caption && (
                    <p className="mt-1.5 text-[11px] text-slate-600">{d.caption}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
        {doc.specs.length > 0 && (
          <div>
            <h5 className="font-bold text-[#041E42] mb-1.5">Spesifikasi &amp; Torsi</h5>
            <table className="w-full border border-slate-200">
              <tbody className="divide-y divide-slate-100">
                {doc.specs.map((s, idx) => (
                  <tr key={`${s.label}_${idx}`}>
                    <td className="py-1.5 px-3 font-semibold text-slate-700 w-1/2">{s.label}</td>
                    <td className="py-1.5 px-3 font-mono text-slate-900">{s.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {doc.steps.length > 0 && (
          <div>
            <h5 className="font-bold text-[#041E42] mb-1.5">Langkah Prosedur</h5>
            <ol className="list-decimal list-inside space-y-1.5 text-slate-700">
              {doc.steps.map((st, idx) => (
                <li key={idx}>{st}</li>
              ))}
            </ol>
          </div>
        )}
        {doc.tables && doc.tables.length > 0 && (
          <div className="space-y-3">
            {doc.tables.map((tbl, idx) => (
              <div key={tbl.id || idx} className="break-inside-avoid">
                <ManualTableView table={tbl} compact />
              </div>
            ))}
          </div>
        )}
      </>
    )}

    {doc.kind === 'picklist' && (
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <th className="py-2 px-2.5 w-36">Part Number</th>
            <th className="py-2 px-2.5">Deskripsi</th>
            <th className="py-2 px-2.5">Rakitan / Grup</th>
            <th className="py-2 px-2.5 text-right w-14">Qty</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {doc.rows.map((r, idx) => (
            <tr key={`${r.partNumber}_${idx}`}>
              <td className="py-1.5 px-2.5 font-mono font-bold text-[#041E42]">{r.partNumber}</td>
              <td className="py-1.5 px-2.5">
                <div>{r.description}</div>
                {r.note && <div className="text-[11px] text-slate-500">{r.note}</div>}
              </td>
              <td className="py-1.5 px-2.5 text-slate-600">
                <span className="font-mono">[{r.groupCode}]</span> {r.assemblyTitle}
              </td>
              <td className="py-1.5 px-2.5 font-mono font-bold text-right">{r.quantity}</td>
            </tr>
          ))}
        </tbody>
      </table>
    )}
  </div>
);

export const PortalPrintSheetMount: React.FC = () => {
  const [activeDoc, setActiveDoc] = useState<PrintableDocumentSpec | null>(null);

  useEffect(() => {
    const unsubscribe = subscribePortalPrintSheet(setActiveDoc);
    return () => {
      unsubscribe();
      clearPortalPrintSheet();
    };
  }, []);

  if (!activeDoc) return null;

  return (
    <div id="portal-print-sheet">
      <PrintableDocumentBody doc={activeDoc} />
    </div>
  );
};

export const PrintPreviewModal: React.FC<PrintPreviewModalProps> = ({ doc, onClose }) => {
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [busyPdf, setBusyPdf] = useState(false);

  if (!doc) return null;

  const handleDownloadPdf = async () => {
    setBusyPdf(true);
    setFeedback(null);
    try {
      const pdfFile = await buildPrintablePdfFile(doc);
      triggerBrowserBlobDownload(pdfFile, pdfFile.name);
      setFeedback({
        tone: 'ok',
        text: `File PDF "${pdfFile.name}" berhasil dibuat & diunduh. Buka file PDF tersebut untuk langsung mencetak.`,
      });
    } catch (err) {
      setFeedback({
        tone: 'warn',
        text: err instanceof Error ? err.message : 'Gagal membuat file PDF. Gunakan unduh HTML di sebelah kanan.',
      });
    } finally {
      setBusyPdf(false);
    }
  };

  const handleShareSheet = async () => {
    setBusyPdf(true);
    setFeedback(null);
    try {
      const pdfFile = await buildPrintablePdfFile(doc);
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          if (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [pdfFile] })) {
            await navigator.share({
              files: [pdfFile],
              title: `${doc.title} — Portal SS9`,
              text: 'Dokumen cetak PDF Portal SS9. Pilih Print / Cetak atau simpan.',
            });
            setFeedback({
              tone: 'ok',
              text: 'Berkas PDF siap dibagikan ke AirPrint / Printer atau aplikasi Files.',
            });
            return;
          }
        } catch (err) {
          if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
            return;
          }
        }
      }
      triggerBrowserBlobDownload(pdfFile, pdfFile.name);
      setFeedback({
        tone: 'ok',
        text: `PDF "${pdfFile.name}" diunduh. Buka berkas PDF tersebut untuk mencetak.`,
      });
    } catch {
      const htmlFile = buildPrintableHtmlFile(doc);
      triggerBrowserBlobDownload(htmlFile, htmlFile.name);
      setFeedback({
        tone: 'ok',
        text: `Lembar cetak "${htmlFile.name}" diunduh. Buka berkas di browser untuk mencetak.`,
      });
    } finally {
      setBusyPdf(false);
    }
  };

  const handleDownloadHtml = () => {
    const file = buildPrintableHtmlFile(doc);
    triggerBrowserBlobDownload(file, file.name);
    setFeedback({
      tone: 'ok',
      text: `Lembar cetak "${file.name}" disimpan. Buka di Safari/Chrome lalu tekan Cetak.`,
    });
  };

  const handleTryDirectPrint = async () => {
    setFeedback(null);
    const result = await tryPrintNowFromModal(doc);
    if (result === 'blocked') {
      setFeedback({
        tone: 'warn',
        text: 'Jendela pratinjau / browser memblokir dialog cetak langsung. Gunakan tombol "Simpan / Unduh PDF" di sebelah kiri.',
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-6 no-print">
      <div className="w-full max-w-3xl max-h-[90vh] bg-white border border-slate-200 rounded-xl shadow-xl flex flex-col overflow-hidden">
        <div className="px-5 py-3.5 bg-[#041E42] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold truncate">
              Pratinjau &amp; Lembar Cetak — {doc.title}
            </h3>
            <p className="text-[11px] text-slate-300">
              Dialog cetak sistem tidak tersedia di jendela pratinjau ini. Unduh PDF atau bagikan ke AirPrint di bawah.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pratinjau cetak"
            className="p-1.5 rounded text-slate-200 hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyPdf}
              onClick={() => void handleDownloadPdf()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{busyPdf ? 'Menyiapkan PDF...' : 'Simpan / Unduh PDF'}</span>
            </button>
            <button
              type="button"
              disabled={busyPdf}
              onClick={() => void handleShareSheet()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-800 font-semibold cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>AirPrint / Bagikan</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadHtml}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Unduh HTML</span>
            </button>
            <button
              type="button"
              onClick={() => void handleTryDirectPrint()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Coba Cetak Langsung</span>
            </button>
          </div>
          {feedback && (
            <p
              className={`text-[11px] font-medium w-full ${
                feedback.tone === 'warn' ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {feedback.text}
            </p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-5 bg-white">
          <PrintableDocumentBody doc={doc} />
        </div>
      </div>
    </div>
  );
};

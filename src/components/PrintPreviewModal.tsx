import React, { useState } from 'react';
import { Download, Printer, Share2, X } from 'lucide-react';
import {
  PrintableDocumentSpec,
  buildPrintableHtmlFile,
} from '../utils/printPortalDocument';
import { triggerBrowserBlobDownload } from '../services/driveBackup';

interface PrintPreviewModalProps {
  doc: PrintableDocumentSpec | null;
  onClose: () => void;
}

export const PrintPreviewModal: React.FC<PrintPreviewModalProps> = ({ doc, onClose }) => {
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!doc) return null;

  const handleShareSheet = async () => {
    const file = buildPrintableHtmlFile(doc);
    setFeedback(null);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        if (typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: `${doc.title} — Portal SS9`,
            text: 'Lembar cetak Portal SS9. Buka di Safari atau pilih Cetak / Print.',
          });
          setFeedback('Berkas lembar cetak siap dibagikan ke AirPrint atau app Files.');
          return;
        }
      } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
          return;
        }
      }
    }
    triggerBrowserBlobDownload(file, file.name);
    setFeedback(`Lembar cetak "${file.name}" diunduh. Buka berkas tersebut di Safari/Chrome untuk langsung mencetak.`);
  };

  const handleDownloadHtml = () => {
    const file = buildPrintableHtmlFile(doc);
    triggerBrowserBlobDownload(file, file.name);
    setFeedback(`Lembar cetak "${file.name}" disimpan. Ketuk file tersebut di app Files/Unduhan lalu tekan Cetak.`);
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
              Dialog cetak browser diblokir oleh jendela pratinjau/iframe. Gunakan AirPrint atau unduh lembar cetak di bawah.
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
              onClick={() => void handleShareSheet()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#041E42] hover:bg-[#0A2D5E] text-white font-semibold cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Bagikan ke AirPrint / Safari</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadHtml}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Unduh Lembar Cetak (.html)</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Coba Cetak Langsung</span>
            </button>
          </div>
          {feedback && (
            <p className="text-[11px] font-medium text-emerald-700 w-full">{feedback}</p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-5 bg-white text-xs text-slate-800 space-y-4">
          <div className="border-b-2 border-[#041E42] pb-2.5">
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

          {doc.kind === 'parts' && (
            <>
              {doc.diagramUrl && (
                <div className="p-3 border border-slate-200 rounded-lg text-center">
                  <img
                    src={doc.diagramUrl}
                    alt={doc.title}
                    className="max-h-72 w-auto max-w-full mx-auto object-contain"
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
                <p className="p-3 bg-slate-50 border-l-2 border-[#041E42] text-slate-700 leading-relaxed">
                  {doc.summary}
                </p>
              )}
              {doc.diagrams && doc.diagrams.length > 0 && (
                <div className="space-y-3">
                  <h5 className="font-bold text-[#041E42]">Gambar &amp; Diagram Prosedur</h5>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {doc.diagrams.map((d, idx) => (
                      <div key={idx} className="p-2.5 border border-slate-200 rounded-lg text-center bg-white">
                        <img
                          src={d.url}
                          alt={d.caption || doc.title}
                          className="max-h-64 w-auto max-w-full mx-auto object-contain"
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
      </div>
    </div>
  );
};

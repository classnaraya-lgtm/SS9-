import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RenderTask } from 'pdfjs-dist';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Crop,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  LoadedPdfSession,
  NormalizedCropRect,
  estimatePdfRegionSvgSizeBytes,
  extractPdfRegionToSvgDataUrl,
  loadPdfDocument,
  renderPdfPageToCanvas,
} from '../utils/pdfPartbookExtractor';

interface ManualPdfDiagramPickerModalProps {
  open: boolean;
  onClose: () => void;
  onAddDiagram: (diagram: {
    imageUrl: string;
    caption: string;
    format: 'svg' | 'image';
  }) => void;
}

const FULL_CROP: NormalizedCropRect = { x: 0, y: 0, w: 1, h: 1 };
const DEFAULT_DIAGRAM_CROP: NormalizedCropRect = { x: 0.04, y: 0.08, w: 0.92, h: 0.54 };

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function formatBytesKbMb(bytes: number): string {
  const safe = Math.max(0, Math.round(bytes));
  if (safe < 1024) return `${safe} B`;
  const kb = Math.round(safe / 1024);
  if (kb < 1024) return `${kb.toLocaleString()} KB`;
  return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
}

export const ManualPdfDiagramPickerModal: React.FC<ManualPdfDiagramPickerModalProps> = ({
  open,
  onClose,
  onAddDiagram,
}) => {
  const [pdfSession, setPdfSession] = useState<LoadedPdfSession | null>(null);
  const [pdfFileName, setPdfFileName] = useState('');
  const [pdfFileSizeMb, setPdfFileSizeMb] = useState('');
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const [pageNumber, setPageNumber] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [renderScale, setRenderScale] = useState<number>(1.8);
  const [renderingPage, setRenderingPage] = useState(false);
  const [renderedKey, setRenderedKey] = useState('');

  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [bookmarkQuery, setBookmarkQuery] = useState('');

  const [cropRect, setCropRect] = useState<NormalizedCropRect>(DEFAULT_DIAGRAM_CROP);
  const [caption, setCaption] = useState('');
  const [estimatedInfo, setEstimatedInfo] = useState<{
    cropKey: string;
    estimatedBytes: number;
    kind: 'native_vector' | 'raster_image';
  } | null>(null);

  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState<{ pct: number; label: string } | null>(
    null
  );
  const [addedBanner, setAddedBanner] = useState<string | null>(null);
  const [addedCount, setAddedCount] = useState(0);

  const [dragState, setDragState] = useState<{
    mode: 'draw' | 'move';
    startX: number;
    startY: number;
    origCrop: NormalizedCropRect;
  } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const pdfSessionRef = useRef<LoadedPdfSession | null>(null);
  const activeRenderTaskRef = useRef<RenderTask | null>(null);

  useEffect(() => {
    pdfSessionRef.current = pdfSession;
  }, [pdfSession]);

  useEffect(() => {
    if (!open) {
      if (activeRenderTaskRef.current) {
        try {
          activeRenderTaskRef.current.cancel();
        } catch {
          // Ignore cancel error
        }
        activeRenderTaskRef.current = null;
      }
      if (pdfSessionRef.current) {
        pdfSessionRef.current.cleanup();
        pdfSessionRef.current = null;
      }
      setPdfSession(null);
      setPdfFileName('');
      setPdfFileSizeMb('');
      setPdfError(null);
      setRenderedKey('');
      setEstimatedInfo(null);
      setExtractProgress(null);
      setAddedBanner(null);
      setAddedCount(0);
      setCaption('');
      setBookmarksOpen(false);
      setBookmarkQuery('');
      return;
    }
    setPageNumber(1);
    setPageInput('1');
    setCropRect(DEFAULT_DIAGRAM_CROP);
    setCaption('');
    setAddedBanner(null);
    setAddedCount(0);
  }, [open]);

  useEffect(() => {
    return () => {
      if (pdfSessionRef.current) {
        pdfSessionRef.current.cleanup();
        pdfSessionRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!open || !pdfSession || !canvasRef.current) return;
    let cancelled = false;

    const run = async () => {
      setRenderingPage(true);
      setPdfError(null);
      setRenderedKey('');
      try {
        await renderPdfPageToCanvas(
          pdfSession.pdfDoc,
          pageNumber,
          canvasRef.current!,
          renderScale,
          activeRenderTaskRef
        );
        if (cancelled) return;
        setRenderedKey(`${pageNumber}_${renderScale}`);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : '';
        if (!/cancel/i.test(msg)) {
          setPdfError(msg || 'Gagal merender halaman PDF.');
        }
      } finally {
        if (!cancelled) setRenderingPage(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [open, pdfSession, pageNumber, renderScale]);

  const currentCropKey = useMemo(() => {
    if (!pdfSession || renderedKey !== `${pageNumber}_${renderScale}`) return '';
    return `${pageNumber}_${cropRect.x.toFixed(3)}_${cropRect.y.toFixed(3)}_${cropRect.w.toFixed(
      3
    )}_${cropRect.h.toFixed(3)}`;
  }, [pdfSession, renderedKey, pageNumber, renderScale, cropRect]);

  useEffect(() => {
    if (!open || !pdfSession || !currentCropKey || renderingPage || dragState) return;
    let cancelled = false;
    void estimatePdfRegionSvgSizeBytes(pdfSession.pdfDoc, pageNumber, cropRect).then((info) => {
      if (cancelled || !info) return;
      setEstimatedInfo({
        cropKey: currentCropKey,
        estimatedBytes: info.estimatedBytes,
        kind: info.kind,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [open, pdfSession, currentCropKey, pageNumber, cropRect, renderingPage, dragState]);

  const filteredBookmarks = useMemo(() => {
    if (!pdfSession?.bookmarks.length) return [];
    const q = bookmarkQuery.trim().toLowerCase();
    if (!q) return pdfSession.bookmarks;
    return pdfSession.bookmarks.filter(
      (b) => b.title.toLowerCase().includes(q) || String(b.pageNumber).includes(q)
    );
  }, [pdfSession, bookmarkQuery]);

  const handleSelectPdfFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoadingPdf(true);
    setPdfError(null);
    setRenderedKey('');
    setEstimatedInfo(null);
    setAddedBanner(null);
    try {
      if (pdfSessionRef.current) {
        pdfSessionRef.current.cleanup();
        pdfSessionRef.current = null;
      }
      const session = await loadPdfDocument(file);
      pdfSessionRef.current = session;
      setPdfSession(session);
      setPdfFileName(file.name);
      setPdfFileSizeMb((file.size / (1024 * 1024)).toFixed(1));
      setPageNumber(1);
      setPageInput('1');
      setCropRect(DEFAULT_DIAGRAM_CROP);
      setBookmarksOpen(session.bookmarks.length > 0);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Gagal membaca berkas PDF.');
    } finally {
      setLoadingPdf(false);
      e.target.value = '';
    }
  };

  const goToPage = useCallback(
    (nextPage: number) => {
      if (!pdfSession) return;
      const bounded = Math.max(1, Math.min(pdfSession.numPages, Math.round(nextPage)));
      setPageNumber(bounded);
      setPageInput(String(bounded));
      setAddedBanner(null);
    },
    [pdfSession]
  );

  const handlePageJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseInt(pageInput, 10);
    if (!Number.isNaN(num)) goToPage(num);
  };

  const getRelativePoint = (clientX: number, clientY: number) => {
    const el = overlayRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1),
      y: clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pdfSession || renderingPage) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getRelativePoint(e.clientX, e.clientY);
    const insideExisting =
      pt.x >= cropRect.x &&
      pt.x <= cropRect.x + cropRect.w &&
      pt.y >= cropRect.y &&
      pt.y <= cropRect.y + cropRect.h &&
      cropRect.w < 0.99 &&
      cropRect.h < 0.99;

    setDragState({
      mode: insideExisting ? 'move' : 'draw',
      startX: pt.x,
      startY: pt.y,
      origCrop: cropRect,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragState) return;
    const pt = getRelativePoint(e.clientX, e.clientY);
    if (dragState.mode === 'move') {
      const dx = pt.x - dragState.startX;
      const dy = pt.y - dragState.startY;
      setCropRect({
        ...dragState.origCrop,
        x: clamp(dragState.origCrop.x + dx, 0, 1 - dragState.origCrop.w),
        y: clamp(dragState.origCrop.y + dy, 0, 1 - dragState.origCrop.h),
      });
    } else {
      const x1 = Math.min(dragState.startX, pt.x);
      const y1 = Math.min(dragState.startY, pt.y);
      const x2 = Math.max(dragState.startX, pt.x);
      const y2 = Math.max(dragState.startY, pt.y);
      if (x2 - x1 > 0.06 && y2 - y1 > 0.05) {
        setCropRect({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
      }
    }
  };

  const handlePointerUp = () => {
    if (dragState) setDragState(null);
  };

  const handleExtractAndAdd = async (closeAfter: boolean) => {
    if (!pdfSession || extracting || renderingPage) return;
    setExtracting(true);
    setPdfError(null);
    setAddedBanner(null);
    setExtractProgress({ pct: 10, label: 'Memulai ekstraksi dari PDF...' });
    try {
      const res = await extractPdfRegionToSvgDataUrl(
        pdfSession.pdfDoc,
        pageNumber,
        cropRect,
        canvasRef.current,
        {
          maxSvgChars: 60_000_000,
          onProgress: (pct, label) => setExtractProgress({ pct, label }),
        }
      );

      const finalCaption =
        caption.trim() || `Diagram Manual (PDF Hal. ${pageNumber})`;

      onAddDiagram({
        imageUrl: res.dataUrl,
        caption: finalCaption,
        format: res.format,
      });

      if (closeAfter) {
        onClose();
      } else {
        setAddedCount((c) => c + 1);
        setAddedBanner(
          `${
            res.format === 'svg' ? 'Vektor SVG asli' : 'Gambar resolusi tinggi'
          } dari halaman ${pageNumber} ditambahkan (${res.sizeKb.toLocaleString()} KB).`
        );
        setCaption('');
      }
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Gagal mengekstrak diagram dari PDF.');
    } finally {
      setExtracting(false);
      setExtractProgress(null);
    }
  };

  if (!open) return null;

  const activeEstimate =
    estimatedInfo && estimatedInfo.cropKey === currentCropKey ? estimatedInfo : null;

  return (
    <div className="fixed inset-0 z-[60] bg-slate-900/65 flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-5xl h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 py-3 bg-[#041E42] text-white flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="w-4 h-4 text-[#0070D2] shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm font-bold truncate">
                Ekstrak Gambar / Vektor Asli dari PDF Shop Manual
              </h3>
              <p className="text-[11px] text-slate-300 truncate">
                Gambar vektor asli PDF dipertahankan 100% sebagai SVG tajam tanpa pembulatan; halaman scan diimpor sebagai gambar resolusi tinggi.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white text-[#041E42] hover:bg-slate-100 text-xs font-bold cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{pdfSession ? 'Ganti File PDF' : 'Pilih File PDF'}</span>
              <input
                type="file"
                accept=".pdf,application/pdf"
                onChange={handleSelectPdfFile}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup pemilih PDF"
              className="p-1.5 rounded text-slate-200 hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Strip */}
        {pdfSession && (
          <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="w-4 h-4 text-[#D6001C] shrink-0" />
              <span className="font-semibold text-slate-800 truncate max-w-[200px]">
                {pdfFileName}
              </span>
              <span className="text-slate-500 font-mono tabular-nums whitespace-nowrap">
                {pdfFileSizeMb} MB · {pdfSession.numPages} hal
              </span>
              {pdfSession.bookmarks.length > 0 && (
                <button
                  type="button"
                  onClick={() => setBookmarksOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[11px] font-semibold cursor-pointer ${
                    bookmarksOpen
                      ? 'bg-[#041E42] text-white border-[#041E42]'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Daftar Isi ({pdfSession.bookmarks.length})</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={pageNumber <= 1 || renderingPage}
                  onClick={() => goToPage(pageNumber - 1)}
                  className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  aria-label="Halaman sebelumnya"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <form onSubmit={handlePageJumpSubmit} className="flex items-center gap-1">
                  <span className="text-slate-500">Hal</span>
                  <input
                    type="number"
                    min={1}
                    max={pdfSession.numPages}
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value)}
                    className="w-14 border border-slate-300 rounded px-1.5 py-1 text-center font-mono bg-white tabular-nums"
                  />
                  <span className="text-slate-500 font-mono tabular-nums">
                    / {pdfSession.numPages}
                  </span>
                </form>
                <button
                  type="button"
                  disabled={pageNumber >= pdfSession.numPages || renderingPage}
                  onClick={() => goToPage(pageNumber + 1)}
                  className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  aria-label="Halaman berikutnya"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-md">
                <button
                  type="button"
                  onClick={() => setRenderScale(1.8)}
                  className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                    renderScale === 1.8 ? 'bg-white text-[#041E42] shadow-sm' : 'text-slate-600'
                  }`}
                >
                  1.8×
                </button>
                <button
                  type="button"
                  onClick={() => setRenderScale(2.5)}
                  className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                    renderScale === 2.5 ? 'bg-white text-[#041E42] shadow-sm' : 'text-slate-600'
                  }`}
                >
                  2.5×
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Bookmarks sidebar */}
          {pdfSession && bookmarksOpen && pdfSession.bookmarks.length > 0 && (
            <div className="w-64 shrink-0 border-r border-slate-200 bg-slate-50 flex flex-col overflow-hidden">
              <div className="p-2 border-b border-slate-200 bg-white">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={bookmarkQuery}
                    onChange={(e) => setBookmarkQuery(e.target.value)}
                    placeholder="Cari daftar isi PDF..."
                    className="w-full border border-slate-300 rounded pl-7 pr-2 py-1 text-[11px]"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 text-xs">
                {filteredBookmarks.map((bm) => (
                  <button
                    key={bm.id}
                    type="button"
                    onClick={() => goToPage(bm.pageNumber)}
                    style={{ paddingLeft: `${10 + bm.level * 10}px` }}
                    className={`w-full pr-2.5 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-100 cursor-pointer ${
                      pageNumber === bm.pageNumber
                        ? 'bg-sky-50 text-[#041E42] font-bold'
                        : 'text-slate-700'
                    }`}
                  >
                    <span className="truncate">{bm.title}</span>
                    <span className="font-mono text-[10px] text-slate-500 shrink-0 tabular-nums">
                      {bm.pageNumber}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Main Workspace */}
          <div className="flex-1 min-w-0 overflow-y-auto p-4 space-y-3 bg-white">
            {pdfError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {pdfError}
              </div>
            )}
            {addedBanner && (
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
                <Check className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>{addedBanner}</span>
              </div>
            )}

            {!pdfSession ? (
              <div className="py-14 px-6 text-center border-2 border-dashed border-slate-300 rounded-xl bg-slate-50 space-y-4">
                {loadingPdf ? (
                  <div className="flex flex-col items-center gap-2 text-xs text-slate-700">
                    <RefreshCw className="w-7 h-7 animate-spin text-[#041E42]" />
                    <span className="font-semibold">Memuat dokumen PDF Shop Manual...</span>
                  </div>
                ) : (
                  <>
                    <FileText className="w-10 h-10 text-[#041E42] mx-auto" />
                    <div>
                      <h4 className="text-base font-bold text-slate-900">
                        Buka PDF Workshop Manual untuk Mengambil Gambar / Vektor
                      </h4>
                      <p className="mt-1 text-xs text-slate-600 max-w-xl mx-auto leading-relaxed">
                        Pilih berkas PDF manual bengkel, geser kotak seleksi pada ilustrasi atau diagram di halaman yang diinginkan, lalu ekstrak langsung ke dokumen manual sebagai Vektor SVG asli atau gambar tajam.
                      </p>
                    </div>
                    <label className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#041E42] hover:bg-[#0A2D5E] text-white text-xs font-bold cursor-pointer">
                      <Upload className="w-4 h-4" />
                      <span>Pilih Berkas PDF</span>
                      <input
                        type="file"
                        accept=".pdf,application/pdf"
                        onChange={handleSelectPdfFile}
                        className="hidden"
                      />
                    </label>
                  </>
                )}
              </div>
            ) : (
              <>
                <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-100">
                  <div className="px-3 py-2 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <Crop className="w-3.5 h-3.5 text-[#041E42]" />
                      <span>Seret kotak seleksi pada diagram di halaman {pageNumber}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded bg-[#041E42] text-white text-[11px] font-semibold whitespace-nowrap">
                        {activeEstimate?.kind === 'raster_image' ? 'Gambar Asli' : 'Vektor Asli'}
                      </span>
                      {activeEstimate && (
                        <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-[#041E42] font-mono text-[11px] font-semibold tabular-nums">
                          ~{formatBytesKbMb(activeEstimate.estimatedBytes)}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => setCropRect(DEFAULT_DIAGRAM_CROP)}
                        className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium cursor-pointer"
                      >
                        Atas 55%
                      </button>
                      <button
                        type="button"
                        onClick={() => setCropRect({ x: 0.04, y: 0.22, w: 0.92, h: 0.54 })}
                        className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium cursor-pointer"
                      >
                        Tengah 55%
                      </button>
                      <button
                        type="button"
                        onClick={() => setCropRect({ x: 0.04, y: 0.44, w: 0.92, h: 0.5 })}
                        className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium cursor-pointer"
                      >
                        Bawah 50%
                      </button>
                      <button
                        type="button"
                        onClick={() => setCropRect(FULL_CROP)}
                        className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium cursor-pointer"
                      >
                        Penuh
                      </button>
                    </div>
                  </div>

                  <div className="relative p-3 flex items-center justify-center bg-slate-200/70 max-h-[52vh] overflow-auto">
                    <div
                      ref={overlayRef}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      className="relative inline-block select-none touch-none cursor-crosshair shadow-sm bg-white"
                    >
                      <canvas
                        ref={canvasRef}
                        className="max-h-[46vh] w-auto max-w-full block"
                      />
                      {!renderingPage && (
                        <div
                          style={{
                            left: `${cropRect.x * 100}%`,
                            top: `${cropRect.y * 100}%`,
                            width: `${cropRect.w * 100}%`,
                            height: `${cropRect.h * 100}%`,
                            boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.45)',
                          }}
                          className="absolute border-2 border-[#0070D2] bg-transparent pointer-events-none"
                        >
                          <span className="absolute -top-5 left-0 bg-[#0070D2] text-white text-[10px] font-mono px-1.5 py-0.5 rounded-t whitespace-nowrap">
                            Area Diagram ({Math.round(cropRect.w * 100)}% ×{' '}
                            {Math.round(cropRect.h * 100)}%)
                          </span>
                        </div>
                      )}

                      {renderingPage && (
                        <div className="absolute inset-0 bg-white/75 flex items-center justify-center px-4">
                          <div className="flex items-center gap-2 text-xs font-semibold text-[#041E42] bg-white px-3 py-2 rounded-lg shadow border border-slate-200">
                            <RefreshCw className="w-4 h-4 animate-spin" />
                            <span>Merender halaman {pageNumber}...</span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Caption & progress */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Keterangan Gambar (Opsional)
                    </label>
                    <input
                      type="text"
                      value={caption}
                      onChange={(e) => setCaption(e.target.value)}
                      placeholder={`Contoh: Gambar langkah pembongkaran (Hal. ${pageNumber})`}
                      className="w-full border border-slate-300 rounded-md px-3 py-2"
                    />
                  </div>
                  {extractProgress ? (
                    <div className="space-y-1">
                      <div className="h-2 w-full bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#0070D2] transition-all duration-200"
                          style={{ width: `${Math.max(5, Math.min(100, extractProgress.pct))}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] font-mono text-[#041E42] font-semibold">
                        <span className="truncate">{extractProgress.label}</span>
                        <span className="shrink-0 ml-2">{extractProgress.pct}%</span>
                      </div>
                    </div>
                  ) : (
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                      {activeEstimate?.kind === 'raster_image'
                        ? 'Area terpilih terdeteksi sebagai gambar/scan; akan diekstrak langsung sebagai gambar resolusi tinggi.'
                        : 'Area terpilih terdeteksi sebagai grafik vektor PDF; akan diekstrak tetap sebagai Vektor SVG asli.'}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
          <span className="text-slate-600">
            {addedCount > 0
              ? `${addedCount} diagram sudah ditambahkan ke manual.`
              : 'Anda dapat menambahkan satu atau lebih diagram ke manual.'}
          </span>
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 bg-white hover:bg-slate-100 rounded-lg font-semibold text-slate-700 cursor-pointer"
            >
              {addedCount > 0 ? 'Selesai' : 'Batal'}
            </button>
            {pdfSession && (
              <>
                <button
                  type="button"
                  disabled={extracting || renderingPage}
                  onClick={() => void handleExtractAndAdd(false)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-[#0070D2] text-[#0070D2] bg-white hover:bg-sky-50 disabled:opacity-50 rounded-lg font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah &amp; Ambil Lagi</span>
                </button>
                <button
                  type="button"
                  disabled={extracting || renderingPage}
                  onClick={() => void handleExtractAndAdd(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-50 text-white rounded-lg font-semibold cursor-pointer"
                >
                  {extracting ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  <span>{extracting ? 'Mengekstrak...' : 'Tambahkan ke Manual'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RenderTask } from 'pdfjs-dist';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  Crop,
  Crosshair,
  FileText,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Minus,
  Plus,
  RefreshCw,
  ScanText,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { estimateSectionPayloadBytes } from '../services/portalService';
import { LOCAL_SECTION_SAFE_BYTE_LIMIT } from '../services/localPortalStore';
import { PartAssembly, PartBomItem, PartCalloutHotspot, VehicleModel } from '../types';
import {
  extractCanvasCalloutHotspots,
  renderImageBlobToCanvas,
  runCanvasOcrAndParseBom,
  terminateOcrWorker,
} from '../utils/canvasOcrExtractor';
import {
  ExtractedBomDraft,
  LoadedPdfSession,
  NormalizedCropRect,
  cropCanvasRegionToDataUrl,
  estimatePdfRegionSvgSizeBytes,
  extractPdfCalloutHotspots,
  extractPdfPageTextAndBom,
  extractPdfRegionToSvgDataUrl,
  loadPdfDocument,
  parsePartbookLinesToBom,
  renderPdfPageToCanvas,
} from '../utils/pdfPartbookExtractor';

function formatBytesKbMb(bytes: number): string {
  const safe = Math.max(0, Math.round(bytes));
  if (safe < 1024) return `${safe} B`;
  const kb = Math.round(safe / 1024);
  if (kb < 1024) return `${kb.toLocaleString()} KB`;
  const mb = (safe / (1024 * 1024)).toFixed(2);
  return `${mb} MB (${kb.toLocaleString()} KB)`;
}

interface PdfPartbookExtractorModalProps {
  open: boolean;
  initialFocusMode?: 'full' | 'bom_only';
  selectedGroupCode: string;
  selectedGroupTitle: string;
  existingAssemblies: PartAssembly[];
  activeAssembly: PartAssembly | null;
  vehicles: VehicleModel[];
  selectedVehicleId: string;
  onClose: () => void;
  onSaveExtracted: (params: {
    targetMode: 'create' | 'update_active';
    bomMergeMode: 'replace' | 'append' | 'diagram_only';
    preserveDiagram?: boolean;
    subgroupCode: string;
    title: string;
    diagramCaption: string;
    diagramUrl: string;
    vehicleIds: string[];
    bomItems: PartBomItem[];
    hotspots: PartCalloutHotspot[];
    pinStyle: 'solid' | 'ring';
  }) => Promise<void>;
}

const DEFAULT_CROP: NormalizedCropRect = { x: 0.04, y: 0.08, w: 0.92, h: 0.52 };
const DEFAULT_BOM_CROP: NormalizedCropRect = { x: 0.03, y: 0.45, w: 0.94, h: 0.50 };
const FULL_CROP: NormalizedCropRect = { x: 0, y: 0, w: 1, h: 1 };

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function createFastCropSnapshotUrl(
  canvas: HTMLCanvasElement,
  rect: NormalizedCropRect,
  maxPreviewDim = 420
): string {
  if (!canvas || canvas.width < 4 || canvas.height < 4) return '';
  const sx = Math.max(0, Math.round(clamp(rect.x, 0, 1) * canvas.width));
  const sy = Math.max(0, Math.round(clamp(rect.y, 0, 1) * canvas.height));
  const sw = Math.max(
    4,
    Math.min(canvas.width - sx, Math.round(clamp(rect.w, 0.01, 1) * canvas.width))
  );
  const sh = Math.max(
    4,
    Math.min(canvas.height - sy, Math.round(clamp(rect.h, 0.01, 1) * canvas.height))
  );
  const scale = Math.min(1, maxPreviewDim / Math.max(sw, sh, 1));
  const dw = Math.max(4, Math.round(sw * scale));
  const dh = Math.max(4, Math.round(sh * scale));

  const tmp = document.createElement('canvas');
  tmp.width = dw;
  tmp.height = dh;
  try {
    const ctx = tmp.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, dw, dh);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, dw, dh);
    return tmp.toDataURL('image/jpeg', 0.78);
  } finally {
    tmp.width = 0;
    tmp.height = 0;
  }
}

function normalizeCalloutPosKey(raw: string): string {
  return raw
    .trim()
    .replace(/^0+(?=\d)/, '')
    .toUpperCase();
}

function sortExtractedBomByPos(rows: ExtractedBomDraft[]): ExtractedBomDraft[] {
  return [...rows].sort((a, b) => {
    const ka = a.pos.trim();
    const kb = b.pos.trim();
    if (!ka && !kb) return 0;
    if (!ka) return 1;
    if (!kb) return -1;
    return ka.localeCompare(kb, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function mergeDiscoveredHotspotsIntoBom(
  prevRows: ExtractedBomDraft[],
  spots: PartCalloutHotspot[]
): ExtractedBomDraft[] {
  if (spots.length === 0) return prevRows;
  // When scanned/filled BOM rows already exist, hide/skip mismatched empty callout rows
  // so only real part items stay in the list (diagram pins remain intact in detectedHotspots).
  const hasFilledRows = prevRows.some(
    (row) => row.partNumber.trim() !== '' || row.description.trim() !== ''
  );
  if (hasFilledRows) {
    return sortExtractedBomByPos(prevRows);
  }

  const seenKeys = new Set<string>();
  for (const row of prevRows) {
    const key = normalizeCalloutPosKey(row.pos);
    if (key) seenKeys.add(key);
  }

  const additions: ExtractedBomDraft[] = [];
  const baseStamp = Date.now();
  spots.forEach((spot, idx) => {
    const posDisplay = spot.pos.trim();
    const key = normalizeCalloutPosKey(posDisplay);
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    additions.push({
      id: `bom_callout_${baseStamp}_${idx}_${key}`,
      selected: true,
      pos: posDisplay,
      partNumber: '',
      description: '',
      qty: '1',
      supersession: '-',
      note: '',
    });
  });

  if (additions.length === 0) return prevRows;
  return sortExtractedBomByPos([...prevRows, ...additions]);
}

function incrementSubgroupCode(
  currentCode: string,
  groupCode: string,
  fallbackIndex: number
): string {
  const m = currentCode.trim().match(/^(.*?)(\d+)$/);
  if (m) {
    const prefix = m[1];
    const numStr = m[2];
    const nextNum = parseInt(numStr, 10) + 1;
    return `${prefix}${String(nextNum).padStart(numStr.length, '0')}`;
  }
  return `${groupCode}-${String(fallbackIndex).padStart(2, '0')}`;
}

export const PdfPartbookExtractorModal: React.FC<PdfPartbookExtractorModalProps> = ({
  open,
  initialFocusMode = 'full',
  selectedGroupCode,
  selectedGroupTitle,
  existingAssemblies,
  activeAssembly,
  vehicles,
  selectedVehicleId,
  onClose,
  onSaveExtracted,
}) => {
  const [pdfSession, setPdfSession] = useState<LoadedPdfSession | null>(null);
  const [pdfFileName, setPdfFileName] = useState<string>('');
  const [pdfFileSizeMb, setPdfFileSizeMb] = useState<string>('');
  const [loadingPdf, setLoadingPdf] = useState<boolean>(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfRenderedKey, setPdfRenderedKey] = useState<string>('');

  const [imageMode, setImageMode] = useState<{
    id: number;
    fileName: string;
    blob: Blob;
    width?: number;
    height?: number;
  } | null>(null);
  const [imageRenderedId, setImageRenderedId] = useState<number>(0);

  const [ocrRunning, setOcrRunning] = useState<boolean>(false);
  const [ocrProgressPct, setOcrProgressPct] = useState<number>(0);
  const [ocrStatusText, setOcrStatusText] = useState<string>('');
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [ocrUsed, setOcrUsed] = useState<boolean>(false);

  const [pageNumber, setPageNumber] = useState<number>(1);
  const [pageInput, setPageInput] = useState<string>('1');
  const [renderScale, setRenderScale] = useState<number>(() =>
    typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0)
      ? 1.8
      : 2.0
  );
  const [renderingPage, setRenderingPage] = useState<boolean>(false);

  const [bookmarksOpen, setBookmarksOpen] = useState<boolean>(false);
  const [bookmarkQuery, setBookmarkQuery] = useState<string>('');

  const [cropRect, setCropRect] = useState<NormalizedCropRect>(DEFAULT_CROP);
  const [cropSnapshotUrl, setCropSnapshotUrl] = useState<string>('');
  const [croppedPreviewUrl, setCroppedPreviewUrl] = useState<string>('');
  const [renderedVectorCropKey, setRenderedVectorCropKey] = useState<string>('');
  const [extractingVector, setExtractingVector] = useState<boolean>(false);
  const [renderProgress, setRenderProgress] = useState<{ pct: number; label: string } | null>(
    null
  );
  const [scanningPinsOcr, setScanningPinsOcr] = useState<boolean>(false);
  const [pinScanProgress, setPinScanProgress] = useState<{ pct: number; label: string } | null>(
    null
  );
  const [estimatedImportInfo, setEstimatedImportInfo] = useState<{
    cropKey: string;
    estimatedBytes: number;
    kind: 'native_vector' | 'raster_image';
  } | null>(null);
  const [showAdvancedPdfOpts, setShowAdvancedPdfOpts] = useState<boolean>(false);
  const [extractionMeta, setExtractionMeta] = useState<{
    format: 'svg' | 'image';
    vectorPathCount?: number;
    textCount?: number;
    note?: string;
  } | null>(null);
  const [dragState, setDragState] = useState<{
    mode: 'draw' | 'move';
    startX: number;
    startY: number;
    origCrop: NormalizedCropRect;
    moved?: boolean;
  } | null>(null);

  const [autoPinCallouts, setAutoPinCallouts] = useState<boolean>(true);
  const [detectedHotspots, setDetectedHotspots] = useState<PartCalloutHotspot[]>([]);
  const [scannedPinsSignature, setScannedPinsSignature] = useState<string>('');
  const [pinSizeScale, setPinSizeScale] = useState<number>(1.0);
  const [pinStyle, setPinStyle] = useState<'solid' | 'ring'>('solid');
  const [cropBoxWidthPx, setCropBoxWidthPx] = useState<number>(0);

  const [rawText, setRawText] = useState<string>('');
  const [bomRows, setBomRows] = useState<ExtractedBomDraft[]>([]);
  const [rightTab, setRightTab] = useState<'bom' | 'raw'>('bom');
  const [textExtractionDiag, setTextExtractionDiag] = useState<{
    totalPageTextItems: number;
    matchedCropTextItems: number;
    rawLineCount: number;
    error?: string;
  } | null>(null);

  const [extractMode, setExtractMode] = useState<'diagram_and_bom' | 'bom_text_only'>(
    initialFocusMode === 'bom_only' ? 'bom_text_only' : 'diagram_and_bom'
  );
  const [textCropScope, setTextCropScope] = useState<'crop' | 'full_page'>('full_page');
  const [targetMode, setTargetMode] = useState<'create' | 'update_active'>('create');
  const [bomMergeMode, setBomMergeMode] = useState<'replace' | 'append' | 'diagram_only'>('replace');
  const [subgroupCode, setSubgroupCode] = useState<string>('');
  const [assemblyTitle, setAssemblyTitle] = useState<string>('');
  const [diagramCaption, setDiagramCaption] = useState<string>('');
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [saving, setSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [advanceBanner, setAdvanceBanner] = useState<string | null>(null);
  const [copiedToast, setCopiedToast] = useState<'none' | 'all_text' | 'part_numbers'>('none');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const cropBoxRef = useRef<HTMLDivElement | null>(null);
  const activeRenderTaskRef = useRef<RenderTask | null>(null);
  const pdfSessionRef = useRef<LoadedPdfSession | null>(null);
  pdfSessionRef.current = pdfSession;
  const saveAbortRef = useRef<boolean>(false);
  const autoOcrAttemptedKeyRef = useRef<string>('');
  const previewRequestIdRef = useRef<number>(0);
  const bomRowsRef = useRef<ExtractedBomDraft[]>([]);
  bomRowsRef.current = bomRows;
  const extractModeRef = useRef(extractMode);
  extractModeRef.current = extractMode;
  const targetModeRef = useRef(targetMode);
  targetModeRef.current = targetMode;
  const runOcrScanRef = useRef<
    (options?: {
      cropOverride?: NormalizedCropRect | null;
      preserveExistingIfEmpty?: boolean;
    }) => Promise<void>
  >(async () => {});

  const hasVisualSource = Boolean(pdfSession || imageMode);
  const currentCropKey = useMemo(() => {
    const rKey = `${cropRect.x.toFixed(4)}_${cropRect.y.toFixed(4)}_${cropRect.w.toFixed(4)}_${cropRect.h.toFixed(4)}`;
    if (pdfSession) return `pdf_${pdfFileName}_${pageNumber}_${rKey}`;
    if (imageMode) return `img_${imageMode.id}_${rKey}`;
    return '';
  }, [pdfSession, pdfFileName, pageNumber, imageMode, cropRect]);
  const hasRenderedCurrentVector = Boolean(
    croppedPreviewUrl && currentCropKey && renderedVectorCropKey === currentCropKey
  );

  useEffect(() => {
    const el = cropBoxRef.current;
    if (!el || !open) return;
    setCropBoxWidthPx(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setCropBoxWidthPx(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, pdfSession, imageRenderedId, renderingPage, cropRect]);

  // Cleanup temporary canvas RAM, previews, and Tesseract worker when closed,
  // while keeping loaded PDF session and current page so user doesn't have to re-select PDF/page.
  useEffect(() => {
    if (!open) {
      saveAbortRef.current = true;
      autoOcrAttemptedKeyRef.current = '';
      if (activeRenderTaskRef.current) {
        try {
          activeRenderTaskRef.current.cancel();
        } catch {
          // Ignore
        }
        activeRenderTaskRef.current = null;
      }
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      setImageMode(null);
      setImageRenderedId(0);
      setPdfRenderedKey('');
      setCropSnapshotUrl('');
      setCroppedPreviewUrl('');
      setRenderedVectorCropKey('');
      setRenderProgress(null);
      setExtractionMeta(null);
      setEstimatedImportInfo(null);
      setPinScanProgress(null);
      setDetectedHotspots([]);
      setScannedPinsSignature('');
      setRawText('');
      setBomRows([]);
      setTextExtractionDiag(null);
      setOcrUsed(false);
      setOcrError(null);
      setSaveError(null);
      setAdvanceBanner(null);
      void terminateOcrWorker();
    } else {
      saveAbortRef.current = false;
    }
  }, [open]);

  useEffect(() => {
    return () => {
      saveAbortRef.current = true;
      if (pdfSessionRef.current) {
        pdfSessionRef.current.cleanup();
        pdfSessionRef.current = null;
      }
    };
  }, []);

  const wasOpenRef = useRef<boolean>(false);
  const prevTargetModeRef = useRef<'create' | 'update_active'>(targetMode);

  // Reset form defaults strictly on false -> true open transition
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    const isBomOnly = initialFocusMode === 'bom_only' && Boolean(activeAssembly);
    setSaveError(null);
    setOcrError(null);
    setAdvanceBanner(null);
    setExtractMode(isBomOnly ? 'bom_text_only' : 'diagram_and_bom');
    setTextCropScope('full_page');
    setCropRect(isBomOnly ? FULL_CROP : DEFAULT_CROP);
    if (isBomOnly && activeAssembly) {
      setTargetMode('update_active');
      prevTargetModeRef.current = 'update_active';
      setBomMergeMode('append');
      setSubgroupCode(activeAssembly.subgroupCode);
      setAssemblyTitle(activeAssembly.title);
      setDiagramCaption(activeAssembly.diagramCaption || '');
      setVehicleIds(activeAssembly.vehicleIds || []);
    } else {
      setTargetMode('create');
      prevTargetModeRef.current = 'create';
      setBomMergeMode('replace');
      setSubgroupCode(
        `${selectedGroupCode}-${String(existingAssemblies.length + 1).padStart(2, '0')}`
      );
      setAssemblyTitle('');
      setDiagramCaption('');
      setVehicleIds(selectedVehicleId !== 'all' ? [selectedVehicleId] : []);
    }
  }, [open, initialFocusMode, activeAssembly, selectedGroupCode, existingAssemblies.length, selectedVehicleId]);

  // Sync defaults when user toggles targetMode
  useEffect(() => {
    if (!open) return;
    if (prevTargetModeRef.current === targetMode) return;
    prevTargetModeRef.current = targetMode;

    if (targetMode === 'update_active' && activeAssembly) {
      setSubgroupCode(activeAssembly.subgroupCode);
      setAssemblyTitle(activeAssembly.title);
      setDiagramCaption(activeAssembly.diagramCaption || '');
      setVehicleIds(activeAssembly.vehicleIds || []);
    } else if (targetMode === 'create') {
      setSubgroupCode(
        `${selectedGroupCode}-${String(existingAssemblies.length + 1).padStart(2, '0')}`
      );
    }
  }, [open, targetMode, activeAssembly, selectedGroupCode, existingAssemblies.length]);

  const renderMaxVectorForCrop = useCallback(
    async (
      rect: NormalizedCropRect,
      targetPage: number,
      cropKey: string,
      onProgress?: (pct: number, label: string) => void
    ): Promise<string> => {
      const reqId = ++previewRequestIdRef.current;
      const canvas = canvasRef.current;
      if (imageMode) {
        if (!canvas || canvas.width < 10 || canvas.height < 10) {
          throw new Error('Gambar belum siap untuk di-crop dan disimpan.');
        }
        setExtractingVector(true);
        try {
          onProgress?.(40, 'Menyiapkan gambar resolusi tinggi...');
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          const imgUrl = cropCanvasRegionToDataUrl(canvas, rect, {
            maxOutputDim: 2200,
            targetMaxChars: 900_000,
          });
          if (previewRequestIdRef.current !== reqId) return imgUrl;
          setCroppedPreviewUrl(imgUrl);
          setRenderedVectorCropKey(cropKey);
          setExtractionMeta({
            format: 'image',
            vectorPathCount: 0,
            textCount: 0,
            note: 'Gambar diimpor langsung sebagai gambar resolusi tinggi (tanpa konversi vektor).',
          });
          onProgress?.(82, 'Gambar siap diimpor.');
          return imgUrl;
        } finally {
          if (previewRequestIdRef.current === reqId) {
            setExtractingVector(false);
          }
        }
      }

      if (!pdfSession) {
        throw new Error('Berkas PDF belum dimuat.');
      }
      setExtractingVector(true);
      try {
        const res = await extractPdfRegionToSvgDataUrl(
          pdfSession.pdfDoc,
          targetPage,
          rect,
          canvas,
          { maxSvgChars: 60_000_000, onProgress }
        );
        if (previewRequestIdRef.current !== reqId) return res.dataUrl;
        setCroppedPreviewUrl(res.dataUrl);
        setRenderedVectorCropKey(cropKey);
        setExtractionMeta({
          format: res.format,
          vectorPathCount: res.vectorPathCount,
          textCount: res.textCount,
          note: res.note,
        });
        return res.dataUrl;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal mengekstrak diagram PDF.';
        if (canvas && canvas.width >= 10 && canvas.height >= 10) {
          onProgress?.(70, 'Menyiapkan fallback gambar resolusi tinggi...');
          const imgUrl = cropCanvasRegionToDataUrl(canvas, rect, {
            maxOutputDim: 2200,
            targetMaxChars: 900_000,
          });
          if (previewRequestIdRef.current === reqId) {
            setCroppedPreviewUrl(imgUrl);
            setRenderedVectorCropKey(cropKey);
            setExtractionMeta({
              format: 'image',
              vectorPathCount: 0,
              textCount: 0,
              note: `${msg} Diimpor sebagai gambar resolusi tinggi.`,
            });
          }
          return imgUrl;
        }
        if (previewRequestIdRef.current === reqId) {
          setExtractionMeta({ format: 'image', note: msg });
        }
        throw err;
      } finally {
        if (previewRequestIdRef.current === reqId) {
          setExtractingVector(false);
        }
      }
    },
    [pdfSession, imageMode]
  );

  const handleManualVectorPreview = useCallback(async () => {
    if (!currentCropKey || extractingVector || saving) return;
    setSaveError(null);
    setRenderProgress({ pct: 10, label: 'Menyiapkan pratinjau hasil crop...' });
    try {
      await renderMaxVectorForCrop(cropRect, pageNumber, currentCropKey, (pct, label) => {
        setRenderProgress({ pct, label });
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Gagal merender pratinjau diagram.');
    } finally {
      setRenderProgress(null);
    }
  }, [currentCropKey, extractingVector, saving, renderMaxVectorForCrop, cropRect, pageNumber]);

  const runOcrScan = useCallback(
    async (options?: {
      cropOverride?: NormalizedCropRect | null;
      preserveExistingIfEmpty?: boolean;
    }) => {
      const canvas = canvasRef.current;
      if (!canvas || canvas.width < 10 || canvas.height < 10) return;

      const targetCrop =
        options && 'cropOverride' in options
          ? options.cropOverride
          : textCropScope === 'crop'
          ? cropRect
          : null;

      setOcrRunning(true);
      setOcrProgressPct(0);
      setOcrStatusText('Menyiapkan pemindai OCR...');
      setOcrError(null);

      try {
        const res = await runCanvasOcrAndParseBom(canvas, {
          crop: targetCrop,
          defaultGroupCode: selectedGroupCode,
          onProgress: (pct, rawStatus) => {
            setOcrProgressPct(pct);
            const s = (rawStatus || '').toLowerCase();
            if (s.includes('core')) {
              setOcrStatusText('Memuat mesin OCR...');
            } else if (s.includes('traineddata') || s.includes('language')) {
              setOcrStatusText('Memuat kamus karakter...');
            } else if (s.includes('recogniz')) {
              setOcrStatusText('Membaca tabel & Part Number...');
            } else {
              setOcrStatusText('Menyiapkan OCR...');
            }
          },
        });

        const shouldKeepExisting =
          bomRowsRef.current.length > 0 &&
          (res.bomRows.length === 0 ||
            (Boolean(options?.preserveExistingIfEmpty) &&
              res.bomRows.length <= bomRowsRef.current.length));

        if (!shouldKeepExisting) {
          setRawText(res.rawText);
          setBomRows(res.bomRows);
          setOcrUsed(true);
          setTextExtractionDiag({
            totalPageTextItems: res.rawLineCount,
            matchedCropTextItems: res.rawLineCount,
            rawLineCount: res.rawLineCount,
          });
          if (res.suggestedSubgroup && targetMode === 'create' && extractMode === 'diagram_and_bom') {
            setSubgroupCode(res.suggestedSubgroup);
          }
          if (res.suggestedTitle && (targetMode === 'create' || !assemblyTitle.trim())) {
            setAssemblyTitle(res.suggestedTitle);
          }
        }

        // Trigger full multi-pass Auto-Pin callout scan automatically when target positions exist
        const activeRows = shouldKeepExisting ? bomRowsRef.current : res.bomRows;
        const isDiagramOnlyTarget =
          targetModeRef.current === 'update_active' && bomMergeMode === 'diagram_only';
        const pinPositions = isDiagramOnlyTarget
          ? (activeAssembly?.bom || []).map((b) => b.pos).filter(Boolean)
          : activeRows.filter((r) => r.selected && r.pos.trim()).map((r) => r.pos.trim());

        if (extractModeRef.current !== 'bom_text_only' && autoPinCallouts && pinPositions.length > 0) {
          setOcrStatusText('Mendeteksi semua pin Callout pada diagram...');
          setScanningPinsOcr(true);
          setPinScanProgress({ pct: 20, label: 'Memindai semua pin Callout...' });
          try {
            let discoveredSpots: PartCalloutHotspot[] = [];
            if (pdfSessionRef.current) {
              discoveredSpots = await extractPdfCalloutHotspots(
                pdfSessionRef.current.pdfDoc,
                pageNumber,
                cropRect,
                pinPositions,
                {
                  allowOcrFallback: true,
                  discoverNumericCallouts: false,
                  forceOcrFallback: true,
                  fallbackCanvas: canvas,
                  onProgress: (pct, label) => {
                    setPinScanProgress({ pct, label });
                  },
                }
              );
            } else if (imageMode) {
              discoveredSpots = await extractCanvasCalloutHotspots(
                canvas,
                cropRect,
                pinPositions,
                {
                  discoverNumericCallouts: false,
                  forceFullZoomScan: true,
                  onProgress: (pct, label) => {
                    setPinScanProgress({ pct, label });
                  },
                }
              );
            }
            setDetectedHotspots(discoveredSpots);
            setScannedPinsSignature(`${currentCropKey}|${pinPositions.join(',')}`);
          } catch {
            // Non-fatal pin OCR failure
          } finally {
            setPinScanProgress(null);
            setScanningPinsOcr(false);
          }
        }
      } catch (err) {
        setOcrError(
          err instanceof Error
            ? err.message
            : 'Gagal memindai OCR gambar. Coba perbesar area atau tempel teks tabel.'
        );
      } finally {
        setOcrRunning(false);
        setOcrProgressPct(0);
        setOcrStatusText('');
      }
    },
    [
      textCropScope,
      cropRect,
      selectedGroupCode,
      targetMode,
      extractMode,
      assemblyTitle,
      bomMergeMode,
      activeAssembly,
      autoPinCallouts,
      pageNumber,
      imageMode,
      currentCropKey,
    ]
  );
  runOcrScanRef.current = runOcrScan;

  const loadImageBlob = useCallback(
    (blob: Blob, fileName: string) => {
      const id = Date.now();
      autoOcrAttemptedKeyRef.current = '';
      setPdfSession(null);
      setPdfFileName('');
      setPdfFileSizeMb('');
      setPdfError(null);
      setPdfRenderedKey('');
      setBookmarksOpen(false);
      setOcrError(null);
      setOcrUsed(false);
      setCropSnapshotUrl('');
      setCroppedPreviewUrl('');
      setRenderedVectorCropKey('');
      setRenderProgress(null);
      setExtractionMeta(null);
      setDetectedHotspots([]);
      setRawText('');
      setBomRows([]);
      setTextExtractionDiag(null);
      setTextCropScope('full_page');
      setCropRect(extractMode === 'bom_text_only' ? FULL_CROP : DEFAULT_CROP);
      setRightTab('bom');
      setImageRenderedId(0);
      setImageMode({ id, fileName, blob });
    },
    [extractMode]
  );

  // Render PDF page whenever session, pageNumber, or renderScale changes
  useEffect(() => {
    if (!open || !pdfSession || !canvasRef.current) return;
    let cancelled = false;

    const run = async () => {
      setRenderingPage(true);
      setPdfError(null);
      setPdfRenderedKey('');
      try {
        await renderPdfPageToCanvas(
          pdfSession.pdfDoc,
          pageNumber,
          canvasRef.current!,
          renderScale,
          activeRenderTaskRef
        );
        if (cancelled) return;
        setPdfRenderedKey(`${pageNumber}_${renderScale}`);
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

  // Render uploaded / pasted image blob onto canvas
  useEffect(() => {
    if (!open || !imageMode || !canvasRef.current) return;
    let cancelled = false;

    const run = async () => {
      setRenderingPage(true);
      setPdfError(null);
      try {
        const dims = await renderImageBlobToCanvas(imageMode.blob, canvasRef.current!);
        if (cancelled) return;
        setImageMode((prev) =>
          prev && prev.id === imageMode.id ? { ...prev, width: dims.width, height: dims.height } : prev
        );
        setImageRenderedId(imageMode.id);
      } catch (err) {
        if (cancelled) return;
        setOcrError(
          err instanceof Error
            ? err.message
            : 'Gagal memuat gambar dari Pratinjau atau galeri perangkat.'
        );
      } finally {
        if (!cancelled) setRenderingPage(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [open, imageMode?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-run OCR whenever an image finishes rendering or its crop scope changes
  useEffect(() => {
    if (!open || !imageMode || imageRenderedId !== imageMode.id || renderingPage || dragState || ocrRunning) {
      return;
    }
    const scopeKey =
      textCropScope === 'crop'
        ? `${cropRect.x.toFixed(3)}_${cropRect.y.toFixed(3)}_${cropRect.w.toFixed(3)}_${cropRect.h.toFixed(3)}`
        : 'full';
    const attemptKey = `img_${imageMode.id}_${scopeKey}`;
    if (autoOcrAttemptedKeyRef.current === attemptKey) return;
    autoOcrAttemptedKeyRef.current = attemptKey;
    void runOcrScanRef.current({ cropOverride: textCropScope === 'crop' ? cropRect : null });
  }, [open, imageMode, imageRenderedId, renderingPage, dragState, ocrRunning, textCropScope, cropRect]);

  // Extract PDF text layer and automatically fall back to offline OCR when page table is an image
  useEffect(() => {
    if (!open || !pdfSession || renderingPage || dragState) return;
    const expectedRenderKey = `${pageNumber}_${renderScale}`;
    if (pdfRenderedKey !== expectedRenderKey) return;

    let cancelled = false;
    const scopeKey =
      textCropScope === 'crop'
        ? `${cropRect.x.toFixed(3)}_${cropRect.y.toFixed(3)}_${cropRect.w.toFixed(3)}_${cropRect.h.toFixed(3)}`
        : 'full';
    const attemptKey = `pdf_${pageNumber}_${scopeKey}`;

    void extractPdfPageTextAndBom(
      pdfSession.pdfDoc,
      pageNumber,
      selectedGroupCode,
      textCropScope === 'crop' ? cropRect : null
    )
      .then((extracted) => {
        if (cancelled) return;
        setRawText(extracted.rawText);
        setBomRows(extracted.bomRows);
        setOcrUsed(false);
        setTextExtractionDiag({
          totalPageTextItems: extracted.totalPageTextItems,
          matchedCropTextItems: extracted.matchedCropTextItems,
          rawLineCount: extracted.rawLineCount,
        });

        if (extractModeRef.current === 'diagram_and_bom' && targetModeRef.current === 'create') {
          if (extracted.suggestedSubgroup) {
            setSubgroupCode(extracted.suggestedSubgroup);
          }
          if (extracted.suggestedTitle) {
            setAssemblyTitle(extracted.suggestedTitle);
          }
        }

        // If the page table is an embedded image (only header/footer are real PDF text),
        // text layer yields <= 2 BOM rows — automatically run offline OCR on the rendered page.
        const looksLikeImageTablePage = extracted.bomRows.length <= 2;

        if (looksLikeImageTablePage && autoOcrAttemptedKeyRef.current !== attemptKey) {
          autoOcrAttemptedKeyRef.current = attemptKey;
          void runOcrScanRef.current({
            cropOverride: textCropScope === 'crop' ? cropRect : null,
            preserveExistingIfEmpty: extracted.bomRows.length > 0,
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setTextExtractionDiag({
          totalPageTextItems: 0,
          matchedCropTextItems: 0,
          rawLineCount: 0,
          error: err instanceof Error ? err.message : 'Gagal membaca lapisan teks PDF.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    pdfSession,
    pdfRenderedKey,
    pageNumber,
    renderScale,
    renderingPage,
    dragState,
    cropRect,
    textCropScope,
    selectedGroupCode,
  ]);

  // Generate lightweight crop snapshot (~2ms) when crop settles; defer heavy max vector render until Tambahkan
  useEffect(() => {
    const readyPdf = Boolean(pdfSession && pdfRenderedKey === `${pageNumber}_${renderScale}`);
    const readyImage = Boolean(imageMode && imageRenderedId === imageMode.id);
    if ((!readyPdf && !readyImage) || renderingPage || dragState || extractMode === 'bom_text_only') {
      return;
    }
    if (canvasRef.current) {
      setCropSnapshotUrl(createFastCropSnapshotUrl(canvasRef.current, cropRect));
    }
  }, [
    cropRect,
    pageNumber,
    renderScale,
    pdfSession,
    pdfRenderedKey,
    imageMode,
    imageRenderedId,
    renderingPage,
    dragState,
    extractMode,
  ]);

  // Estimate final imported KB/MB size asynchronously once crop selection settles
  useEffect(() => {
    const readyPdf = Boolean(pdfSession && pdfRenderedKey === `${pageNumber}_${renderScale}`);
    const readyImage = Boolean(imageMode && imageRenderedId === imageMode.id);
    if (
      !open ||
      (!readyPdf && !readyImage) ||
      renderingPage ||
      dragState ||
      extractMode === 'bom_text_only' ||
      !currentCropKey
    ) {
      return;
    }

    let cancelled = false;
    if (readyPdf && pdfSession) {
      void estimatePdfRegionSvgSizeBytes(pdfSession.pdfDoc, pageNumber, cropRect).then((info) => {
        if (cancelled || !info) return;
        setEstimatedImportInfo({
          cropKey: currentCropKey,
          estimatedBytes: info.estimatedBytes,
          kind: info.kind,
        });
      });
    } else if (readyImage && imageMode) {
      const areaFrac = Math.max(0.08, Math.min(1, cropRect.w * cropRect.h));
      const estBytes = Math.max(
        60 * 1024,
        Math.min(900 * 1024, Math.round(imageMode.blob.size * areaFrac * 1.1))
      );
      setEstimatedImportInfo({
        cropKey: currentCropKey,
        estimatedBytes: estBytes,
        kind: 'raster_image',
      });
    }

    return () => {
      cancelled = true;
    };
  }, [
    open,
    pdfSession,
    pdfRenderedKey,
    pageNumber,
    renderScale,
    imageMode,
    imageRenderedId,
    renderingPage,
    dragState,
    extractMode,
    cropRect,
    currentCropKey,
  ]);

  const targetCalloutPositions = useMemo(() => {
    return targetMode === 'update_active' && bomMergeMode === 'diagram_only'
      ? (activeAssembly?.bom || []).map((b) => b.pos).filter(Boolean)
      : bomRows.filter((r) => r.selected && r.pos.trim()).map((r) => r.pos.trim());
  }, [targetMode, bomMergeMode, activeAssembly, bomRows]);

  const expectedPinSignature = useMemo(
    () => (currentCropKey ? `${currentCropKey}|${targetCalloutPositions.join(',')}` : ''),
    [currentCropKey, targetCalloutPositions]
  );

  const missingCalloutPositions = useMemo(() => {
    if (scannedPinsSignature !== expectedPinSignature || !expectedPinSignature) return [];
    const foundKeys = new Set(detectedHotspots.map((s) => normalizeCalloutPosKey(s.pos)));
    return targetCalloutPositions.filter((pos) => !foundKeys.has(normalizeCalloutPosKey(pos)));
  }, [scannedPinsSignature, expectedPinSignature, detectedHotspots, targetCalloutPositions]);

  const [pinCountText, setPinCountText] = useState<string>('0');
  useEffect(() => {
    setPinCountText(String(targetCalloutPositions.length));
  }, [targetCalloutPositions.length]);

  const applyTargetPinCount = useCallback(
    (rawTarget: number) => {
      if (targetModeRef.current === 'update_active' && bomMergeMode === 'diagram_only') return;
      const target = Math.max(0, Math.min(999, Math.round(rawTarget)));
      const prevRows = bomRowsRef.current;
      const currentActiveCount = prevRows.filter((r) => r.selected && r.pos.trim()).length;
      if (target === currentActiveCount) return;

      if (target > currentActiveCount) {
        const seenKeys = new Set<string>();
        let maxNum = 0;
        for (const row of prevRows) {
          const key = normalizeCalloutPosKey(row.pos);
          if (key) seenKeys.add(key);
          if (/^\d+$/.test(key)) {
            maxNum = Math.max(maxNum, parseInt(key, 10));
          }
        }
        const additions: ExtractedBomDraft[] = [];
        const need = target - currentActiveCount;
        let candidate = maxNum + 1;
        const stamp = Date.now();
        while (additions.length < need) {
          const key = String(candidate);
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            additions.push({
              id: `bom_pin_${stamp}_${additions.length}_${key}`,
              selected: true,
              pos: key,
              partNumber: '',
              description: '',
              qty: '1',
              supersession: '-',
              note: '',
            });
          }
          candidate += 1;
        }
        setBomRows([...prevRows, ...additions]);
      } else {
        let toRemove = currentActiveCount - target;
        const removedPosKeys = new Set<string>();
        const keptReverse: ExtractedBomDraft[] = [];
        for (let i = prevRows.length - 1; i >= 0; i -= 1) {
          const row = prevRows[i];
          const isEmptyPlaceholder = !row.partNumber.trim() && !row.description.trim();
          if (toRemove > 0 && row.selected && isEmptyPlaceholder) {
            toRemove -= 1;
            const k = normalizeCalloutPosKey(row.pos);
            if (k) removedPosKeys.add(k);
          } else {
            keptReverse.push(row);
          }
        }
        setBomRows(keptReverse.reverse());
        if (removedPosKeys.size > 0) {
          setDetectedHotspots((prev) =>
            prev.filter((spot) => !removedPosKeys.has(normalizeCalloutPosKey(spot.pos)))
          );
        }
      }
      setScannedPinsSignature('');
    },
    [bomMergeMode]
  );

  // Do not run Auto-Pin while dragging/selecting crop area; clear stale pins when crop or page changes.
  useEffect(() => {
    setDetectedHotspots([]);
    setScannedPinsSignature('');
  }, [currentCropKey, extractMode, autoPinCallouts]);

  const handleScanPinsWithOcr = useCallback(async () => {
    if (!hasVisualSource || scanningPinsOcr) return;
    const hasExplicitTargets = targetCalloutPositions.length > 0;
    const discoverFreely = !hasExplicitTargets;
    setScanningPinsOcr(true);
    setPinScanProgress({
      pct: 18,
      label: hasExplicitTargets
        ? `Memindai pin angka 1–${targetCalloutPositions.length} di diagram...`
        : 'Memindai semua angka Callout pada diagram...',
    });
    try {
      let spots: PartCalloutHotspot[] = [];
      if (pdfSession) {
        spots = await extractPdfCalloutHotspots(
          pdfSession.pdfDoc,
          pageNumber,
          cropRect,
          targetCalloutPositions,
          {
            allowOcrFallback: true,
            discoverNumericCallouts: discoverFreely,
            forceOcrFallback: true,
            fallbackCanvas: canvasRef.current,
            onProgress: (pct, label) => setPinScanProgress({ pct, label }),
          }
        );
      } else if (imageMode && canvasRef.current) {
        spots = await extractCanvasCalloutHotspots(
          canvasRef.current,
          cropRect,
          targetCalloutPositions,
          {
            discoverNumericCallouts: discoverFreely,
            forceFullZoomScan: true,
            onProgress: (pct, label) => setPinScanProgress({ pct, label }),
          }
        );
      }

      setDetectedHotspots(spots);
      const isDiagramOnlyTarget =
        targetModeRef.current === 'update_active' && bomMergeMode === 'diagram_only';
      if (discoverFreely && !isDiagramOnlyTarget && extractModeRef.current !== 'bom_text_only') {
        const mergedRows = mergeDiscoveredHotspotsIntoBom(bomRowsRef.current, spots);
        setBomRows(mergedRows);
        const nextPositions = mergedRows
          .filter((r) => r.selected && r.pos.trim())
          .map((r) => r.pos.trim());
        setScannedPinsSignature(
          currentCropKey ? `${currentCropKey}|${nextPositions.join(',')}` : ''
        );
      } else {
        setScannedPinsSignature(expectedPinSignature);
      }
    } catch {
      // Non-fatal
    } finally {
      setPinScanProgress(null);
      setScanningPinsOcr(false);
    }
  }, [
    hasVisualSource,
    targetCalloutPositions,
    scanningPinsOcr,
    pdfSession,
    imageMode,
    pageNumber,
    cropRect,
    bomMergeMode,
    currentCropKey,
    expectedPinSignature,
  ]);

  const applyClipboardData = useCallback(
    (data: DataTransfer | null): boolean => {
      if (!data) return false;
      const items = Array.from(data.items || []);
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            loadImageBlob(blob, 'Salinan Halaman Pratinjau.png');
            return true;
          }
        }
      }
      const files = Array.from(data.files || []);
      const imgFile = files.find((f) => f.type.startsWith('image/'));
      if (imgFile) {
        loadImageBlob(imgFile, imgFile.name || 'Salinan Halaman Pratinjau.png');
        return true;
      }
      return false;
    },
    [loadImageBlob]
  );

  // Global paste listener so Cmd+V or iOS Paste shortcut works anywhere in the modal
  useEffect(() => {
    if (!open) return;
    const onWindowPaste = (e: ClipboardEvent) => {
      if (applyClipboardData(e.clipboardData)) {
        e.preventDefault();
        return;
      }
      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea') {
        return;
      }
      const txt = e.clipboardData?.getData('text/plain') || '';
      if (txt.trim()) {
        e.preventDefault();
        setRawText(txt);
        const parsed = parsePartbookLinesToBom(txt, selectedGroupCode);
        const lineCount = txt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).length;
        setBomRows(parsed.bomRows);
        setTextExtractionDiag({
          totalPageTextItems: lineCount,
          matchedCropTextItems: lineCount,
          rawLineCount: lineCount,
        });
        if (parsed.suggestedTitle && !assemblyTitle.trim()) {
          setAssemblyTitle(parsed.suggestedTitle);
        }
        setRightTab(parsed.bomRows.length > 0 ? 'bom' : 'raw');
      }
    };
    window.addEventListener('paste', onWindowPaste);
    return () => window.removeEventListener('paste', onWindowPaste);
  }, [open, applyClipboardData, selectedGroupCode, assemblyTitle]);

  const handlePasteClipboardAny = useCallback(async () => {
    setOcrError(null);
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            loadImageBlob(blob, 'Salinan Halaman Pratinjau.png');
            return;
          }
        }
        for (const item of items) {
          if (item.types.includes('text/plain')) {
            const txtBlob = await item.getType('text/plain');
            const clip = await txtBlob.text();
            if (clip.trim()) {
              setRawText(clip);
              const parsed = parsePartbookLinesToBom(clip, selectedGroupCode);
              const lineCount = clip.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).length;
              setBomRows(parsed.bomRows);
              setTextExtractionDiag({
                totalPageTextItems: lineCount,
                matchedCropTextItems: lineCount,
                rawLineCount: lineCount,
              });
              if (parsed.suggestedTitle && !assemblyTitle.trim()) {
                setAssemblyTitle(parsed.suggestedTitle);
              }
              setRightTab(parsed.bomRows.length > 0 ? 'bom' : 'raw');
              return;
            }
          }
        }
      } catch {
        // Fallback to readText or guide user to tap-to-paste field
      }
    }

    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        const clip = await navigator.clipboard.readText();
        if (clip && clip.trim()) {
          setRawText(clip);
          const parsed = parsePartbookLinesToBom(clip, selectedGroupCode);
          const lineCount = clip.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).length;
          setBomRows(parsed.bomRows);
          setTextExtractionDiag({
            totalPageTextItems: lineCount,
            matchedCropTextItems: lineCount,
            rawLineCount: lineCount,
          });
          setRightTab(parsed.bomRows.length > 0 ? 'bom' : 'raw');
          return;
        }
      } catch {
        // Clipboard permission denied on iOS/browser button click
      }
    }

    setOcrError(
      'Browser membatasi akses clipboard otomatis. Ketuk kotak "Ketuk di sini → Tempel Gambar", lalu pilih Tempel (Paste), atau gunakan tombol "Pilih Gambar / Screenshot".'
    );
  }, [loadImageBlob, selectedGroupCode, assemblyTitle]);

  const handleSelectImageFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    loadImageBlob(file, file.name || 'Halaman Partbook.png');
    e.target.value = '';
  };

  const handleSelectPdfFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoadingPdf(true);
    setPdfError(null);
    setOcrError(null);
    setOcrUsed(false);
    setCropSnapshotUrl('');
    setCroppedPreviewUrl('');
    setRenderedVectorCropKey('');
    setRenderProgress(null);
    setImageMode(null);
    setImageRenderedId(0);
    setPdfRenderedKey('');
    autoOcrAttemptedKeyRef.current = '';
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
      setTextCropScope('full_page');
      setCropRect(extractMode === 'bom_text_only' ? FULL_CROP : DEFAULT_CROP);
      setBookmarksOpen(session.bookmarks.length > 0);
    } catch (err) {
      setPdfError(
        err instanceof Error
          ? err.message
          : 'Gagal membuka file PDF. Pastikan berkas PDF valid.'
      );
    } finally {
      setLoadingPdf(false);
      e.target.value = '';
    }
  };

  const goToPage = (target: number) => {
    if (!pdfSession) return;
    const clamped = clamp(Math.round(target), 1, pdfSession.numPages);
    setPageNumber(clamped);
    setPageInput(String(clamped));
  };

  const handlePageJumpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseInt(pageInput, 10);
    if (!Number.isNaN(num)) {
      goToPage(num);
    }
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
    if (!hasVisualSource || renderingPage) return;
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
      const nextX = clamp(dragState.origCrop.x + dx, 0, 1 - dragState.origCrop.w);
      const nextY = clamp(dragState.origCrop.y + dy, 0, 1 - dragState.origCrop.h);
      setCropRect({ ...dragState.origCrop, x: nextX, y: nextY });
    } else {
      const x1 = Math.min(dragState.startX, pt.x);
      const y1 = Math.min(dragState.startY, pt.y);
      const x2 = Math.max(dragState.startX, pt.x);
      const y2 = Math.max(dragState.startY, pt.y);
      if (x2 - x1 > 0.08 && y2 - y1 > 0.06) {
        if (!dragState.moved) {
          setDragState((prev) => (prev ? { ...prev, moved: true } : prev));
        }
        setCropRect({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
      }
    }
  };

  const handlePointerUp = () => {
    if (!dragState) return;
    if (isBomOnlyMode && dragState.mode === 'draw' && dragState.moved) {
      setTextCropScope('crop');
    }
    setDragState(null);
  };

  const handleReparseRawText = () => {
    const parsed = parsePartbookLinesToBom(rawText, selectedGroupCode);
    const lineCount = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).length;
    setBomRows(parsed.bomRows);
    setTextExtractionDiag((prev) => ({
      totalPageTextItems: prev?.totalPageTextItems ?? lineCount,
      matchedCropTextItems: prev?.matchedCropTextItems ?? lineCount,
      rawLineCount: lineCount,
    }));
    if (!assemblyTitle.trim() && parsed.suggestedTitle) {
      setAssemblyTitle(parsed.suggestedTitle);
    }
    setRightTab('bom');
  };

  const handleCopyRecognizedText = async (mode: 'all_text' | 'part_numbers') => {
    const textToCopy =
      mode === 'part_numbers'
        ? bomRows
            .filter((r) => r.selected && r.partNumber.trim())
            .map((r) => [r.pos, r.partNumber, r.description, r.qty, r.note].filter(Boolean).join('\t'))
            .join('\n')
        : rawText.trim();
    if (!textToCopy) return;

    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(textToCopy);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = textToCopy;
        ta.setAttribute('readonly', 'true');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setCopiedToast(mode);
      window.setTimeout(() => {
        setCopiedToast((prev) => (prev === mode ? 'none' : prev));
      }, 2200);
    } else {
      setRightTab('raw');
    }
  };

  const filteredBookmarks = useMemo(() => {
    if (!pdfSession?.bookmarks.length) return [];
    const q = bookmarkQuery.trim().toLowerCase();
    if (!q) return pdfSession.bookmarks;
    return pdfSession.bookmarks.filter(
      (b) => b.title.toLowerCase().includes(q) || String(b.pageNumber).includes(q)
    );
  }, [pdfSession, bookmarkQuery]);

  const selectedBomCount = useMemo(
    () =>
      bomRows.filter(
        (r) => r.selected && (r.partNumber.trim() || r.description.trim())
      ).length,
    [bomRows]
  );

  const renderedImportBytes = useMemo(() => {
    if (!hasRenderedCurrentVector || !croppedPreviewUrl) return 0;
    return croppedPreviewUrl.length;
  }, [hasRenderedCurrentVector, croppedPreviewUrl]);

  const activeEstimatedImport = useMemo(() => {
    if (!estimatedImportInfo || estimatedImportInfo.cropKey !== currentCropKey) return null;
    return estimatedImportInfo;
  }, [estimatedImportInfo, currentCropKey]);

  const isBomOnlyMode = extractMode === 'bom_text_only' && Boolean(activeAssembly);

  const projectedGroupBytes = useMemo(() => {
    const base = estimateSectionPayloadBytes(existingAssemblies);
    const addedImageBytes = isBomOnlyMode
      ? 0
      : hasRenderedCurrentVector
      ? renderedImportBytes
      : activeEstimatedImport?.estimatedBytes ?? 0;
    const addedBomBytes = selectedBomCount * 160;
    return base + addedImageBytes + addedBomBytes;
  }, [
    existingAssemblies,
    renderedImportBytes,
    hasRenderedCurrentVector,
    activeEstimatedImport,
    selectedBomCount,
    isBomOnlyMode,
  ]);

  const projectedPct = Math.min(
    100,
    Math.round((projectedGroupBytes / LOCAL_SECTION_SAFE_BYTE_LIMIT) * 100)
  );

  const handleSave = async (advanceToNextPage = false) => {
    let workingRows = bomRows;

    if (isBomOnlyMode) {
      const filledBomCount = workingRows.filter(
        (r) => r.selected && (r.partNumber.trim() || r.description.trim())
      ).length;
      if (filledBomCount === 0) {
        setSaveError('Belum ada baris Part Number terpilih untuk dimasukkan ke tabel BOM.');
        return;
      }
    } else {
      if (!hasVisualSource || renderingPage) {
        setSaveError('Pilih halaman PDF / gambar dan tunggu halaman selesai dimuat.');
        return;
      }
      if (!assemblyTitle.trim()) {
        setSaveError('Nama Rakitan wajib diisi sebelum disimpan.');
        return;
      }
    }

    saveAbortRef.current = false;
    setSaving(true);
    setSaveError(null);
    setAdvanceBanner(null);
    try {
      let finalDiagramUrl = isBomOnlyMode ? activeAssembly?.diagramUrl || '' : croppedPreviewUrl;
      let finalHotspots = detectedHotspots;

      if (!isBomOnlyMode) {
        if (!hasRenderedCurrentVector || !finalDiagramUrl) {
          setRenderProgress({
            pct: 8,
            label: imageMode
              ? 'Menyiapkan gambar area crop...'
              : 'Menyiapkan area crop PDF...',
          });
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          finalDiagramUrl = await renderMaxVectorForCrop(
            cropRect,
            pageNumber,
            currentCropKey,
            (pct, label) => {
              if (!saveAbortRef.current) {
                setRenderProgress({ pct, label });
              }
            }
          );
          if (saveAbortRef.current) return;
        }

        if (
          autoPinCallouts &&
          targetCalloutPositions.length > 0 &&
          scannedPinsSignature !== expectedPinSignature
        ) {
          setRenderProgress({
            pct: 86,
            label: `Mendeteksi pin Callout (${targetCalloutPositions.length} target) pada diagram...`,
          });
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          if (pdfSession) {
            finalHotspots = await extractPdfCalloutHotspots(
              pdfSession.pdfDoc,
              pageNumber,
              cropRect,
              targetCalloutPositions,
              {
                allowOcrFallback: true,
                discoverNumericCallouts: false,
                forceOcrFallback: Boolean(
                  ocrUsed || activeEstimatedImport?.kind === 'raster_image'
                ),
                fallbackCanvas: canvasRef.current,
                onProgress: (pct, label) => {
                  if (!saveAbortRef.current) {
                    setRenderProgress({ pct, label });
                  }
                },
              }
            );
          } else if (imageMode && canvasRef.current) {
            finalHotspots = await extractCanvasCalloutHotspots(
              canvasRef.current,
              cropRect,
              targetCalloutPositions,
              {
                discoverNumericCallouts: false,
                forceFullZoomScan: true,
                onProgress: (pct, label) => {
                  if (!saveAbortRef.current) {
                    setRenderProgress({ pct, label });
                  }
                },
              }
            );
          }

          setDetectedHotspots(finalHotspots);
          setScannedPinsSignature(expectedPinSignature);
        }
        if (saveAbortRef.current) return;
        setRenderProgress({
          pct: 95,
          label: 'Menyimpan diagram vektor & daftar part ke iPad...',
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }

      const bomItems: PartBomItem[] = sortExtractedBomByPos(
        workingRows.filter((r) => r.selected && (r.partNumber.trim() || r.description.trim()))
      ).map((r, i) => ({
        id: `bom_pdf_${Date.now()}_${i}`,
        pos: r.pos.trim() || String(i + 1),
        partNumber: r.partNumber.trim().toUpperCase(),
        description: r.description.trim(),
        qty: r.qty.trim() || '1',
        supersession: r.supersession.trim() || '-',
        note: r.note.trim(),
      }));

      const savedSubgroup =
        subgroupCode.trim() ||
        `${selectedGroupCode}-${String(existingAssemblies.length + 1).padStart(2, '0')}`;

      await onSaveExtracted({
        targetMode: isBomOnlyMode ? 'update_active' : targetMode,
        bomMergeMode: isBomOnlyMode ? (bomMergeMode === 'replace' ? 'replace' : 'append') : bomMergeMode,
        preserveDiagram: isBomOnlyMode,
        subgroupCode: savedSubgroup,
        title: assemblyTitle.trim() || activeAssembly?.title || '',
        diagramCaption: diagramCaption.trim(),
        diagramUrl: finalDiagramUrl,
        vehicleIds,
        bomItems,
        hotspots:
          !isBomOnlyMode && autoPinCallouts
            ? finalHotspots.map((spot) => ({
                ...spot,
                sizePercent:
                  Math.round(clamp((spot.sizePercent ?? 1.8) * pinSizeScale, 0.8, 6.0) * 100) / 100,
              }))
            : [],
        pinStyle,
      });

      if (!saveAbortRef.current) {
        if (advanceToNextPage === true && pdfSession && pageNumber < pdfSession.numPages) {
          const nextPage = pageNumber + 1;
          autoOcrAttemptedKeyRef.current = '';
          setAssemblyTitle('');
          setDiagramCaption('');
          setRawText('');
          setBomRows([]);
          setTextExtractionDiag(null);
          setDetectedHotspots([]);
          setScannedPinsSignature('');
          setCropSnapshotUrl('');
          setCroppedPreviewUrl('');
          setRenderedVectorCropKey('');
          setEstimatedImportInfo(null);
          setExtractionMeta(null);
          setOcrUsed(false);
          setOcrError(null);
          setSaveError(null);
          setSubgroupCode(
            incrementSubgroupCode(savedSubgroup, selectedGroupCode, existingAssemblies.length + 2)
          );
          setAdvanceBanner(`Tersimpan (${savedSubgroup}). Lanjut ke halaman ${nextPage}...`);
          goToPage(nextPage);
        } else {
          onClose();
        }
      }
    } catch (err) {
      if (!saveAbortRef.current) {
        setSaveError(
          err instanceof Error ? err.message : 'Gagal menyimpan hasil ekstrak PDF ke Partbook.'
        );
      }
    } finally {
      setRenderProgress(null);
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/65 flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-6xl max-h-[94vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Top Modal Header */}
        <div className="px-4 py-3 bg-[#041E42] text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold truncate">
              {isBomOnlyMode
                ? `Ekstrak Daftar Part Number (BOM) dari PDF — ${activeAssembly?.subgroupCode}`
                : 'Ekstrak Diagram & BOM dari PDF Partbook'}
            </h3>
            <p className="text-[11px] text-slate-300 truncate">
              {isBomOnlyMode
                ? `Target: ${activeAssembly?.title} (gambar diagram & pin yang sudah ada tetap aman)`
                : `Target Grup ${selectedGroupCode} · ${selectedGroupTitle} (diproses lokal di perangkat, aman untuk PDF besar)`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handlePasteClipboardAny}
              title="Tempel gambar halaman yang disalin dari aplikasi Pratinjau iPad"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#0070D2] hover:bg-[#005BB0] text-white rounded-md text-xs font-bold cursor-pointer whitespace-nowrap min-h-[36px]"
            >
              <Clipboard className="w-3.5 h-3.5" />
              <span>Tempel Gambar</span>
            </button>
            <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white/15 hover:bg-white/25 text-white border border-white/25 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap min-h-[36px]">
              <ImageIcon className="w-3.5 h-3.5" />
              <span>Gambar / Foto</span>
              <input
                type="file"
                accept="image/*"
                onChange={handleSelectImageFile}
                className="hidden"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white text-[#041E42] hover:bg-slate-100 rounded-md text-xs font-bold cursor-pointer whitespace-nowrap min-h-[36px]">
              <Upload className="w-3.5 h-3.5" />
              <span>{loadingPdf ? 'Membuka PDF...' : pdfSession ? 'Ganti PDF' : 'Pilih PDF'}</span>
              <input
                type="file"
                accept="application/pdf,.pdf"
                onChange={handleSelectPdfFile}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup alat ekstrak PDF"
              className="p-1.5 rounded-md text-slate-200 hover:bg-white/15 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation & Quality Strip when PDF loaded */}
        {pdfSession && (
          <div className="px-4 py-2 bg-[#F8FAFC] border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="w-4 h-4 text-[#041E42] shrink-0" />
              <span className="font-semibold text-slate-800 truncate max-w-[200px]">
                {pdfFileName}
              </span>
              <span className="text-slate-500 font-mono tabular-nums whitespace-nowrap">
                {pdfFileSizeMb} MB · {pdfSession.numPages} hal.
              </span>
              {pdfSession.bookmarks.length > 0 && (
                <button
                  type="button"
                  onClick={() => setBookmarksOpen((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                    bookmarksOpen
                      ? 'bg-[#041E42] border-[#041E42] text-white'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Daftar Isi PDF ({pdfSession.bookmarks.length})</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <form onSubmit={handlePageJumpSubmit} className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={pageNumber <= 1 || renderingPage}
                  onClick={() => goToPage(pageNumber - 1)}
                  className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  aria-label="Halaman sebelumnya"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="text-slate-600">Hal.</span>
                <input
                  type="number"
                  min={1}
                  max={pdfSession.numPages}
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  className="w-16 border border-slate-300 bg-white rounded px-2 py-1 text-center font-mono tabular-nums text-xs"
                />
                <span className="text-slate-500 font-mono tabular-nums">
                  / {pdfSession.numPages}
                </span>
                <button
                  type="submit"
                  className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 font-semibold cursor-pointer"
                >
                  Buka
                </button>
                <button
                  type="button"
                  disabled={pageNumber >= pdfSession.numPages || renderingPage}
                  onClick={() => goToPage(pageNumber + 1)}
                  className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  aria-label="Halaman berikutnya"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </form>

              <button
                type="button"
                onClick={() => setShowAdvancedPdfOpts((v) => !v)}
                className={`px-2 py-1 rounded border text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                  showAdvancedPdfOpts
                    ? 'bg-[#041E42] border-[#041E42] text-white'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Opsi Lanjutan
              </button>

              {showAdvancedPdfOpts && (
                <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-md">
                  <button
                    type="button"
                    onClick={() => setRenderScale(1.8)}
                    className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      renderScale === 1.8 ? 'bg-white text-[#041E42] shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Tampilan 1.8×
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenderScale(2.5)}
                    className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      renderScale === 2.5 ? 'bg-white text-[#041E42] shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Tajam 2.5×
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Info Strip when Image Mode is loaded (copied from Apple Preview / Screenshot) */}
        {!pdfSession && imageMode && (
          <div className="px-4 py-2 bg-[#F8FAFC] border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <ImageIcon className="w-4 h-4 text-[#0070D2] shrink-0" />
              <span className="font-semibold text-slate-800 truncate max-w-[240px]">
                {imageMode.fileName}
              </span>
              {imageMode.width && imageMode.height && (
                <span className="text-slate-500 font-mono tabular-nums whitespace-nowrap">
                  {imageMode.width} × {imageMode.height} px
                </span>
              )}
              <span className="px-2 py-0.5 rounded bg-sky-100 text-[#041E42] text-[10px] font-bold">
                Mode Gambar / OCR
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly={false}
                aria-label="Ketuk untuk tempel gambar halaman lain dari Pratinjau"
                placeholder="Ketuk di sini → Tempel halaman baru..."
                onPaste={(e) => {
                  if (applyClipboardData(e.clipboardData)) {
                    e.preventDefault();
                  }
                }}
                onInput={(e) => {
                  e.currentTarget.value = '';
                }}
                className="w-52 border border-slate-300 bg-white rounded px-2.5 py-1 text-[11px] text-slate-700 placeholder:text-slate-400"
              />
              <button
                type="button"
                disabled={ocrRunning || scanningPinsOcr || renderingPage}
                onClick={() => void runOcrScan()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
              >
                <ScanText className="w-3.5 h-3.5" />
                <span>
                  {ocrRunning || scanningPinsOcr ? 'Memindai & Auto-Pin...' : 'Scan Ulang OCR'}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4">
          {pdfError && (
            <div className="mb-3 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {pdfError}
            </div>
          )}
          {ocrError && (
            <div className="mb-3 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
              <span>{ocrError}</span>
              <button
                type="button"
                onClick={() => setOcrError(null)}
                className="text-amber-700 hover:underline font-semibold cursor-pointer"
              >
                Tutup
              </button>
            </div>
          )}

          {!hasVisualSource ? (
            <div className="py-10 px-4 text-center border-2 border-dashed border-slate-300 rounded-xl bg-slate-50 space-y-5">
              <div>
                <FileText className="w-10 h-10 text-[#041E42] mx-auto" />
                <h4 className="mt-3 text-base font-bold text-slate-900">
                  Buka PDF Partbook atau Tempel Gambar Halaman dari Pratinjau
                </h4>
                <p className="mt-1.5 max-w-2xl mx-auto text-xs text-slate-600 leading-relaxed">
                  Jika PDF Anda dibuka di aplikasi <strong>Pratinjau (Preview) iPad</strong> dan hanya bisa disalin sebagai gambar per halaman, cukup <strong>Salin (Copy)</strong> halaman tersebut lalu tap <strong>Tempel Gambar</strong> di bawah ini. Semua Part Number akan dibaca otomatis (OCR offline).
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={handlePasteClipboardAny}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#0070D2] hover:bg-[#005BB0] text-white text-xs font-bold rounded-lg cursor-pointer min-h-[42px] shadow-sm"
                >
                  <Clipboard className="w-4 h-4" />
                  <span>Tempel Gambar dari Pratinjau</span>
                </button>

                <label className="inline-flex items-center gap-2 px-4 py-2.5 bg-white hover:bg-slate-100 text-[#041E42] border border-slate-300 text-xs font-bold rounded-lg cursor-pointer min-h-[42px]">
                  <ImageIcon className="w-4 h-4" />
                  <span>Pilih Gambar / Screenshot</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleSelectImageFile}
                    className="hidden"
                  />
                </label>

                <label className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#041E42] hover:bg-[#0A2D5E] text-white text-xs font-semibold rounded-lg cursor-pointer min-h-[42px]">
                  <Upload className="w-4 h-4" />
                  <span>{loadingPdf ? 'Memuat Indeks PDF...' : 'Buka File PDF Partbook'}</span>
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={handleSelectPdfFile}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="max-w-md mx-auto pt-1">
                <input
                  type="text"
                  readOnly={false}
                  aria-label="Kotak tempel khusus iPad Safari"
                  placeholder="Alternatif iPad: ketuk di sini lalu pilih Tempel (Paste)..."
                  onPaste={(e) => {
                    if (applyClipboardData(e.clipboardData)) {
                      e.preventDefault();
                      return;
                    }
                    const txt = e.clipboardData?.getData('text/plain') || '';
                    if (txt.trim()) {
                      e.preventDefault();
                      setRawText(txt);
                      const parsed = parsePartbookLinesToBom(txt, selectedGroupCode);
                      setBomRows(parsed.bomRows);
                    }
                  }}
                  onInput={(e) => {
                    e.currentTarget.value = '';
                  }}
                  className="w-full border border-slate-300 bg-white rounded-lg px-3 py-2 text-center text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#0070D2]"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:landscape:grid-cols-12 lg:grid-cols-12 gap-4 items-start">
              {/* Optional PDF Bookmarks Sidebar */}
              {bookmarksOpen && pdfSession && pdfSession.bookmarks.length > 0 && (
                <div className="md:landscape:col-span-3 lg:col-span-3 border border-slate-200 rounded-lg overflow-hidden bg-white">
                  <div className="p-2.5 bg-slate-50 border-b border-slate-200 space-y-2">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                      <span>Daftar Isi PDF</span>
                      <button
                        type="button"
                        onClick={() => setBookmarksOpen(false)}
                        className="text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={bookmarkQuery}
                        onChange={(e) => setBookmarkQuery(e.target.value)}
                        placeholder="Cari bab / halaman..."
                        className="w-full border border-slate-300 bg-white rounded pl-8 pr-2 py-1 text-xs"
                      />
                    </div>
                  </div>
                  <div className="max-h-[460px] overflow-y-auto divide-y divide-slate-100 text-xs">
                    {filteredBookmarks.map((bm) => (
                      <button
                        key={bm.id}
                        type="button"
                        onClick={() => goToPage(bm.pageNumber)}
                        style={{ paddingLeft: `${10 + bm.level * 12}px` }}
                        className={`w-full pr-2.5 py-2 text-left flex items-center justify-between gap-2 hover:bg-slate-50 cursor-pointer ${
                          pageNumber === bm.pageNumber ? 'bg-sky-50 text-[#041E42] font-bold' : 'text-slate-700'
                        }`}
                      >
                        <span className="truncate">{bm.title}</span>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                          {bm.pageNumber}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Left Pane: Rendered Page / Pasted Image + Touch/Mouse Cropper */}
              <div
                className={`${
                  bookmarksOpen && pdfSession && pdfSession.bookmarks.length > 0
                    ? 'md:landscape:col-span-4 lg:col-span-5'
                    : 'md:landscape:col-span-5 lg:col-span-6'
                } space-y-3`}
              >
                <div className="border border-slate-200 rounded-lg overflow-hidden bg-slate-100">
                  <div className="px-3 py-2 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <Crop className="w-3.5 h-3.5 text-[#041E42]" />
                      <span>
                        {isBomOnlyMode
                          ? 'Seret area tabel / tulisan Part Number'
                          : 'Seret area diagram untuk ekstrak'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {!isBomOnlyMode && (
                        <span className="px-2 py-0.5 rounded bg-[#041E42] text-white text-[11px] font-semibold whitespace-nowrap">
                          {imageMode || activeEstimatedImport?.kind === 'raster_image'
                            ? 'Gambar Asli'
                            : 'Vektor Asli'}
                        </span>
                      )}
                      {showAdvancedPdfOpts && (
                        <div className="flex items-center p-0.5 bg-slate-100 rounded border border-slate-200">
                          <button
                            type="button"
                            onClick={() => setTextCropScope('crop')}
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                              textCropScope === 'crop'
                                ? 'bg-[#0070D2] text-white'
                                : 'text-slate-700 hover:text-slate-900'
                            }`}
                          >
                            Teks: Area Crop
                          </button>
                          <button
                            type="button"
                            onClick={() => setTextCropScope('full_page')}
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                              textCropScope === 'full_page'
                                ? 'bg-[#0070D2] text-white'
                                : 'text-slate-700 hover:text-slate-900'
                            }`}
                          >
                            Teks: 1 Halaman
                          </button>
                        </div>
                      )}
                      {isBomOnlyMode ? (
                        <button
                          type="button"
                          onClick={() => {
                            setTextCropScope('crop');
                            setCropRect(DEFAULT_BOM_CROP);
                          }}
                          className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium cursor-pointer"
                        >
                          Bawah 50%
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setCropRect({ x: 0.04, y: 0.08, w: 0.92, h: 0.52 })}
                          className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium cursor-pointer"
                        >
                          Atas 55%
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (isBomOnlyMode) setTextCropScope('crop');
                          setCropRect(
                            isBomOnlyMode
                              ? { x: 0.48, y: 0.08, w: 0.49, h: 0.86 }
                              : { x: 0.03, y: 0.08, w: 0.52, h: 0.84 }
                          );
                        }}
                        className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium cursor-pointer"
                      >
                        {isBomOnlyMode ? 'Kanan 49%' : 'Kiri 52%'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCropRect(FULL_CROP);
                          if (isBomOnlyMode) setTextCropScope('full_page');
                        }}
                        className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-medium cursor-pointer"
                      >
                        Penuh
                      </button>
                    </div>
                  </div>

                  <div className="relative p-2 flex items-center justify-center bg-slate-200/70 max-h-[54vh] overflow-auto">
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
                        className="max-h-[48vh] w-auto max-w-full block"
                      />

                      {/* Darkened outer mask + active crop rectangle */}
                      {!renderingPage && (
                        <div
                          ref={cropBoxRef}
                          style={{
                            left: `${cropRect.x * 100}%`,
                            top: `${cropRect.y * 100}%`,
                            width: `${cropRect.w * 100}%`,
                            height: `${cropRect.h * 100}%`,
                            boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.45)',
                          }}
                          className="absolute border-2 border-[#0070D2] bg-transparent pointer-events-none"
                        >
                          <span
                            className={`absolute left-0 bg-[#0070D2] text-white text-[10px] font-mono px-1.5 py-0.5 whitespace-nowrap ${
                              cropRect.y < 0.06 ? 'top-0 rounded-br' : '-top-5 rounded-t'
                            }`}
                          >
                            {isBomOnlyMode ? 'Area Teks Part Number' : 'Area Diagram'} ({Math.round(cropRect.w * 100)}% × {Math.round(cropRect.h * 100)}%)
                          </span>
                          {!isBomOnlyMode &&
                            autoPinCallouts &&
                            detectedHotspots.map((spot, idx) => {
                              const pct = clamp((spot.sizePercent ?? 1.8) * pinSizeScale, 0.8, 6.0);
                              const pinPx =
                                cropBoxWidthPx > 0 ? Math.max(6, (cropBoxWidthPx * pct) / 100) : 9;
                              const fontPx = Math.max(5, pinPx * 0.72);
                              return (
                                <span
                                  key={`${spot.pos}_${idx}_${spot.xPercent}_${spot.yPercent}`}
                                  style={{
                                    left: `${spot.xPercent}%`,
                                    top: `${spot.yPercent}%`,
                                    height: `${pinPx}px`,
                                    minWidth: `${pinPx}px`,
                                    paddingLeft: spot.pos.length > 1 ? `${Math.max(1.5, pinPx * 0.18)}px` : '0px',
                                    paddingRight: spot.pos.length > 1 ? `${Math.max(1.5, pinPx * 0.18)}px` : '0px',
                                    fontSize: `${fontPx}px`,
                                    lineHeight: 1,
                                    borderWidth: `${Math.max(0.75, Math.min(1.5, pinPx * 0.08))}px`,
                                  }}
                                  title={`Pin Po. ${spot.pos}`}
                                  className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full font-mono font-bold flex items-center justify-center ${
                                    pinStyle === 'ring'
                                      ? 'bg-[#0070D2]/15 text-[#041E42] border-[#0070D2]'
                                      : 'bg-[#0070D2] text-white border-white shadow-sm'
                                  }`}
                                >
                                  {pinStyle === 'ring' ? '' : spot.pos}
                                </span>
                              );
                            })}
                        </div>
                      )}

                      {(renderingPage || ocrRunning) && (
                        <div className="absolute inset-0 bg-white/75 flex items-center justify-center px-4">
                          <div className="flex items-center gap-2 text-xs font-semibold text-[#041E42] bg-white/95 px-3 py-2 rounded-lg shadow border border-slate-200">
                            <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                            <span>
                              {renderingPage
                                ? imageMode
                                  ? 'Memuat gambar halaman...'
                                  : `Merender halaman ${pageNumber}...`
                                : `${ocrStatusText || 'Membaca OCR...'} (${ocrProgressPct}%)`}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Crop Selection Summary + Import File Size (KB/MB) + Auto-Pin Scan */}
                {!isBomOnlyMode && (cropSnapshotUrl || hasRenderedCurrentVector || extractingVector || renderProgress) && (
                  <div className="p-2.5 border border-slate-200 rounded-lg bg-slate-50 flex items-start gap-3">
                    {(hasRenderedCurrentVector ? croppedPreviewUrl : cropSnapshotUrl) ? (
                      <img
                        src={hasRenderedCurrentVector ? croppedPreviewUrl : cropSnapshotUrl}
                        alt="Pratinjau area diagram terpilih"
                        className="w-28 h-20 object-contain rounded border border-slate-200 bg-white shrink-0"
                      />
                    ) : (
                      <div className="w-28 h-20 rounded border border-slate-200 bg-white flex items-center justify-center shrink-0">
                        <RefreshCw className="w-4 h-4 animate-spin text-[#041E42]" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-slate-900">
                          {renderProgress
                            ? renderProgress.label
                            : extractingVector
                            ? imageMode
                              ? 'Menyiapkan gambar...'
                              : 'Mengambil Vektor SVG asli PDF...'
                            : hasRenderedCurrentVector
                            ? extractionMeta?.format === 'image'
                              ? 'Gambar Asli Siap Diimpor'
                              : 'Vektor SVG Asli Siap Diimpor'
                            : 'Area Terpilih — Siap Diimpor'}
                        </div>
                        {showAdvancedPdfOpts &&
                          !renderProgress &&
                          !extractingVector &&
                          !hasRenderedCurrentVector && (
                            <button
                              type="button"
                              disabled={saving || renderingPage}
                              onClick={() => void handleManualVectorPreview()}
                              className="px-2 py-0.5 rounded border border-[#041E42]/30 bg-white hover:bg-slate-100 text-[10px] font-semibold text-[#041E42] cursor-pointer"
                            >
                              Pratinjau Hasil Crop
                            </button>
                          )}
                      </div>

                      {(renderProgress || pinScanProgress) && (
                        <div className="mt-1.5 space-y-1">
                          <div className="h-2 w-full bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-[#0070D2] transition-all duration-200"
                              style={{
                                width: `${Math.max(
                                  4,
                                  Math.min(100, (renderProgress || pinScanProgress)!.pct)
                                )}%`,
                              }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-[10px] font-mono text-[#041E42] font-semibold tabular-nums">
                            <span className="truncate">
                              {(renderProgress || pinScanProgress)!.label}
                            </span>
                            <span className="shrink-0 ml-2">
                              {(renderProgress || pinScanProgress)!.pct}%
                            </span>
                          </div>
                        </div>
                      )}

                      {!renderProgress && !extractingVector && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                          {hasRenderedCurrentVector ? (
                            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums font-semibold text-[#041E42] bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                              Ukuran saat diimpor: {formatBytesKbMb(renderedImportBytes)}
                            </span>
                          ) : activeEstimatedImport ? (
                            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums font-semibold text-[#041E42] bg-sky-50 border border-sky-200 px-2 py-0.5 rounded">
                              Perkiraan ukuran saat diimpor: ~{formatBytesKbMb(activeEstimatedImport.estimatedBytes)}
                            </span>
                          ) : (
                            <span className="text-slate-500">Menghitung perkiraan ukuran...</span>
                          )}
                          <span className="text-slate-500">
                            {hasRenderedCurrentVector
                              ? extractionMeta?.format === 'image'
                                ? 'Format: Gambar Resolusi Tinggi'
                                : 'Format: Vektor Asli SVG'
                              : imageMode || activeEstimatedImport?.kind === 'raster_image'
                              ? 'Sumber: Gambar / Scan'
                              : 'Sumber: Vektor Asli PDF'}
                          </span>
                        </div>
                      )}

                      {!renderProgress && !pinScanProgress && (
                        <p className="text-[11px] text-slate-500 mt-1 leading-snug">
                          {hasRenderedCurrentVector
                            ? extractionMeta?.format === 'image'
                              ? 'Gambar asli siap diimpor apa adanya dengan kualitas tajam.'
                              : 'Vektor SVG asli siap diimpor dan tetap tajam hingga zoom 1000%.'
                            : 'Tekan Scan OCR untuk otomatis mendeteksi semua Pin Callout, lalu klik Tambahkan untuk menyimpan.'}
                        </p>
                      )}

                      {!extractingVector && !renderProgress && (
                        <div className="mt-1.5 pt-1.5 border-t border-slate-200 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-800 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={autoPinCallouts}
                                onChange={(e) => setAutoPinCallouts(e.target.checked)}
                                className="rounded border-slate-300 text-[#041E42]"
                              />
                              <Crosshair className="w-3 h-3 text-[#0070D2]" />
                              <span>Pasang Pin Callout Otomatis</span>
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              {autoPinCallouts &&
                                !(targetMode === 'update_active' && bomMergeMode === 'diagram_only') && (
                                <div
                                  className="inline-flex items-center rounded border border-slate-300 bg-white overflow-hidden"
                                  title="Atur jumlah pin (1 s/d N) sebelum tekan Scan Auto-Pin"
                                >
                                  <span className="px-1.5 text-[10px] font-semibold text-slate-600 border-r border-slate-200 bg-slate-50">
                                    Jml Pin
                                  </span>
                                  <button
                                    type="button"
                                    disabled={
                                      scanningPinsOcr ||
                                      renderingPage ||
                                      saving ||
                                      targetCalloutPositions.length <= 0
                                    }
                                    onClick={() =>
                                      applyTargetPinCount(targetCalloutPositions.length - 1)
                                    }
                                    aria-label="Kurangi jumlah pin"
                                    className="px-1.5 py-1 hover:bg-slate-100 disabled:opacity-40 text-slate-700 cursor-pointer"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <input
                                    type="number"
                                    min={0}
                                    max={999}
                                    value={pinCountText}
                                    onFocus={(e) => e.currentTarget.select()}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.currentTarget.blur();
                                      }
                                    }}
                                    onChange={(e) => {
                                      const v = e.target.value;
                                      setPinCountText(v);
                                      if (/^\d+$/.test(v)) {
                                        const num = parseInt(v, 10);
                                        if (num >= 0 && num <= 999) {
                                          applyTargetPinCount(num);
                                        }
                                      }
                                    }}
                                    onBlur={() => {
                                      const parsed = parseInt(pinCountText, 10);
                                      if (Number.isNaN(parsed)) {
                                        applyTargetPinCount(0);
                                        setPinCountText('0');
                                      } else {
                                        applyTargetPinCount(parsed);
                                        setPinCountText(
                                          String(Math.max(0, Math.min(999, Math.round(parsed))))
                                        );
                                      }
                                    }}
                                    aria-label="Jumlah pin target"
                                    className="w-10 text-center font-mono text-[11px] font-bold text-[#041E42] tabular-nums py-0.5 border-x border-slate-200 focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    disabled={
                                      scanningPinsOcr ||
                                      renderingPage ||
                                      saving ||
                                      targetCalloutPositions.length >= 999
                                    }
                                    onClick={() =>
                                      applyTargetPinCount(targetCalloutPositions.length + 1)
                                    }
                                    aria-label="Tambah jumlah pin"
                                    className="px-1.5 py-1 hover:bg-slate-100 disabled:opacity-40 text-[#041E42] cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                </div>
                              )}
                              <span className="text-[11px] font-mono tabular-nums text-[#041E42] font-semibold">
                                {!autoPinCallouts
                                  ? 'Auto-Pin nonaktif'
                                  : scannedPinsSignature === expectedPinSignature && expectedPinSignature
                                  ? `Auto-Pin: ${detectedHotspots.length}${targetCalloutPositions.length > 0 ? `/${targetCalloutPositions.length}` : ''} titik`
                                  : detectedHotspots.length > 0
                                  ? `Auto-Pin: ${detectedHotspots.length} titik`
                                  : targetCalloutPositions.length > 0
                                  ? `Target: ${targetCalloutPositions.length} pin`
                                  : 'Atur Jml Pin lalu Scan'}
                              </span>
                              {autoPinCallouts && (
                                <button
                                  type="button"
                                  disabled={scanningPinsOcr || renderingPage || saving}
                                  onClick={() => void handleScanPinsWithOcr()}
                                  title={
                                    targetCalloutPositions.length > 0
                                      ? `Cari angka pin 1–${targetCalloutPositions.length} di dalam gambar diagram`
                                      : 'Pindai otomatis semua angka Callout pada area crop ini'
                                  }
                                  className="px-2.5 py-1 rounded bg-[#0070D2] hover:bg-[#005BB0] text-white text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  {scanningPinsOcr ? 'Memindai Pin...' : 'Scan Auto-Pin'}
                                </button>
                              )}
                            </div>
                          </div>
                          {autoPinCallouts && missingCalloutPositions.length > 0 && (
                            <div className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                              Belum ketemu di gambar: <span className="font-mono font-semibold">{missingCalloutPositions.slice(0, 15).join(', ')}{missingCalloutPositions.length > 15 ? ` (+${missingCalloutPositions.length - 15} lagi)` : ''}</span>
                            </div>
                          )}
                          {autoPinCallouts && (
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                              <div className="flex items-center gap-2">
                                <span className="text-slate-600">Ukuran Pin:</span>
                                <input
                                  type="range"
                                  min={0.6}
                                  max={2.0}
                                  step={0.1}
                                  value={pinSizeScale}
                                  onChange={(e) => setPinSizeScale(Number(e.target.value))}
                                  className="w-24 accent-[#041E42] cursor-pointer"
                                />
                                <span className="font-mono tabular-nums text-slate-700 font-semibold">
                                  {pinSizeScale === 1 ? '1.0× (Asli)' : `${pinSizeScale.toFixed(1)}×`}
                                </span>
                              </div>
                              <div className="flex items-center gap-1 bg-white p-0.5 rounded border border-slate-200">
                                <button
                                  type="button"
                                  onClick={() => setPinStyle('solid')}
                                  className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                                    pinStyle === 'solid'
                                      ? 'bg-[#041E42] text-white'
                                      : 'text-slate-600'
                                  }`}
                                >
                                  Angka Padat
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPinStyle('ring')}
                                  className={`px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                                    pinStyle === 'ring'
                                      ? 'bg-[#041E42] text-white'
                                      : 'text-slate-600'
                                  }`}
                                >
                                  Ring Transparan
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Right Pane: Assembly Target + Extracted Part Number List */}
              <div
                className={`${
                  bookmarksOpen && pdfSession && pdfSession.bookmarks.length > 0
                    ? 'md:landscape:col-span-5 lg:col-span-4'
                    : 'md:landscape:col-span-7 lg:col-span-6'
                } flex flex-col gap-3 text-xs`}
              >
                {/* Target Mode Selection (shown below Part list when in bom_only mode so extracted parts are immediately visible!) */}
                <div className={isBomOnlyMode ? 'order-2' : 'order-1'}>
                {isBomOnlyMode && activeAssembly ? (
                  <div className="p-2.5 border border-slate-200 rounded-lg bg-slate-50 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-[#041E42]">
                          Target Rakitan: {activeAssembly.subgroupCode} · {activeAssembly.title}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          Hanya mengekstrak daftar Part Number; gambar diagram &amp; pin tetap dipertahankan.
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setExtractMode('diagram_and_bom')}
                        className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer"
                      >
                        Sertakan Ekstrak Gambar
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="font-semibold text-slate-700">Cara Gabung Part:</span>
                      <select
                        value={bomMergeMode === 'replace' ? 'replace' : 'append'}
                        onChange={(e) =>
                          setBomMergeMode(e.target.value as 'replace' | 'append')
                        }
                        className="border border-slate-300 bg-white rounded px-2 py-1 text-xs"
                      >
                        <option value="append">
                          Tambahkan ke daftar part yang ada ({activeAssembly.bom.length} baris)
                        </option>
                        <option value="replace">Ganti seluruh daftar part dengan hasil PDF ini</option>
                      </select>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 border border-slate-200 rounded-lg bg-slate-50 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setTargetMode('create')}
                        className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer whitespace-nowrap ${
                          targetMode === 'create'
                            ? 'bg-[#041E42] text-white'
                            : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        + Buat Rakitan Baru di Grup {selectedGroupCode}
                      </button>
                      {activeAssembly && (
                        <button
                          type="button"
                          onClick={() => setTargetMode('update_active')}
                          className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer whitespace-nowrap ${
                            targetMode === 'update_active'
                              ? 'bg-[#041E42] text-white'
                              : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          Perbarui: {activeAssembly.subgroupCode}
                        </button>
                      )}
                    </div>

                    {targetMode === 'update_active' && activeAssembly && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="font-semibold text-slate-700">Daftar Part:</span>
                        <select
                          value={bomMergeMode}
                          onChange={(e) =>
                            setBomMergeMode(e.target.value as 'replace' | 'append' | 'diagram_only')
                          }
                          className="border border-slate-300 bg-white rounded px-2 py-1 text-xs"
                        >
                          <option value="replace">Ganti daftar part dengan hasil PDF ini</option>
                          <option value="append">Tambahkan ke daftar part yang sudah ada</option>
                          <option value="diagram_only">Update gambar diagram saja (daftar part tetap)</option>
                        </select>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">
                          Kode Subgrup
                        </label>
                        <input
                          type="text"
                          value={subgroupCode}
                          onChange={(e) => setSubgroupCode(e.target.value)}
                          placeholder={`${selectedGroupCode}-01`}
                          className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5 font-mono"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block font-semibold text-slate-700 mb-1">
                          Nama Rakitan / Sub-Menu
                        </label>
                        <input
                          type="text"
                          value={assemblyTitle}
                          onChange={(e) => setAssemblyTitle(e.target.value)}
                          placeholder="Contoh: Cylinder Head & Valve Mechanism"
                          className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Technical Information (Opsional)
                      </label>
                      <input
                        type="text"
                        value={diagramCaption}
                        onChange={(e) => setDiagramCaption(e.target.value)}
                        placeholder="Catatan teknis / torsi / referensi halaman PDF..."
                        className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                      />
                    </div>

                    {vehicles.length > 0 && (
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">
                          Model Kendaraan (kosong = Semua Model)
                        </label>
                        <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
                          {vehicles.map((v) => {
                            const checked = vehicleIds.includes(v.id);
                            return (
                              <label
                                key={v.id}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded border cursor-pointer text-[11px] ${
                                  checked
                                    ? 'bg-[#041E42] text-white border-[#041E42]'
                                    : 'bg-white text-slate-700 border-slate-300'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setVehicleIds((prev) => [...prev, v.id]);
                                    } else {
                                      setVehicleIds((prev) => prev.filter((id) => id !== v.id));
                                    }
                                  }}
                                  className="hidden"
                                />
                                <span>{v.modelSeries}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                </div>

                {/* Extracted Part Number Tabs & Editable Grid */}
                {(isBomOnlyMode || !(targetMode === 'update_active' && bomMergeMode === 'diagram_only')) && (
                  <div className={`${isBomOnlyMode ? 'order-1' : 'order-2'} border border-slate-200 rounded-lg overflow-hidden bg-white`}>
                    <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setRightTab('bom')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                            rightTab === 'bom'
                              ? 'bg-[#041E42] text-white'
                              : 'bg-white border border-slate-300 text-slate-700'
                          }`}
                        >
                          <ListChecks className="w-3.5 h-3.5" />
                          <span className="tabular-nums">Daftar Part Number ({selectedBomCount})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setRightTab('raw')}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                            rightTab === 'raw'
                              ? 'bg-[#041E42] text-white'
                              : 'bg-white border border-slate-300 text-slate-700'
                          }`}
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>
                            {ocrUsed ? 'Teks Hasil OCR' : 'Teks Baca / OCR'}
                            {textExtractionDiag ? ` (${textExtractionDiag.rawLineCount})` : ''}
                          </span>
                        </button>
                      </div>

                      {rightTab === 'bom' && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={ocrRunning || scanningPinsOcr || renderingPage}
                            onClick={() => {
                              const keepExistingBom = !ocrUsed && bomRows.length > 2;
                              void runOcrScan({ preserveExistingIfEmpty: keepExistingBom });
                            }}
                            title="Baca OCR tabel Part Number dan langsung jalankan Auto-Pin semua Callout"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0070D2] hover:bg-[#005BB0] disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            <ScanText className="w-3.5 h-3.5" />
                            <span>
                              {ocrRunning
                                ? `OCR ${ocrProgressPct}%`
                                : scanningPinsOcr
                                ? 'Memindai Pin...'
                                : 'Scan OCR & Auto-Pin'}
                            </span>
                          </button>
                          {selectedBomCount > 0 && (
                            <button
                              type="button"
                              onClick={() => void handleCopyRecognizedText('part_numbers')}
                              title="Salin daftar Part Number hasil baca ke clipboard"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-semibold cursor-pointer"
                            >
                              {copiedToast === 'part_numbers' ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>{copiedToast === 'part_numbers' ? 'Tersalin' : 'Salin Tabel'}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={handlePasteClipboardAny}
                            title="Tempel gambar halaman atau teks tabel yang disalin dari Pratinjau iPad / Excel"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-sky-200 bg-sky-50 hover:bg-sky-100 text-[#041E42] text-[11px] font-semibold cursor-pointer"
                          >
                            <Clipboard className="w-3 h-3" />
                            <span>Tempel</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setBomRows((prev) => [
                                ...prev,
                                {
                                  id: `bom_manual_${Date.now()}`,
                                  selected: true,
                                  pos: String(prev.length + 1),
                                  partNumber: '',
                                  description: '',
                                  qty: '1',
                                  supersession: '-',
                                  note: '',
                                },
                              ])
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Baris</span>
                          </button>
                        </div>
                      )}
                    </div>

                    {ocrRunning && (
                      <div className="px-3 py-2 bg-[#0070D2]/10 border-b border-sky-200 flex items-center justify-between gap-2 text-[11px] text-[#041E42]">
                        <span className="inline-flex items-center gap-1.5 font-semibold">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#0070D2]" />
                          <span>{ocrStatusText || 'Memindai OCR gambar halaman...'}</span>
                        </span>
                        <span className="font-mono font-bold tabular-nums">{ocrProgressPct}%</span>
                      </div>
                    )}

                    {textExtractionDiag && !ocrRunning && rightTab === 'bom' && (
                      <div className="px-3 py-1.5 bg-sky-50/60 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                        <span className="tabular-nums">
                          Terbaca <strong>{bomRows.length}</strong> part dari{' '}
                          <strong>{textExtractionDiag.rawLineCount}</strong> baris{' '}
                          {ocrUsed ? 'OCR gambar' : 'teks PDF'} (
                          {textCropScope === 'crop' ? 'Area Crop' : '1 Halaman Penuh'})
                        </span>
                        <div className="flex items-center gap-2">
                          {textCropScope === 'crop' && (
                            <button
                              type="button"
                              onClick={() => {
                                setTextCropScope('full_page');
                                setCropRect(FULL_CROP);
                              }}
                              className="text-[#0070D2] hover:underline font-semibold cursor-pointer"
                            >
                              Scan 1 Halaman
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setRightTab('raw')}
                            className="text-[#041E42] hover:underline font-semibold cursor-pointer"
                          >
                            Cek Teks Mentah
                          </button>
                        </div>
                      </div>
                    )}

                    {rightTab === 'bom' ? (
                      <div className="max-h-[42vh] lg:max-h-[46vh] overflow-y-auto overflow-x-auto overscroll-contain [-webkit-overflow-scrolling:touch]">
                        {bomRows.length === 0 ? (
                          <div className="p-4 text-center text-slate-600 space-y-2.5">
                            {ocrRunning ? (
                              <p className="font-semibold text-[#041E42]">
                                Sedang membaca tabel Part Number dari gambar ({ocrProgressPct}%)...
                              </p>
                            ) : textExtractionDiag?.error ? (
                              <p className="text-red-600 font-medium">{textExtractionDiag.error}</p>
                            ) : (
                              <>
                                <p className="font-semibold text-slate-800">
                                  {ocrUsed
                                    ? 'Belum ada baris Part Number terbaca pada hasil OCR ini.'
                                    : 'Halaman ini berupa gambar scan atau belum ada Part Number terbaca.'}
                                </p>
                                <p className="text-[11px] text-slate-500">
                                  Tap <strong>Scan OCR Gambar</strong> untuk membaca tulisan pada gambar halaman ini, atau tempel gambar halaman lain dari Pratinjau iPad.
                                </p>
                                <div className="flex flex-wrap items-center justify-center gap-2">
                                  <button
                                    type="button"
                                    disabled={ocrRunning || scanningPinsOcr || renderingPage}
                                    onClick={() => void runOcrScan()}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#0070D2] hover:bg-[#005BB0] text-white text-[11px] font-semibold cursor-pointer"
                                  >
                                    <ScanText className="w-3.5 h-3.5" />
                                    <span>Scan OCR & Auto-Pin</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={handlePasteClipboardAny}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#041E42] hover:bg-[#0A2D5E] text-white text-[11px] font-semibold cursor-pointer"
                                  >
                                    <Clipboard className="w-3.5 h-3.5" />
                                    <span>Tempel dari Pratinjau</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setRightTab('raw')}
                                    className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold text-slate-800 cursor-pointer"
                                  >
                                    Teks Mentah ({textExtractionDiag?.rawLineCount ?? 0})
                                  </button>
                                  {textCropScope === 'crop' && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTextCropScope('full_page');
                                        setCropRect(FULL_CROP);
                                      }}
                                      className="px-3 py-1.5 rounded border border-sky-300 bg-sky-50 hover:bg-sky-100 text-[#0070D2] text-[11px] font-semibold cursor-pointer"
                                    >
                                      Scan 1 Halaman
                                    </button>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        ) : (
                          <table className="w-full min-w-[470px] text-left border-collapse text-[11px]">
                            <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-slate-700 font-bold">
                              <tr>
                                <th className="py-1.5 px-1.5 w-6"></th>
                                <th className="py-1.5 px-1 w-14 min-w-[56px] text-center">Po.</th>
                                <th className="py-1.5 px-1 w-[112px]">Part nu.</th>
                                <th className="py-1.5 px-1 min-w-[140px]">Designation</th>
                                <th className="py-1.5 px-1 w-12 min-w-[48px] text-center">Qty</th>
                                <th className="py-1.5 px-1 w-14">Ket.</th>
                                <th className="py-1.5 px-1 w-6"></th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {bomRows.map((row) => (
                                <tr
                                  key={row.id}
                                  className={row.selected ? 'bg-white' : 'bg-slate-50 opacity-50'}
                                >
                                  <td className="p-1.5 text-center">
                                    <input
                                      type="checkbox"
                                      checked={row.selected}
                                      onChange={(e) =>
                                        setBomRows((prev) =>
                                          prev.map((x) =>
                                            x.id === row.id ? { ...x, selected: e.target.checked } : x
                                          )
                                        )
                                      }
                                      className="cursor-pointer"
                                    />
                                  </td>
                                  <td className="p-0.5">
                                    <input
                                      value={row.pos}
                                      title={row.pos}
                                      onChange={(e) =>
                                        setBomRows((prev) =>
                                          prev.map((x) =>
                                            x.id === row.id ? { ...x, pos: e.target.value } : x
                                          )
                                        )
                                      }
                                      onBlur={() =>
                                        setBomRows((prev) => sortExtractedBomByPos(prev))
                                      }
                                      className="w-full min-w-[50px] border border-slate-200 rounded px-1 py-1 font-mono text-center tabular-nums"
                                    />
                                  </td>
                                  <td className="p-1">
                                    <input
                                      value={row.partNumber}
                                      placeholder="Kosong"
                                      onChange={(e) =>
                                        setBomRows((prev) =>
                                          prev.map((x) =>
                                            x.id === row.id
                                              ? { ...x, partNumber: e.target.value.toUpperCase() }
                                              : x
                                          )
                                        )
                                      }
                                      className="w-full border border-slate-200 rounded px-1.5 py-1 font-mono tabular-nums placeholder:text-slate-300"
                                    />
                                  </td>
                                  <td className="p-1">
                                    <input
                                      value={row.description}
                                      title={row.description}
                                      placeholder="Kosong (isi saat impor BOM)"
                                      onChange={(e) =>
                                        setBomRows((prev) =>
                                          prev.map((x) =>
                                            x.id === row.id
                                              ? { ...x, description: e.target.value }
                                              : x
                                          )
                                        )
                                      }
                                      className="w-full border border-slate-200 rounded px-1.5 py-1 placeholder:text-slate-300"
                                    />
                                  </td>
                                  <td className="p-0.5">
                                    <input
                                      value={row.qty}
                                      title={row.qty}
                                      onChange={(e) =>
                                        setBomRows((prev) =>
                                          prev.map((x) =>
                                            x.id === row.id ? { ...x, qty: e.target.value } : x
                                          )
                                        )
                                      }
                                      className="w-full min-w-[42px] border border-slate-200 rounded px-1 py-1 font-mono text-center tabular-nums"
                                    />
                                  </td>
                                  <td className="p-1">
                                    <input
                                      value={row.note}
                                      onChange={(e) =>
                                        setBomRows((prev) =>
                                          prev.map((x) =>
                                            x.id === row.id ? { ...x, note: e.target.value } : x
                                          )
                                        )
                                      }
                                      placeholder="-"
                                      className="w-full border border-slate-200 rounded px-1.5 py-1 text-[10px] text-slate-600"
                                    />
                                  </td>
                                  <td className="p-1 text-center">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setBomRows((prev) => prev.filter((x) => x.id !== row.id))
                                      }
                                      className="p-1 text-red-500 hover:bg-red-50 rounded cursor-pointer"
                                      aria-label="Hapus baris"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    ) : (
                      <div className="p-2.5 space-y-2">
                        <textarea
                          rows={9}
                          value={rawText}
                          onChange={(e) => setRawText(e.target.value)}
                          placeholder="Teks hasil baca gambar (OCR) maupun teks asli halaman PDF akan tampil di sini dan siap disalin..."
                          className="w-full border border-slate-300 rounded p-2 font-mono text-[11px] leading-relaxed"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-slate-500">
                            Anda bisa menyalin teks hasil baca gambar ini atau edit lalu parse ulang.
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={!rawText.trim()}
                              onClick={() => void handleCopyRecognizedText('all_text')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-800 rounded font-semibold cursor-pointer whitespace-nowrap"
                            >
                              {copiedToast === 'all_text' ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              <span>{copiedToast === 'all_text' ? 'Tersalin!' : 'Salin Semua Teks'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleReparseRawText}
                              className="px-3 py-1.5 bg-[#041E42] hover:bg-[#0A2D5E] text-white rounded font-semibold cursor-pointer whitespace-nowrap"
                            >
                              Parse Ulang ke Daftar Part
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Local iPad IndexedDB Capacity Meter */}
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                  <div className="flex items-center justify-between font-medium">
                    <span className="inline-flex items-center gap-1">
                      <Layers className="w-3.5 h-3.5 text-[#041E42]" />
                      <span>Kapasitas Penyimpanan Lokal iPad Grup {selectedGroupCode}:</span>
                    </span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        projectedPct >= 85 ? 'text-red-600' : 'text-slate-800'
                      }`}
                    >
                      {formatBytesKbMb(projectedGroupBytes)} /{' '}
                      {Math.round(LOCAL_SECTION_SAFE_BYTE_LIMIT / (1024 * 1024))} MB ({projectedPct}%)
                    </span>
                  </div>
                </div>

                {advanceBanner && (
                  <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
                    {advanceBanner}
                  </div>
                )}

                {saveError && (
                  <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {saveError}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions with Live Render Progress */}
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          {renderProgress ? (
            <div className="flex-1 min-w-[220px] max-w-md space-y-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#041E42]">
                <span className="inline-flex items-center gap-1.5 truncate">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#0070D2] shrink-0" />
                  <span className="truncate">{renderProgress.label}</span>
                </span>
                <span className="font-mono tabular-nums shrink-0 ml-2">{renderProgress.pct}%</span>
              </div>
              <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#0070D2] transition-all duration-200"
                  style={{ width: `${Math.max(5, Math.min(100, renderProgress.pct))}%` }}
                />
              </div>
            </div>
          ) : (
            <div />
          )}

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-slate-300 bg-white hover:bg-slate-100 rounded-lg text-xs font-semibold text-slate-700 cursor-pointer min-h-[38px]"
            >
              Batal
            </button>
            {pdfSession && !isBomOnlyMode && targetMode === 'create' && pageNumber < pdfSession.numPages && (
              <button
                type="button"
                disabled={!hasVisualSource || saving || extractingVector || renderingPage || ocrRunning}
                onClick={() => void handleSave(true)}
                title="Simpan rakitan ini lalu otomatis buka halaman PDF berikutnya"
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0070D2] hover:bg-[#005BB0] disabled:opacity-50 text-white rounded-lg text-xs font-semibold cursor-pointer min-h-[38px]"
              >
                <span>Simpan &amp; Lanjut Hal. {pageNumber + 1}</span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0" />
              </button>
            )}
            <button
              type="button"
              disabled={!hasVisualSource || saving || extractingVector || renderingPage || ocrRunning}
              onClick={() => void handleSave(false)}
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-50 text-white rounded-lg text-xs font-semibold cursor-pointer min-h-[38px]"
            >
              {saving && <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />}
              <span>
                {saving
                  ? renderProgress
                    ? `Merender & Tambahkan (${renderProgress.pct}%)`
                    : 'Menyimpan ke Partbook...'
                  : isBomOnlyMode
                  ? `Masukkan ${selectedBomCount} Part ke Daftar`
                  : targetMode === 'update_active'
                  ? 'Perbarui & Simpan'
                  : `Tambahkan ke Grup ${selectedGroupCode}`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

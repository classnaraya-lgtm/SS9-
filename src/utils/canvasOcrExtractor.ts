import { createWorker, OEM, PSM, type Block, type Worker } from 'tesseract.js';
import { PartCalloutHotspot } from '../types';
import {
  ExtractedBomDraft,
  NormalizedCropRect,
  parsePartbookLinesToBom,
} from './pdfPartbookExtractor';

export interface CanvasOcrExtractionResult {
  rawText: string;
  suggestedSubgroup: string;
  suggestedTitle: string;
  bomRows: ExtractedBomDraft[];
  rawLineCount: number;
}

interface OcrWordBox {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  h: number;
}

interface ReconstructedRow {
  avgY: number;
  text: string;
  words: OcrWordBox[];
}

let cachedWorkerPromise: Promise<Worker> | null = null;
let activeProgressCallback: ((pct: number, status: string) => void) | null = null;

function resolveSameOriginPath(path: string): string {
  if (typeof window === 'undefined') return path;
  return new URL(path, window.location.origin).href;
}

async function getOcrWorker(): Promise<Worker> {
  if (!cachedWorkerPromise) {
    cachedWorkerPromise = (async () => {
      const worker = await createWorker('eng', OEM.LSTM_ONLY, {
        workerPath: resolveSameOriginPath('/tesseract/worker.min.js'),
        corePath: resolveSameOriginPath('/tesseract/tesseract-core-lstm.wasm.js'),
        langPath: resolveSameOriginPath('/tesseract'),
        workerBlobURL: false,
        errorHandler: (err) => {
          cachedWorkerPromise = null;
          console.warn('Tesseract OCR worker error:', err);
        },
        logger: (m) => {
          if (!activeProgressCallback) return;
          const pct = Math.round((typeof m.progress === 'number' ? m.progress : 0) * 100);
          activeProgressCallback(pct, m.status || 'Memproses OCR...');
        },
      });
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        preserve_interword_spaces: '1',
      });
      return worker;
    })().catch((err) => {
      cachedWorkerPromise = null;
      throw err;
    });
  }
  return cachedWorkerPromise;
}

function isCompactMemoryDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isTouchMac = /Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1;
  return /iPad|iPhone|iPod|Android/i.test(ua) || isTouchMac;
}

export async function terminateOcrWorker(): Promise<void> {
  activeProgressCallback = null;
  if (!cachedWorkerPromise) return;
  const pending = cachedWorkerPromise;
  cachedWorkerPromise = null;
  try {
    const worker = await pending;
    await worker.terminate();
  } catch {
    // Ignore termination errors on teardown
  }
}

function releaseCanvasMemory(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore
  }
}

function buildPreparedOcrCanvas(
  sourceCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): HTMLCanvasElement {
  const longestSide = Math.max(sw, sh);
  const compact = isCompactMemoryDevice();
  // Cap iPad/mobile OCR canvas to ~2200px (~19 MB RGBA instead of ~46 MB RGBA) to avoid iPadOS tab reloads
  const targetDim = compact ? 2000 : 2600;
  const maxDim = compact ? 2200 : 3000;
  const desiredUpscale = longestSide < targetDim ? Math.min(2.2, targetDim / Math.max(1, longestSide)) : 1;
  const scale = Math.min(desiredUpscale, maxDim / Math.max(1, longestSide));

  const dw = Math.max(16, Math.round(sw * scale));
  const dh = Math.max(16, Math.round(sh * scale));
  const pad = 12;

  const offscreen = document.createElement('canvas');
  offscreen.width = dw + pad * 2;
  offscreen.height = dh + pad * 2;
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context tidak tersedia untuk OCR.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, offscreen.width, offscreen.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if ('filter' in ctx) {
    ctx.filter = 'grayscale(100%) contrast(115%)';
  }
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, pad, pad, dw, dh);
  return offscreen;
}

function reconstructRowsFromBlocks(
  blocks: Block[] | null | undefined,
  fallbackText: string
): { rawText: string; rows: ReconstructedRow[]; imgHeight: number } {
  const words: OcrWordBox[] = [];
  let maxY1 = 0;

  if (blocks && blocks.length > 0) {
    for (const block of blocks) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          for (const wd of line.words || []) {
            const cleaned = (wd.text || '')
              .replace(/[|¦]/g, ' ')
              .trim();
            if (!cleaned) continue;
            const h = Math.max(1, wd.bbox.y1 - wd.bbox.y0);
            if (wd.bbox.y1 > maxY1) maxY1 = wd.bbox.y1;
            words.push({
              text: cleaned,
              x0: wd.bbox.x0,
              y0: wd.bbox.y0,
              x1: wd.bbox.x1,
              y1: wd.bbox.y1,
              h,
            });
          }
        }
      }
    }
  }

  if (words.length === 0) {
    const fallback = (fallbackText || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n');
    return { rawText: fallback, rows: [], imgHeight: maxY1 };
  }

  words.sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);

  const grouped: { anchorY: number; anchorH: number; sumY: number; words: OcrWordBox[] }[] = [];
  for (const wd of words) {
    const yc = (wd.y0 + wd.y1) / 2;
    const last = grouped[grouped.length - 1];
    if (last) {
      const pairH = Math.min(last.anchorH, wd.h);
      const localYTol = Math.max(5, Math.min(18, pairH * 0.50));
      if (Math.abs(last.anchorY - yc) <= localYTol) {
        last.words.push(wd);
        last.sumY += yc;
        last.anchorH = Math.max(last.anchorH, Math.min(wd.h, last.anchorH * 1.4));
        continue;
      }
    }
    grouped.push({ anchorY: yc, anchorH: wd.h, sumY: yc, words: [wd] });
  }

  const reconstructedRows: ReconstructedRow[] = grouped
    .map((row) => {
      row.words.sort((a, b) => a.x0 - b.x0);
      let lineStr = '';
      for (let i = 0; i < row.words.length; i += 1) {
        if (i > 0) {
          const prevW = row.words[i - 1];
          const currW = row.words[i];
          const gap = currW.x0 - prevW.x1;
          const localRefH = Math.max(6, Math.min(48, Math.min(prevW.h, currW.h)));
          lineStr += gap > Math.max(8, localRefH * 1.05) ? '\t' : ' ';
        }
        lineStr += row.words[i].text;
      }
      return {
        avgY: row.sumY / row.words.length,
        text: lineStr.trim(),
        words: row.words,
      };
    })
    .filter((r) => Boolean(r.text));

  return {
    rawText: reconstructedRows.map((r) => r.text).join('\n'),
    rows: reconstructedRows,
    imgHeight: maxY1,
  };
}

function scoreBomExtraction(rows: ExtractedBomDraft[]): number {
  let score = rows.length * 10;
  for (const r of rows) {
    if (r.description.trim().length >= 2) score += 8;
    if (r.qty.trim() && r.qty.trim() !== '1') score += 2;
    if (r.note.trim()) score += 2;
  }
  return score;
}

export async function runCanvasOcrAndParseBom(
  sourceCanvas: HTMLCanvasElement,
  options?: {
    crop?: NormalizedCropRect | null;
    defaultGroupCode?: string;
    onProgress?: (pct: number, status: string) => void;
  }
): Promise<CanvasOcrExtractionResult> {
  if (sourceCanvas.width < 10 || sourceCanvas.height < 10) {
    throw new Error('Gambar belum siap untuk dipindai OCR.');
  }

  const crop = options?.crop;
  const useCrop = Boolean(
    crop && (crop.x > 0.005 || crop.y > 0.005 || crop.w < 0.995 || crop.h < 0.995)
  );

  const sx = useCrop && crop ? Math.max(0, Math.round(crop.x * sourceCanvas.width)) : 0;
  const sy = useCrop && crop ? Math.max(0, Math.round(crop.y * sourceCanvas.height)) : 0;
  const sw =
    useCrop && crop
      ? Math.max(16, Math.min(sourceCanvas.width - sx, Math.round(crop.w * sourceCanvas.width)))
      : sourceCanvas.width;
  const sh =
    useCrop && crop
      ? Math.max(16, Math.min(sourceCanvas.height - sy, Math.round(crop.h * sourceCanvas.height)))
      : sourceCanvas.height;

  const defaultGroup = options?.defaultGroupCode ?? '01';
  activeProgressCallback = options?.onProgress ?? null;

  try {
    const worker = await getOcrWorker();

    const recognizePass = async (rx: number, ry: number, rw: number, rh: number) => {
      const prepared = buildPreparedOcrCanvas(sourceCanvas, rx, ry, rw, rh);
      const preparedHeight = prepared.height;
      try {
        const { data } = await worker.recognize(prepared, {}, { text: true, blocks: true });
        const reconstructed = reconstructRowsFromBlocks(data.blocks, data.text);
        const parsed = parsePartbookLinesToBom(reconstructed.rawText, defaultGroup);
        return {
          rawText: reconstructed.rawText,
          rows: reconstructed.rows,
          preparedHeight,
          parsed,
        };
      } finally {
        releaseCanvasMemory(prepared);
      }
    };

    let best = await recognizePass(sx, sy, sw, sh);
    let bestScore = scoreBomExtraction(best.parsed.bomRows);

    // If scanning a full page that contains both diagram & table and descriptions/qty look incomplete,
    // run a focused second pass strictly on the BOM table band without diagram graphics above.
    if (!useCrop && sh > 200) {
      const missingDescCount = best.parsed.bomRows.filter((r) => !r.description.trim()).length;
      const needsFocusedTablePass =
        best.parsed.bomRows.length === 0 ||
        (best.parsed.bomRows.length >= 2 && missingDescCount > best.parsed.bomRows.length * 0.45);

      if (needsFocusedTablePass) {
        let bandY0 = Math.round(sh * 0.42);
        let bandY1 = sh;

        // Narrow band around any detected header or part lines when present (excluding footer lines)
        const matchedRowYs = best.rows
          .filter((r) => {
            if (
              /[©®]|\b(copyright|printed|printout|scania\s+cv\s+ab|http|www\.)\b/i.test(r.text) ||
              /\b(page|hal\.?|halaman)\s*[:.]?\s*\d+\s*(?:\/|\bof\b|\bdari\b)/i.test(r.text)
            ) {
              return false;
            }
            return (
              /\b(index|seq\.?|po\.?|pos\.?|item|part\s*(?:no|n0|nu|num|number)?|designation|description|qty|q['’]?ty)\b/i.test(
                r.text
              ) || /\d[\d\s.\-/]{4,}\d/.test(r.text)
            );
          })
          .map((r) => r.avgY);
        if (matchedRowYs.length >= 2 && best.preparedHeight > 0) {
          const minNorm = Math.min(...matchedRowYs) / best.preparedHeight;
          const maxNorm = Math.max(...matchedRowYs) / best.preparedHeight;
          bandY0 = Math.max(0, Math.round((minNorm - 0.12) * sh));
          bandY1 = Math.min(sh, Math.round((maxNorm + 0.10) * sh));
        }

        const bandH = bandY1 - bandY0;
        if (bandH >= 80 && bandH < sh * 0.92) {
          const second = await recognizePass(0, bandY0, sw, bandH);
          const secondScore = scoreBomExtraction(second.parsed.bomRows);
          if (
            secondScore > bestScore &&
            second.parsed.bomRows.length >= best.parsed.bomRows.length
          ) {
            best = second;
            bestScore = secondScore;
          }
        }
      }
    }

    const rawLineCount = best.rawText
      ? best.rawText.split(/\r?\n/).filter(Boolean).length
      : 0;

    return {
      rawText: best.rawText,
      ...best.parsed,
      rawLineCount,
    };
  } catch (err) {
    if (cachedWorkerPromise) {
      const stale = cachedWorkerPromise;
      cachedWorkerPromise = null;
      void stale.then((w) => w.terminate().catch(() => undefined)).catch(() => undefined);
    }
    throw err;
  } finally {
    activeProgressCallback = null;
  }
}

export async function renderImageBlobToCanvas(
  blob: Blob,
  canvas: HTMLCanvasElement
): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca gambar dari Pratinjau / perangkat.'));
      el.src = objectUrl;
    });

    const maxDim = isCompactMemoryDevice() ? 2200 : 2600;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context tidak tersedia.');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);

    return { width: w, height: h };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface CalloutHotspotCandidate {
  spot: PartCalloutHotspot;
  score: number;
}

function cleanOcrCalloutToken(raw: string): string {
  return raw
    .trim()
    .replace(/^[([{#*•·\-–—\s]+|[)\]}.,:;#*•·\-–—\s]+$/g, '')
    .toUpperCase();
}

function compactAlnumCalloutKey(raw: string): string {
  return cleanOcrCalloutToken(raw).replace(/[^A-Z0-9]/g, '');
}

function buildCalloutOcrCanvas(
  sourceCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): HTMLCanvasElement {
  const longestSide = Math.max(sw, sh, 1);
  const compact = isCompactMemoryDevice();
  const targetDim = compact ? 2100 : 2600;
  const maxDim = compact ? 2200 : 2800;
  const desiredUpscale = longestSide < targetDim ? Math.min(3.2, targetDim / longestSide) : 1;
  const scale = Math.min(desiredUpscale, maxDim / longestSide);

  const dw = Math.max(16, Math.round(sw * scale));
  const dh = Math.max(16, Math.round(sh * scale));

  const offscreen = document.createElement('canvas');
  offscreen.width = dw;
  offscreen.height = dh;
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context tidak tersedia untuk OCR.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, dw, dh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if ('filter' in ctx) {
    ctx.filter = 'grayscale(100%) contrast(145%) brightness(105%)';
  }
  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, dw, dh);
  return offscreen;
}

const CALLOUT_PREV_PREFIX_BLOCKLIST = new Set([
  'FIG', 'PAGE', 'HAL', 'REV', 'GROUP', 'GRP', 'CAT', 'SEC', 'SECTION',
  'NO', 'QTY', 'M', 'R', 'X', 'PART', 'CODE', 'TYPE', 'SERIE', 'SERIES',
  'DC', 'DT', 'PDE', 'XPI', 'HPI', 'EURO', 'ISO', 'DIN', 'SAE', 'STEP',
  'SCALE', 'POS', 'PO', 'ITEM', 'REF', 'DWG', 'SHEET', 'MOD', 'VER',
]);

const CALLOUT_NEXT_UNIT_BLOCKLIST = new Set([
  'MM', 'CM', 'DM', 'KM', 'NM', 'KG', 'GR', 'G', 'MG', 'ML', 'CL', 'DL',
  'L', 'BAR', 'PSI', 'KPA', 'MPA', 'KW', 'HP', 'HZ', 'RPM', 'VDC', 'VAC',
  'V', 'A', 'W', 'OHM', 'DEG', 'PCS', 'PC', 'EA', 'SET', 'X', 'MIN', 'SEC',
]);

export async function detectOcrCalloutCandidates(
  sourceCanvas: HTMLCanvasElement,
  crop: NormalizedCropRect | null | undefined,
  bomPositions: string[],
  onProgressOrOptions?:
    | ((pct: number, label: string) => void)
    | {
        discoverNumericCallouts?: boolean;
        forceFullZoomScan?: boolean;
        onProgress?: (pct: number, label: string) => void;
      }
): Promise<CalloutHotspotCandidate[]> {
  const opts =
    typeof onProgressOrOptions === 'function'
      ? { onProgress: onProgressOrOptions }
      : onProgressOrOptions || {};
  const discoverNumericCallouts = opts.discoverNumericCallouts ?? true;
  const forceFullZoomScan = opts.forceFullZoomScan ?? bomPositions.length === 0;
  const onProgress = opts.onProgress;

  if (
    sourceCanvas.width < 16 ||
    sourceCanvas.height < 16 ||
    (bomPositions.length === 0 && !discoverNumericCallouts)
  ) {
    return [];
  }

  const exactPosMap = new Map<string, string>();
  const loosePosMap = new Map<string, string>();
  const compactPosMap = new Map<string, string>();
  const uniqueTargetPositions = new Set<string>();
  let hasPureNumericTarget = bomPositions.length === 0 && discoverNumericCallouts;

  for (const rawPos of bomPositions) {
    const clean = cleanOcrCalloutToken(rawPos);
    if (!clean) continue;
    const canonical = rawPos.trim();
    uniqueTargetPositions.add(canonical);
    exactPosMap.set(clean, canonical);
    if (/^\d+$/.test(clean)) {
      hasPureNumericTarget = true;
    }

    const stripped = clean.replace(/^0+(?=\d)/, '');
    if (stripped && !exactPosMap.has(stripped) && !loosePosMap.has(stripped)) {
      loosePosMap.set(stripped, canonical);
    }

    const compactKey = compactAlnumCalloutKey(clean);
    if (compactKey && !exactPosMap.has(compactKey) && !compactPosMap.has(compactKey)) {
      compactPosMap.set(compactKey, canonical);
    }
    const compactStripped = compactKey.replace(/^0+(?=\d)/, '');
    if (
      compactStripped &&
      !exactPosMap.has(compactStripped) &&
      !compactPosMap.has(compactStripped)
    ) {
      compactPosMap.set(compactStripped, canonical);
    }
  }
  if (exactPosMap.size === 0 && !discoverNumericCallouts) return [];

  const resolveOcrPosToken = (
    rawToken: string
  ): { originalPos: string; isExact: boolean; isDiscovered: boolean } | null => {
    const clean = cleanOcrCalloutToken(rawToken);
    if (!clean || clean.length > 12) return null;

    const exact = exactPosMap.get(clean);
    if (exact) return { originalPos: exact, isExact: true, isDiscovered: false };

    const stripped = clean.replace(/^0+(?=\d)/, '');
    if (stripped) {
      const hit = exactPosMap.get(stripped) ?? loosePosMap.get(stripped);
      if (hit) return { originalPos: hit, isExact: false, isDiscovered: false };
    }

    const compactKey = compactAlnumCalloutKey(clean);
    if (compactKey) {
      const compactHit =
        exactPosMap.get(compactKey) ??
        loosePosMap.get(compactKey) ??
        compactPosMap.get(compactKey);
      if (compactHit) return { originalPos: compactHit, isExact: false, isDiscovered: false };

      const compactStripped = compactKey.replace(/^0+(?=\d)/, '');
      if (compactStripped) {
        const hitStripped =
          exactPosMap.get(compactStripped) ??
          loosePosMap.get(compactStripped) ??
          compactPosMap.get(compactStripped);
        if (hitStripped) return { originalPos: hitStripped, isExact: false, isDiscovered: false };
      }
    }

    // Safe digit lookalike fallback strictly for short tokens when numeric callouts exist
    if (hasPureNumericTarget && clean.length <= 5) {
      const fixedDigits = clean
        .replace(/[OQ]/g, '0')
        .replace(/[IL|]/g, '1');
      if (/^\d+$/.test(fixedDigits)) {
        const strippedFixed = fixedDigits.replace(/^0+(?=\d)/, '');
        if (fixedDigits !== clean) {
          const digitHit =
            exactPosMap.get(fixedDigits) ??
            exactPosMap.get(strippedFixed) ??
            loosePosMap.get(strippedFixed);
          if (digitHit) return { originalPos: digitHit, isExact: false, isDiscovered: false };
        }
        // Free numeric callout discovery (1..999) even when no BOM row exists yet
        if (discoverNumericCallouts && /^[1-9]\d{0,2}$/.test(strippedFixed)) {
          const val = parseInt(strippedFixed, 10);
          if (val >= 1 && val <= 999) {
            return { originalPos: String(val), isExact: fixedDigits === clean, isDiscovered: true };
          }
        }
      }
    }

    // Direct free numeric callout discovery (1..999)
    if (discoverNumericCallouts && /^0*[1-9]\d{0,2}$/.test(clean)) {
      const val = parseInt(clean, 10);
      if (val >= 1 && val <= 999) {
        return { originalPos: String(val), isExact: true, isDiscovered: true };
      }
    }

    return null;
  };

  const useCrop = Boolean(
    crop && (crop.x > 0.005 || crop.y > 0.005 || crop.w < 0.995 || crop.h < 0.995)
  );
  const sx = useCrop && crop ? Math.max(0, Math.round(crop.x * sourceCanvas.width)) : 0;
  const sy = useCrop && crop ? Math.max(0, Math.round(crop.y * sourceCanvas.height)) : 0;
  const sw =
    useCrop && crop
      ? Math.max(16, Math.min(sourceCanvas.width - sx, Math.round(crop.w * sourceCanvas.width)))
      : sourceCanvas.width;
  const sh =
    useCrop && crop
      ? Math.max(16, Math.min(sourceCanvas.height - sy, Math.round(crop.h * sourceCanvas.height)))
      : sourceCanvas.height;

  const bestByPos = new Map<string, CalloutHotspotCandidate>();

  const worker = await getOcrWorker();
  await worker.setParameters({
    tessedit_pageseg_mode: PSM.SPARSE_TEXT,
    preserve_interword_spaces: '1',
    tessedit_char_whitelist: '',
  });

  const scanRegion = async (
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    tileScoreBonus: number,
    isNumericWhitelistPass = false
  ) => {
    const prepared = buildCalloutOcrCanvas(sourceCanvas, rx, ry, rw, rh);
    try {
      const { data } = await worker.recognize(prepared, {}, { text: true, blocks: true });
      const blocks = data.blocks || [];

      for (const block of blocks) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            const rawWords = line.words || [];
            const hasLongPartNumberOnLine = rawWords.some((w) => {
              const cleaned = cleanOcrCalloutToken(w.text || '').replace(/[^A-Z0-9]/g, '');
              return cleaned.length >= 5 && /\d{5,}/.test(cleaned);
            });
            const alphaWords = rawWords.filter((w) => {
              const txt = (w.text || '').trim();
              if (!txt || !/[A-Z]{3,}/i.test(txt) || /\d/.test(txt)) return false;
              const resolved = resolveOcrPosToken(txt);
              return !resolved || resolved.isDiscovered;
            }).length;

            // Build merged candidates when OCR splits multi-digit callouts (e.g. "1"+"4" -> "14", "1"+"0"+"2" -> "102")
            interface WordCandidate {
              text: string;
              x0: number;
              y0: number;
              x1: number;
              y1: number;
              wordIdxStart: number;
              wordIdxEnd: number;
            }
            const candidates: WordCandidate[] = rawWords.map((w, idx) => ({
              text: (w.text || '').trim(),
              x0: w.bbox.x0,
              y0: w.bbox.y0,
              x1: w.bbox.x1,
              y1: w.bbox.y1,
              wordIdxStart: idx,
              wordIdxEnd: idx,
            }));

            for (let wi = 0; wi < rawWords.length - 1; wi += 1) {
              const first = rawWords[wi];
              const firstText = (first.text || '').trim();
              if (!firstText || firstText.length > 4 || !/^[0-9A-Z\-]{1,4}$/i.test(firstText)) {
                continue;
              }
              let accText = firstText;
              let minX0 = first.bbox.x0;
              let minY0 = first.bbox.y0;
              let maxX1 = first.bbox.x1;
              let maxY1 = first.bbox.y1;
              let prevWord = first;

              for (let wj = wi + 1; wj < Math.min(rawWords.length, wi + 5); wj += 1) {
                const nextWord = rawWords[wj];
                const nextText = (nextWord.text || '').trim();
                if (!nextText || nextText.length > 4 || !/^[0-9A-Z\-]{1,4}$/i.test(nextText)) {
                  break;
                }
                const ha = Math.max(4, prevWord.bbox.y1 - prevWord.bbox.y0);
                const hb = Math.max(4, nextWord.bbox.y1 - nextWord.bbox.y0);
                const gapX = nextWord.bbox.x0 - prevWord.bbox.x1;
                const dy = Math.abs(
                  (prevWord.bbox.y0 + prevWord.bbox.y1) / 2 -
                    (nextWord.bbox.y0 + nextWord.bbox.y1) / 2
                );
                const maxH = Math.max(ha, hb);
                if (dy > maxH * 0.45 || gapX < -maxH * 0.25 || gapX > maxH * 0.75) {
                  break;
                }
                accText += nextText;
                minX0 = Math.min(minX0, nextWord.bbox.x0);
                minY0 = Math.min(minY0, nextWord.bbox.y0);
                maxX1 = Math.max(maxX1, nextWord.bbox.x1);
                maxY1 = Math.max(maxY1, nextWord.bbox.y1);
                if (accText.length <= 12) {
                  candidates.push({
                    text: accText,
                    x0: minX0,
                    y0: minY0,
                    x1: maxX1,
                    y1: maxY1,
                    wordIdxStart: wi,
                    wordIdxEnd: wj,
                  });
                }
                prevWord = nextWord;
              }
            }

            for (const wd of candidates) {
              const rawWord = wd.text;
              if (!rawWord) continue;
              if (/^(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d+:\d+)$/.test(rawWord.trim())) {
                continue;
              }

              const prevRawToken =
                wd.wordIdxStart > 0
                  ? cleanOcrCalloutToken(rawWords[wd.wordIdxStart - 1]?.text || '')
                  : '';
              const nextRawToken =
                wd.wordIdxEnd + 1 < rawWords.length
                  ? cleanOcrCalloutToken(rawWords[wd.wordIdxEnd + 1]?.text || '')
                  : '';

              const subTokens = /[\/,]/.test(rawWord) ? rawWord.split(/[\/,]/) : [rawWord];
              for (let sIdx = 0; sIdx < subTokens.length; sIdx += 1) {
                const subRaw = subTokens[sIdx];
                const clean = cleanOcrCalloutToken(subRaw);
                if (!clean || clean.length > 12) continue;

                const resolved = resolveOcrPosToken(subRaw);
                if (!resolved) continue;

                // Skip engineering unit labels (e.g. 50MM, M10x20) unless explicitly present in BOM exact targets
                if (
                  !exactPosMap.has(clean) &&
                  /^(\d+(\.\d+)?(MM|CM|DM|KM|NM|KG|BAR|PSI|KPA|MPA|KW|HP|HZ|RPM|OHM)|M\d+[X×]\d+)$/i.test(
                    clean
                  )
                ) {
                  continue;
                }

                // For free-discovered callouts (not in BOM yet), guard against prose/dimension/table noise
                if (resolved.isDiscovered) {
                  if (hasLongPartNumberOnLine || alphaWords >= 2) continue;
                  if (prevRawToken && CALLOUT_PREV_PREFIX_BLOCKLIST.has(prevRawToken)) continue;
                  if (nextRawToken && CALLOUT_NEXT_UNIT_BLOCKLIST.has(nextRawToken)) continue;
                }

                const { originalPos, isExact } = resolved;
                const bw = Math.max(4, wd.x1 - wd.x0);
                const bh = Math.max(4, wd.y1 - wd.y0);
                const subCenterX =
                  subTokens.length === 1
                    ? (wd.x0 + wd.x1) / 2
                    : wd.x0 + ((sIdx + 0.5) / subTokens.length) * bw;
                const centerY = (wd.y0 + wd.y1) / 2;

                // Map from tile coordinates back into full-crop [0..100%] coordinates
                const absCanvasX = rx + (subCenterX / prepared.width) * rw;
                const absCanvasY = ry + (centerY / prepared.height) * rh;
                const xPercent = ((absCanvasX - sx) / sw) * 100;
                const yPercent = ((absCanvasY - sy) / sh) * 100;
                if (xPercent < 1.5 || xPercent > 98.5 || yPercent < 1.5 || yPercent > 98.5) {
                  continue;
                }

                const fullCropWordH = (bh / prepared.height) * rh;
                const fullCropWordW = (bw / prepared.width) * rw;
                // Skip huge decorative/title numbers or tiny 1-2px dust artifacts on free discovery
                if (resolved.isDiscovered) {
                  if (fullCropWordH < 5 || fullCropWordH > sh * 0.08 || fullCropWordW > sw * 0.14) {
                    continue;
                  }
                }

                const rawSizePct = (fullCropWordH / sw) * 100 * 1.15;
                const sizePercent = Math.round(Math.max(1.0, Math.min(5.0, rawSizePct)) * 100) / 100;

                const isolationBonus = rawWords.length === 1 && alphaWords === 0 ? 3 : 0;
                const prosePenalty = alphaWords >= 2 ? -4 : 0;
                const edgePenalty =
                  yPercent < 4 || yPercent > 96 || xPercent < 3 || xPercent > 97 ? -1.5 : 0;
                const baseWeight = resolved.isDiscovered
                  ? isNumericWhitelistPass
                    ? 4
                    : 5
                  : isExact
                  ? 6
                  : 4;
                const score = baseWeight + isolationBonus + prosePenalty + edgePenalty + tileScoreBonus;

                if (resolved.isDiscovered && score < 3.5) continue;

                const existing = bestByPos.get(originalPos);
                if (!existing || score > existing.score) {
                  bestByPos.set(originalPos, {
                    score,
                    spot: {
                      pos: originalPos,
                      xPercent: Math.round(xPercent * 10) / 10,
                      yPercent: Math.round(yPercent * 10) / 10,
                      sizePercent,
                    },
                  });
                }
              }
            }
          }
        }
      }
    } finally {
      releaseCanvasMemory(prepared);
    }
  };

  try {
    onProgress?.(84, 'Memindai semua angka Callout pada diagram...');
    await scanRegion(sx, sy, sw, sh, 0, false);

    const hasMissingKnownTargets = () =>
      Array.from(uniqueTargetPositions).some((pos) => !bestByPos.has(pos));
    const shouldKeepZooming = () => forceFullZoomScan || hasMissingKnownTargets();

    // Pass 2: 2x2 overlapping tiles
    if (shouldKeepZooming() && sw >= 200 && sh >= 200) {
      const tiles2x2: Array<[number, number, number, number]> = [
        [sx, sy, Math.round(sw * 0.56), Math.round(sh * 0.56)],
        [sx + Math.round(sw * 0.44), sy, Math.round(sw * 0.56), Math.round(sh * 0.56)],
        [sx, sy + Math.round(sh * 0.44), Math.round(sw * 0.56), Math.round(sh * 0.56)],
        [
          sx + Math.round(sw * 0.44),
          sy + Math.round(sh * 0.44),
          Math.round(sw * 0.56),
          Math.round(sh * 0.56),
        ],
      ];

      for (let t = 0; t < tiles2x2.length; t += 1) {
        if (!shouldKeepZooming()) break;
        const [tx, ty, tw, th] = tiles2x2[t];
        const clampedW = Math.max(16, Math.min(sourceCanvas.width - tx, tw));
        const clampedH = Math.max(16, Math.min(sourceCanvas.height - ty, th));
        onProgress?.(86 + t * 2, `Zoom zona ${t + 1}/4 memindai angka Callout...`);
        await scanRegion(tx, ty, clampedW, clampedH, 1.5, false);
      }
    }

    // Pass 3: 3x3 high-zoom overlapping tiles with targeted character whitelist for tiny/missed callouts
    if (shouldKeepZooming() && sw >= 320 && sh >= 320) {
      const missingTargets = Array.from(uniqueTargetPositions).filter((pos) => !bestByPos.has(pos));
      const whitelistChars = new Set<string>(
        discoverNumericCallouts ? ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] : []
      );
      for (const pos of missingTargets) {
        for (const ch of pos.trim()) {
          if (/[0-9A-Za-z\-/]/.test(ch)) {
            whitelistChars.add(ch.toUpperCase());
            if (/[A-Za-z]/.test(ch)) {
              whitelistChars.add(ch.toLowerCase());
            }
          }
        }
      }

      if (whitelistChars.size > 0) {
        await worker.setParameters({
          tessedit_pageseg_mode: PSM.SPARSE_TEXT,
          preserve_interword_spaces: '1',
          tessedit_char_whitelist: Array.from(whitelistChars).join(''),
        });

        const tileW3 = Math.round(sw * 0.40);
        const tileH3 = Math.round(sh * 0.40);
        const steps = [0, 0.30, 0.60];
        let tileIdx = 0;
        for (const ryFrac of steps) {
          for (const rxFrac of steps) {
            if (!shouldKeepZooming()) break;
            tileIdx += 1;
            const tx = sx + Math.round(sw * rxFrac);
            const ty = sy + Math.round(sh * ryFrac);
            const clampedW = Math.max(16, Math.min(sourceCanvas.width - tx, tileW3));
            const clampedH = Math.max(16, Math.min(sourceCanvas.height - ty, tileH3));
            onProgress?.(
              Math.min(98, 93 + Math.floor((tileIdx / 9) * 5)),
              `Zoom detail (${tileIdx}/9) menangkap angka kecil...`
            );
            await scanRegion(tx, ty, clampedW, clampedH, 2.2, true);
          }
          if (!shouldKeepZooming()) break;
        }
      }
    }
  } finally {
    await worker
      .setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        preserve_interword_spaces: '1',
        tessedit_char_whitelist: '',
      })
      .catch(() => undefined);
  }

  return Array.from(bestByPos.values());
}

export async function extractCanvasCalloutHotspots(
  sourceCanvas: HTMLCanvasElement,
  crop: NormalizedCropRect | null | undefined,
  bomPositions: string[],
  onProgressOrOptions?:
    | ((pct: number, label: string) => void)
    | {
        discoverNumericCallouts?: boolean;
        forceFullZoomScan?: boolean;
        onProgress?: (pct: number, label: string) => void;
      }
): Promise<PartCalloutHotspot[]> {
  const candidates = await detectOcrCalloutCandidates(
    sourceCanvas,
    crop,
    bomPositions,
    onProgressOrOptions
  );
  return candidates.map((c) => c.spot);
}

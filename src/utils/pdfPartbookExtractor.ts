import { ES_NEXT_POLYFILL_SNIPPET } from './esNextPolyfills';
import * as pdfjsLib from 'pdfjs-dist';
import { OPS, Util } from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  compressCanvasToWebpDataUrl,
  sanitizeSvgToDataUrl,
} from '../services/portalService';
import { isSvgWrappingOnlyRasterImage } from './rasterToVectorSvg';
import { PartCalloutHotspot } from '../types';

function resolvePolyfilledPdfWorkerSrc(rawWorkerUrl: string): string {
  if (typeof window === 'undefined') return rawWorkerUrl;
  const absWorkerUrl = new URL(rawWorkerUrl, window.location.origin).href;
  if (
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return absWorkerUrl;
  }
  try {
    const bootstrapCode =
      `${ES_NEXT_POLYFILL_SNIPPET}\n` +
      `const workerMod = await import(${JSON.stringify(absWorkerUrl)});\n` +
      `export const WorkerMessageHandler = workerMod.WorkerMessageHandler;\n`;
    const blob = new Blob([bootstrapCode], { type: 'text/javascript' });
    return URL.createObjectURL(blob);
  } catch {
    return absWorkerUrl;
  }
}

if (typeof window !== 'undefined' && typeof pdfjsWorkerUrl === 'string') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = resolvePolyfilledPdfWorkerSrc(pdfjsWorkerUrl);
}

export interface PdfBookmarkItem {
  id: string;
  title: string;
  pageNumber: number;
  level: number;
}

export interface LoadedPdfSession {
  pdfDoc: PDFDocumentProxy;
  numPages: number;
  bookmarks: PdfBookmarkItem[];
  cleanup: () => void;
}

export interface NormalizedCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ExtractedBomDraft {
  id: string;
  selected: boolean;
  pos: string;
  partNumber: string;
  description: string;
  qty: string;
  supersession: string;
  note: string;
}

export interface PdfPageTextExtraction {
  rawText: string;
  suggestedSubgroup: string;
  suggestedTitle: string;
  bomRows: ExtractedBomDraft[];
  totalPageTextItems: number;
  matchedCropTextItems: number;
  rawLineCount: number;
}

async function resolveOutlineDestToPage(
  pdfDoc: PDFDocumentProxy,
  dest: unknown
): Promise<number | null> {
  try {
    let resolvedDest: unknown = dest;
    if (typeof dest === 'string') {
      resolvedDest = await pdfDoc.getDestination(dest);
    }
    if (!Array.isArray(resolvedDest) || resolvedDest.length === 0) return null;
    const ref = resolvedDest[0];
    if (typeof ref === 'number') {
      return ref + 1;
    }
    if (ref && typeof ref === 'object') {
      const pageIndex = await pdfDoc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
      return pageIndex + 1;
    }
    return null;
  } catch {
    return null;
  }
}

async function flattenOutline(
  pdfDoc: PDFDocumentProxy,
  items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>>,
  level = 0,
  out: PdfBookmarkItem[] = [],
  maxItems = 350
): Promise<PdfBookmarkItem[]> {
  if (!items || out.length >= maxItems) return out;
  for (let i = 0; i < items.length; i += 1) {
    if (out.length >= maxItems) break;
    const item = items[i];
    const pageNumber = item.dest ? await resolveOutlineDestToPage(pdfDoc, item.dest) : null;
    if (item.title && pageNumber && pageNumber >= 1 && pageNumber <= pdfDoc.numPages) {
      out.push({
        id: `bm_${level}_${out.length}_${pageNumber}`,
        title: item.title.trim(),
        pageNumber,
        level,
      });
    }
    if (item.items && item.items.length > 0 && level < 3) {
      await flattenOutline(pdfDoc, item.items, level + 1, out, maxItems);
    }
  }
  return out;
}

interface MuPdfSessionEntry {
  file: File;
  mupdfModule?: typeof import('mupdf');
  mupdfDocPromise?: Promise<import('mupdf').Document>;
}

const sourcePdfSessionMap = new WeakMap<PDFDocumentProxy, MuPdfSessionEntry>();
let sharedMuPdfPromise: Promise<typeof import('mupdf')> | null = null;

async function loadMuPdf(): Promise<typeof import('mupdf')> {
  if (!sharedMuPdfPromise) {
    sharedMuPdfPromise = import('mupdf')
      .then((mod) => {
        try {
          // Suppress benign internal C PDF parser warnings (e.g. "closepath with no current point")
          mod.setLog?.({ warning: () => {}, error: () => {} });
        } catch {
          // Ignore setLog errors on older runtimes
        }
        return mod;
      })
      .catch((err) => {
        sharedMuPdfPromise = null;
        throw err;
      });
  }
  return sharedMuPdfPromise;
}

async function getOrOpenMuPdfDocument(
  pdfDoc: PDFDocumentProxy
): Promise<{ mupdf: typeof import('mupdf'); doc: import('mupdf').Document } | null> {
  const entry = sourcePdfSessionMap.get(pdfDoc);
  if (!entry) return null;
  const mupdf = entry.mupdfModule ?? (await loadMuPdf());
  entry.mupdfModule = mupdf;
  if (!entry.mupdfDocPromise) {
    entry.mupdfDocPromise = entry.file
      .arrayBuffer()
      .then((buf) => mupdf.Document.openDocument(buf, 'application/pdf'))
      .catch((err) => {
        entry.mupdfDocPromise = undefined;
        throw err;
      });
  }
  const doc = await entry.mupdfDocPromise;
  return { mupdf, doc };
}

export async function loadPdfDocument(file: File): Promise<LoadedPdfSession> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const loadingTask = pdfjsLib.getDocument({
      url: objectUrl,
      disableAutoFetch: true,
      disableStream: false,
    });
    const pdfDoc = await loadingTask.promise;
    sourcePdfSessionMap.set(pdfDoc, { file });
    const outline = await pdfDoc.getOutline().catch(() => []);
    const bookmarks = await flattenOutline(pdfDoc, outline || []);

    return {
      pdfDoc,
      numPages: pdfDoc.numPages,
      bookmarks,
      cleanup: () => {
        const entry = sourcePdfSessionMap.get(pdfDoc);
        sourcePdfSessionMap.delete(pdfDoc);
        if (entry?.mupdfDocPromise) {
          void entry.mupdfDocPromise
            .then((muDoc) => {
              try {
                muDoc.destroy();
              } catch {
                // Ignore already-destroyed MuPDF document
              }
            })
            .catch(() => undefined);
        }
        void loadingTask.destroy().catch(() => undefined);
        URL.revokeObjectURL(objectUrl);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export async function renderPdfPageToCanvas(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  desiredScale = 2.2,
  activeRenderTaskRef?: { current: RenderTask | null }
): Promise<{ width: number; height: number }> {
  if (activeRenderTaskRef?.current) {
    try {
      activeRenderTaskRef.current.cancel();
    } catch {
      // Ignore already-completed task cancellation
    }
    activeRenderTaskRef.current = null;
  }

  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isCompactMem =
    typeof navigator !== 'undefined' &&
    (/iPad|iPhone|iPod|Android/i.test(ua) ||
      (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1));
  const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
  const dprBoost = Math.min(1.5, Math.max(1, dpr * 0.8));
  // Keep canvas within safe Safari/iPad memory limits while rendering crisp Retina lines & callouts
  const maxAllowedDim = isCompactMem ? 2200 : 3000;
  const maxScaleForDevice = maxAllowedDim / Math.max(baseViewport.width, baseViewport.height, 1);
  const effectiveScale = Math.max(0.5, Math.min(desiredScale * dprBoost, maxScaleForDevice));

  // Prefer MuPDF (same core engine as WPS Office) when available for crisp CAD strokes & fonts
  try {
    const muHandle = await getOrOpenMuPdfDocument(pdfDoc);
    if (muHandle) {
      const { mupdf, doc } = muHandle;
      const pageIdx = Math.max(0, Math.min(doc.countPages() - 1, pageNumber - 1));
      const muPage = doc.loadPage(pageIdx);
      let dl: import('mupdf').DisplayList | null = null;
      let pix: import('mupdf').Pixmap | null = null;
      let drawDev: import('mupdf').DrawDevice | null = null;
      try {
        const b = muPage.getBounds();
        const bx0 = Number(b[0] ?? 0);
        const by0 = Number(b[1] ?? 0);
        const pageW = Math.max(1, Number(b[2] ?? 600) - bx0);
        const pageH = Math.max(1, Number(b[3] ?? 800) - by0);
        const muMaxScale = maxAllowedDim / Math.max(pageW, pageH, 1);
        const muScale = Math.max(0.5, Math.min(desiredScale * dprBoost, muMaxScale));
        const targetW = Math.max(1, Math.floor(pageW * muScale));
        const targetH = Math.max(1, Math.floor(pageH * muScale));

        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Canvas 2D context tidak tersedia.');
        }

        dl = muPage.toDisplayList(true);
        pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, targetW, targetH], true);
        pix.clear(255);
        drawDev = new mupdf.DrawDevice(
          mupdf.Matrix.concat(
            mupdf.Matrix.translate(-bx0, -by0),
            mupdf.Matrix.scale(targetW / pageW, targetH / pageH)
          ),
          pix
        );
        dl.run(drawDev, mupdf.Matrix.identity);
        drawDev.close();
        drawDev.destroy();
        drawDev = null;

        const rawPixels = pix.getPixels();
        const rgba = new Uint8ClampedArray(rawPixels);
        const imgData = new ImageData(rgba, targetW, targetH);
        ctx.putImageData(imgData, 0, 0);
        return { width: targetW, height: targetH };
      } finally {
        try {
          drawDev?.destroy();
        } catch {
          // Ignore
        }
        try {
          pix?.destroy();
        } catch {
          // Ignore
        }
        try {
          dl?.destroy();
        } catch {
          // Ignore
        }
        try {
          muPage.destroy();
        } catch {
          // Ignore
        }
      }
    }
  } catch (muErr) {
    console.warn('MuPDF page preview fallback to PDF.js:', muErr);
  }

  const viewport = page.getViewport({ scale: effectiveScale });
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context tidak tersedia.');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const renderTask = page.render({
    canvas,
    canvasContext: ctx,
    viewport,
  });

  if (activeRenderTaskRef) {
    activeRenderTaskRef.current = renderTask;
  }

  await renderTask.promise;
  if (activeRenderTaskRef && activeRenderTaskRef.current === renderTask) {
    activeRenderTaskRef.current = null;
  }

  return { width: canvas.width, height: canvas.height };
}

interface TextCell {
  str: string;
  x: number;
  y: number;
  width: number;
  charHeight: number;
}

function normalizePdfTextStr(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u00A0\u3000]/g, ' ')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

function cleanPartToken(raw: string): string {
  return normalizePdfTextStr(raw)
    .trim()
    .replace(/^[([{"'`|.,;:*•·\-–—_/\\!~°]+|[)\]}"'`|.,;:*•·\-–—_/\\!~°]+$/g, '')
    .toUpperCase();
}

function cleanPosCandidate(raw: string): string | null {
  const trimmed = normalizePdfTextStr(raw).trim();
  const match = trimmed.match(
    /^[(\[|*•·]?([A-Za-z0-9]{1,8}(?:[-/.][A-Za-z0-9]{1,4})?)[)\].:;,|*-]?$/
  );
  if (!match) return null;
  const candidate = match[1].toUpperCase();
  if (!/\d/.test(candidate)) return null;
  if (/^\d+$/.test(candidate)) {
    const numPart = parseInt(candidate, 10);
    if (Number.isNaN(numPart) || numPart < 0 || numPart > 9999) return null;
  }
  return candidate;
}

function isOcrOneLookalikeToken(raw: string): boolean {
  const t = normalizePdfTextStr(raw).trim();
  return /^[(\[|*•·]?(?:l|!|\|)[)\].:;,|*-]?$/.test(t);
}

function isLikelyPdfFooterLine(line: string): boolean {
  const n = normalizePdfTextStr(line).trim();
  if (!n) return true;

  // Copyright, legal, manufacturer & location footers
  if (
    /[©®]|\bcopyright\b|\ball\s+rights\s+reserved\b|\bhak\s+cipta\b|\bscania\s+cv\s+ab\b|\bs[oö]dert[aä]lje\b/i.test(
      n
    )
  ) {
    return true;
  }

  // Printout / export / timestamp / publication footers
  if (
    /\b(printed|printout|print\s*date|print\s*time|generated\s+on|exported\s+on|dicetak|cetak\s+tanggal)\b/i.test(
      n
    )
  ) {
    return true;
  }

  // URLs, emails, PDF filenames
  if (/https?:\/\/|\bwww\.[a-z0-9-]+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\.pdf\b/i.test(n)) {
    return true;
  }

  // Explicit pagination footers (e.g. "Page 12 / 145", "Page 1 of 20", "Page 1(2)", "Hal. 3 dari 10")
  if (
    /\b(page|hal\.?|halaman|sheet|sida)\s*[:.]?\s*\d{1,4}\s*(?:\/|\bof\b|\bdari\b|\bav\b|\()\s*\d{1,4}\)?/i.test(
      n
    ) ||
    /^(?:page|hal\.?|halaman|sheet)\s*[:.]?\s*\d+\b/i.test(n)
  ) {
    return true;
  }

  // VIN / Chassis range / Serial / Document metadata banners (not part descriptions)
  if (
    /\b(chassis\s*(?:no|nu|nr|number|range|id)|chassis\s*[:#=-]?\s*\d{5,}\s*[-–—]\s*\d{5,}|vin\s*(?:no|nr|code)?\s*[:#=-]|serial\s*(?:no|nu|nr|number)\s*[:#=-]|s\s*[/.]?\s*n\s*[:#=-]\s*[A-Z0-9-]{4,}|publication\s*(?:no|id|date)|document\s*(?:no|id)|doc\.?\s*(?:no|id))\b/i.test(
      n
    )
  ) {
    return true;
  }

  // Phone / fax contact lines (e.g. "Tel. +46 8 553 810 00  Fax +46 8 553 810 01")
  if (
    /\b(?:tel|telephone|phone|fax)\.?\s*[:.]?\s*(?:\+\d{1,3}|\(\d{2,4}\)|\d{2,4}[\s-]\d{3,})/i.test(
      n
    )
  ) {
    return true;
  }

  // Multi-signal catalog/print footer (e.g. "Scania Multi 2026-12-10 Doc. REF12345" or "Rev. 05 Edition 2026-03 Catalog 03G12345")
  const hasDate =
    /\b(?:19|20)\d{2}[-/.]\d{1,2}(?:[-/.]\d{1,2})?\b|\b\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)?\d{2}\b|\b(?:0?[1-9]|1[0-2])[-/.](?:19|20)\d{2}\b/.test(
      n
    );
  const hasTime = /\b\d{1,2}:\d{2}(?::\d{2})?\b/.test(n);
  const hasDateOrTime = hasDate || hasTime;
  if (hasDate && hasTime) {
    return true;
  }

  const hasFooterMarker =
    /\b(page|hal\.?|halaman|scania|multi|catalog|catalogue|edition|rev\.?|doc\.?|ref\.?|vin|chassis|sweden|tel|fax)\b/i.test(
      n
    );
  if (hasDateOrTime && hasFooterMarker) {
    return true;
  }

  // Line containing slash page ratio (e.g. "12/145") plus footer marker
  if (/\b\d{1,4}\s*\/\s*\d{1,4}\b/.test(n) && hasFooterMarker) {
    return true;
  }

  // Partbook model/section/page footer (e.g. "SRT100S  Hydraulic System Assembly  8-43")
  if (
    /^[A-Z]{2,6}\d{2,4}[A-Z]?\s+[A-Za-z][A-Za-z0-9\s/&,().-]{3,60}\s+\d{1,2}-\d{1,4}$/.test(n) &&
    !/^\d{1,3}\s+/.test(n)
  ) {
    return true;
  }

  return false;
}

function isLikelyPartNumberToken(rawToken: string): boolean {
  const clean = cleanPartToken(rawToken);
  if (clean.length < 4 || clean.length > 22) return false;
  if (!/^[A-Z0-9][A-Z0-9.\-_/]*[A-Z0-9]$/.test(clean)) return false;

  const digitCount = (clean.match(/\d/g) || []).length;
  const letterCount = (clean.match(/[A-Z]/g) || []).length;

  // Exclude dates like 2024-05-12, 12.05.2026, 12/05/26, 03/2025, 2025-03, 2024-2026, or compact 20261210
  if (/^(19|20)\d{2}[-/.]\d{1,2}([-/.]\d{1,2})?$/.test(clean)) return false;
  if (/^\d{1,2}[-/.]\d{1,2}[-/.](19|20)?\d{2}$/.test(clean)) return false;
  if (/^(?:0?[1-9]|1[0-2])[-/.](?:19|20)\d{2}$/.test(clean)) return false;
  if (/^(?:19|20)\d{2}[-/](?:19|20)\d{2}$/.test(clean)) return false;
  if (/^(?:199\d|20[0-3]\d)(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(clean)) return false;

  // Exclude pagination ratios like 12/145 or 1/20
  if (/^\d{1,3}\/\d{1,4}$/.test(clean)) return false;

  if (letterCount === 0) {
    // Pure numeric (or digits + separators): require >= 5 digits so years (2024) and Qty/Pos are excluded
    return digitCount >= 5;
  }

  // Exclude technical units, metric bolt sizes & dimensions (e.g. 12V, 10A, 150MM, M12X150, 120X150X12).
  // Keep digit count bounded so long part numbers ending in A/V/W/L/C/F (e.g. 150106010181A, 160102160059A) are NOT dropped.
  if (
    /^\d{1,5}(?:\.\d{1,2})?(MM|CM|DM|KM|KG|GR|MG|ML|CL|DL|NM|BAR|PSI|RPM|VDC|VAC|KW|HP|HZ|AH|PCS|PC|EA|SET|BH|CC|DB)$/i.test(
      clean
    ) ||
    /^\d{1,4}(?:\.\d{1,2})?(V|W|A|L|C|F)$/i.test(clean)
  ) {
    return false;
  }
  if (/^M\d{1,2}(?:[.,]\d+)?X\d{1,4}(?:X\d{1,4})?$/i.test(clean)) {
    return false;
  }
  if (/^\d{1,3}(?:[.,]\d+)?X\d{1,3}(?:[.,]\d+)?(?:X\d{1,3})?$/i.test(clean)) {
    return false;
  }

  // Exclude 17-character VINs and engine/model/document identifiers
  if (clean.length === 17 && /^[A-HJ-NPR-Z0-9]{17}$/.test(clean) && letterCount >= 4 && digitCount >= 4) {
    return false;
  }
  if (/^(?:DOC|REF|CAT|REV|ED|VER|PDF|ISBN|ISSN|TEL|FAX)[-_/]?\d{2,8}$/i.test(clean)) {
    return false;
  }
  if (
    /^(EURO|TIER|STAGE|PAGE|HAL|FIG|POS|ITEM|GROUP|GRP|CAT|SC|DC|DT|PDE|HPI|XPI|OPTICRUISE|D|K|P|G|R|S|T)\d{1,3}$/i.test(
      clean
    )
  ) {
    return false;
  }

  if (digitCount >= 4) return true;
  if (digitCount >= 3 && clean.length >= 5 && (/[-_/X]/.test(clean) || letterCount >= 2)) {
    return true;
  }
  return false;
}

const SPACED_PART_PATTERNS: number[][] = [
  [1, 3, 3, 3], // Bosch 10-digit e.g. 0 445 120 215
  [4, 3, 3],    // 10-digit e.g. 0501 215 123
  [1, 3, 3],    // Scania 7-digit e.g. 1 849 394
  [3, 4],       // Scania 7-digit e.g. 241 8932
  [4, 3],       // 7-digit e.g. 1849 394
  [3, 3],       // Scania 6-digit e.g. 815 231
  [3, 3, 3],    // 9-digit e.g. 123 456 789
  [2, 3, 3],    // 8-digit e.g. 12 345 678
  [2, 2, 4],    // 8-digit e.g. 12 34 5678
  [2, 2, 2, 2], // 8-digit e.g. 12 34 56 78
  [2, 2, 2],    // 6-digit e.g. 81 52 31
  [2, 2, 3],    // 7-digit e.g. 18 49 394
  [2, 3, 2],    // 7-digit e.g. 18 493 94
  [3, 2, 2],    // 7-digit e.g. 184 93 94
  [1, 2, 4],    // 7-digit e.g. 1 84 9394
  [4, 4],       // 8-digit e.g. 0123 4567
];

const NON_PREFIX_WORDS = new Set([
  'NO', 'POS', 'PO', 'QTY', 'HAL', 'PAGE', 'ITEM', 'KIT', 'SET', 'PIN',
  'NUT', 'BOLT', 'FOR', 'AND', 'THE', 'SEE', 'REM', 'CAT', 'FIG', 'GRP',
  'MM', 'CM', 'KG', 'PCS', 'EA', 'UNIT', 'BAR', 'PSI', 'RPM', 'VDC',
  'DOC', 'REF', 'REV', 'VER', 'VIN', 'PDF', 'TEL', 'FAX',
]);

function matchSpacedPartNumberAt(
  tokens: string[],
  startIdx: number
): { partNumber: string; consumed: number } | null {
  if (startIdx >= tokens.length) return null;

  const cleanedAt = (idx: number) => cleanPartToken(tokens[idx] || '');

  // Check explicit spaced digit groupings (e.g. "1 849 394", "241 8932", "0 445 120 215")
  for (const pattern of SPACED_PART_PATTERNS) {
    if (startIdx + pattern.length > tokens.length) continue;
    let matched = true;
    const parts: string[] = [];
    for (let j = 0; j < pattern.length; j += 1) {
      const seg = cleanedAt(startIdx + j);
      if (!/^\d+$/.test(seg) || seg.length !== pattern[j]) {
        matched = false;
        break;
      }
      parts.push(seg);
    }
    if (matched) {
      const joined = parts.join('');
      if (isLikelyPartNumberToken(joined)) {
        return { partNumber: joined, consumed: pattern.length };
      }
    }
  }

  const rawFirst = (tokens[startIdx] || '').trim();
  const first = cleanedAt(startIdx);
  const looksLikeOcrOnePrefix =
    startIdx === 0 && (/^l[.)]?$/.test(rawFirst) || first === 'I') && tokens.length >= 2;

  // Merge separated letter prefix + numeric code (e.g. "ORT 012322138" -> "ORT012322138", "A 210111000096" -> "A210111000096")
  if (
    startIdx + 1 < tokens.length &&
    /^[A-Z]{1,4}$/.test(first) &&
    !NON_PREFIX_WORDS.has(first) &&
    !looksLikeOcrOnePrefix
  ) {
    const second = cleanedAt(startIdx + 1);
    if (/^\d{5,14}$/.test(second)) {
      const joined = `${first}${second}`;
      if (isLikelyPartNumberToken(joined)) {
        return { partNumber: joined, consumed: 2 };
      }
    }
    if (startIdx + 2 < tokens.length) {
      const third = cleanedAt(startIdx + 2);
      if (/^\d{2,4}$/.test(second) && /^\d{3,4}$/.test(third)) {
        const joined = `${first}${second}${third}`;
        if (isLikelyPartNumberToken(joined)) {
          return { partNumber: joined, consumed: 3 };
        }
      }
    }
  }

  if (isLikelyPartNumberToken(first)) {
    return { partNumber: first, consumed: 1 };
  }

  // Extract embedded part number if columns were glued together without a space (e.g. "1ORT012322138" or "ORT012322138ENGINE")
  if (first.length > 22) {
    const embedded = first.match(/([A-Z]{1,4}\d{5,14}|\d{6,14})/);
    if (embedded && isLikelyPartNumberToken(embedded[1])) {
      return { partNumber: embedded[1], consumed: 1 };
    }
  }

  // Fallback: 2 consecutive short numeric/alphanumeric chunks forming a 5..12 char part number
  if (startIdx + 1 < tokens.length) {
    const second = cleanedAt(startIdx + 1);
    if (
      /^[A-Z]?\d{2,4}$/.test(first) &&
      /^\d{3,5}[A-Z]?$/.test(second) &&
      !isLikelyPartNumberToken(second)
    ) {
      const joined = `${first}${second}`;
      if (isLikelyPartNumberToken(joined)) {
        return { partNumber: joined, consumed: 2 };
      }
    }
  }

  return null;
}

function tryExtractPartFromCell(
  cellText: string,
  hasPrecedingPos = false
): {
  pos?: string;
  partNumber: string;
  remainderDesc?: string;
} | null {
  const words = cellText
    .replace(/[\]|¦]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return null;

  // Check glued "<1-3 digit Pos><PartNo>" or "<1-3 digit Pos>/<PartNo>" inside single token FIRST
  if (words.length === 1) {
    const cleanedSingle = cleanPartToken(words[0]);
    const gluedPosPart = cleanedSingle.match(/^(\d{1,3})([A-Z]{1,4}\d{5,14})$/);
    if (gluedPosPart && isLikelyPartNumberToken(gluedPosPart[2])) {
      return { pos: gluedPosPart[1], partNumber: gluedPosPart[2] };
    }
    const slashedPosPart = cleanedSingle.match(/^(\d{1,3})[/:](\d{5,14})$/);
    if (slashedPosPart && isLikelyPartNumberToken(slashedPosPart[2])) {
      return { pos: slashedPosPart[1], partNumber: slashedPosPart[2] };
    }
  }

  // Whole cell is a single or spaced part number (e.g. "1849394", "1 849 394", "ORT 012322138")
  const wholeMatch = matchSpacedPartNumberAt(words, 0);
  if (wholeMatch && wholeMatch.consumed === words.length) {
    return { partNumber: wholeMatch.partNumber };
  }

  // If a preceding column already supplied Pos, prefer full spaced part match (e.g. "1 849 394 HOUSING...")
  if (hasPrecedingPos && wholeMatch) {
    return {
      partNumber: wholeMatch.partNumber,
      remainderDesc: words.slice(wholeMatch.consumed).join(' ').trim() || undefined,
    };
  }

  // "<pos> <partNumber...>" inside one column (e.g. "1 1849394", "1 ORT 012322138")
  const posPrefix = cleanPosCandidate(words[0]);
  if (posPrefix && words.length >= 2) {
    const afterPosMatch = matchSpacedPartNumberAt(words, 1);
    if (afterPosMatch) {
      const remainder = words.slice(1 + afterPosMatch.consumed).join(' ').trim();
      return {
        pos: posPrefix,
        partNumber: afterPosMatch.partNumber,
        remainderDesc: remainder || undefined,
      };
    }
  }

  // Part number at start of cell followed by description words (any word count)
  if (wholeMatch) {
    return {
      partNumber: wholeMatch.partNumber,
      remainderDesc: words.slice(wholeMatch.consumed).join(' ').trim() || undefined,
    };
  }

  return null;
}

function isBomTableHeaderLine(line: string): boolean {
  const normalized = normalizePdfTextStr(line).trim();
  if (!normalized) return false;
  if (isLikelyPdfFooterLine(normalized)) return false;
  // Any line with a 5+ char part number sequence is a BOM data row (or merged header+row), never a pure header
  if (/\d[\d\s.\-/]{3,}\d/.test(normalized)) return false;
  if (/^\d{1,3}[.)]?\s+[A-Z0-9]{4,}/i.test(normalized)) return false;

  const keywords = [
    /\b(index|seq\.?|po\.?|pos\.?|item|sr\.?|no\.?)\b/i,
    /\b(part\s*(no|n0|nu|num|number|name|#)?\.?|p\/n|kode)\b/i,
    /\b(designation|description|desc\.?|nama)\b/i,
    /\b(qty|q['’]?ty|quantity|jml|jumlah)\b/i,
    /\b(remark|note|ket\.?|see\s*page|page|hal\.?|repl\.?|additional)\b/i,
  ];
  let hits = 0;
  for (const rx of keywords) {
    if (rx.test(normalized)) hits += 1;
  }
  return hits >= 2;
}

function extractTrailingQtyAndNote(
  tokens: string[],
  hasSeePageCol = false
): {
  qty: string;
  note: string;
  supersession: string;
  descTokens: string[];
} {
  const working = tokens
    .map((t) => t.replace(/[|¦]/g, '').trim())
    .filter((t) => Boolean(t) && !/^[_—–~]+$/.test(t));
  let qty = '1';
  let note = '';
  let supersession = '-';

  const joined = working.join(' ');
  const replMatch = joined.match(/\b(?:repl\.?|exch\.?|supers\.?)[:\s]+([A-Z0-9-]{4,16})/i);
  if (replMatch) {
    supersession = replMatch[1].toUpperCase();
  }

  // Handle trailing SEE PAGE reference (e.g. "3-4", "3-80", "3.80", "3-156", "34" -> "3-4", "3172" -> "3-172") before QTY
  if (working.length >= 2) {
    const maybePage = working[working.length - 1].trim();
    const prevTok = working[working.length - 2].trim();
    if (/^\d{1,3}[.-]\d{1,4}$/.test(maybePage)) {
      const poppedPage = (working.pop() || '').replace('.', '-');
      note = hasSeePageCol ? `Hal. ${poppedPage}` : poppedPage;
    } else if (
      hasSeePageCol &&
      working.length >= 3 &&
      /^(?:\d{1,3}|p|i|l)$/i.test(prevTok) &&
      /^\d{2,4}$/.test(maybePage) &&
      (!/^\d+$/.test(prevTok) || parseInt(prevTok, 10) <= 50)
    ) {
      const rawRef = working.pop() || '';
      const formatted = rawRef.length >= 2 ? `${rawRef[0]}-${rawRef.slice(1)}` : rawRef;
      note = `Hal. ${formatted}`;
    }
  }

  if (working.length >= 1) {
    const last = working[working.length - 1].trim();
    const qtyUnitMatch = last.match(/^(\d{1,3})\s*(?:pcs|pc|ea|set|bh|unit|x)?$/i);
    if (qtyUnitMatch && parseInt(qtyUnitMatch[1], 10) <= 500) {
      qty = qtyUnitMatch[1];
      working.pop();
    } else if (/^(x|AR|A\/R)$/i.test(last)) {
      qty = last.toUpperCase();
      working.pop();
    } else if (note && working.length >= 2 && /^(p|i|l)$/i.test(last)) {
      qty = '1';
      working.pop();
    } else if (!note && working.length >= 2) {
      const prev = working[working.length - 2].trim();
      if (/^(\d{1,3})$/.test(prev) && parseInt(prev, 10) <= 500 && working.length >= 3) {
        note = working.pop() || '';
        qty = working.pop() || '1';
      }
    }
  }

  return { qty, note, supersession, descTokens: working };
}

function isLikelyUiChromeLine(line: string): boolean {
  const n = normalizePdfTextStr(line).trim();
  if (!n) return true;
  if (/\b(pratinjau|preview)\b/i.test(n)) return true;
  if (/^\d{1,2}[.:]\d{2}\b/.test(n)) return true;
  if (/^(part\s*book|parts\s*catalog)\b/i.test(n)) return true;
  if (/^[()[\]<>v\s.,/\\|_=-]{1,10}$/i.test(n)) return true;
  return false;
}

function isClearBomDataRowLine(line: string): boolean {
  if (isLikelyPdfFooterLine(line) || isLikelyUiChromeLine(line)) return false;
  const words = line
    .replace(/[\t|;]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length < 2) return false;
  const pos = cleanPosCandidate(words[0]);
  if (pos || isOcrOneLookalikeToken(words[0])) {
    for (let i = 1; i < words.length; i += 1) {
      if (matchSpacedPartNumberAt(words, i)) return true;
    }
  }
  const atZero = matchSpacedPartNumberAt(words, 0);
  return Boolean(atZero && (atZero.consumed >= 2 || isLikelyPartNumberToken(words[0])));
}

function stripMergedHeaderPrefix(tokens: string[]): string[] {
  const headerWords =
    /^(?:index|seq\.?|po\.?|pos\.?|item|sr\.?|no\.?|part|nu\.?|num\.?|number|designation|description|desc\.?|qty|q['’]?ty|quantity|remark|note|see|page|hal\.?|additional|information)$/i;
  let start = 0;
  while (start < tokens.length && headerWords.test(tokens[start].trim())) {
    start += 1;
  }
  return tokens.slice(start);
}

export function parsePartbookLinesToBom(
  rawText: string,
  defaultGroupCode = '01'
): Omit<PdfPageTextExtraction, 'rawText' | 'totalPageTextItems' | 'matchedCropTextItems' | 'rawLineCount'> {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => normalizePdfTextStr(l).trim())
    .filter(Boolean);

  let suggestedSubgroup = '';
  let suggestedTitle = '';
  const bomRows: ExtractedBomDraft[] = [];

  // Detect explicit BOM table header line BEFORE BOM item rows begin.
  // Do NOT stop on a single leading title line that happens to contain a part code
  // (e.g. "ORT012318044 Right Pump Assemble" placed above "INDEX PART NO. DESCRIPTION...").
  let headerIdx = -1;
  let hasSeePageCol = false;
  let leadingDataRowCount = 0;
  for (let i = 0; i < Math.min(80, lines.length - 1); i += 1) {
    if (isBomTableHeaderLine(lines[i])) {
      headerIdx = i;
      hasSeePageCol =
        /\b(see\s*page|page|hal\.?)\b/i.test(lines[i]) ||
        (/\bremark\b/i.test(lines[i]) && /\bqty\b/i.test(lines[i]));
      break;
    }
    if (isClearBomDataRowLine(lines[i])) {
      leadingDataRowCount += 1;
      if (/\b(see\s*page|hal\.?)\b/i.test(lines[i])) {
        hasSeePageCol = true;
      }
      // Only abort header search once we see multiple consecutive/numbered data rows
      // (a single row above the header is usually the page/assembly title code).
      const startsWithPos = /^\s*\d{1,3}[.)]?\s+[A-Z0-9]{4,}/i.test(lines[i]);
      if (leadingDataRowCount >= 2 || (startsWithPos && i >= 6)) {
        break;
      }
      if (i >= 18) {
        break;
      }
    }
  }

  // Detect subgroup code and assembly title from top lines (preferring lines closest above table header)
  const titleScanLimit = headerIdx >= 0 ? headerIdx : Math.min(12, lines.length);
  const titleScanIndices: number[] = [];
  if (headerIdx > 0) {
    for (let i = headerIdx - 1; i >= 0; i -= 1) titleScanIndices.push(i);
  } else {
    for (let i = 0; i < titleScanLimit; i += 1) titleScanIndices.push(i);
  }

  for (const i of titleScanIndices) {
    const line = lines[i];
    if (
      isBomTableHeaderLine(line) ||
      isLikelyPdfFooterLine(line) ||
      isLikelyUiChromeLine(line) ||
      /^(page|hal|scania|printed|copyright|group)\b/i.test(line)
    ) {
      continue;
    }
    const subMatch = line.match(/\b(\d{2}[-/.]\d{2,3})\b/);
    if (subMatch && !suggestedSubgroup) {
      suggestedSubgroup = subMatch[1].replace(/[/.]/g, '-');
      const remainder = line
        .replace(subMatch[0], '')
        .replace(/^[-–:.\s]+/, '')
        .trim();
      if (remainder.length >= 4 && !suggestedTitle) {
        suggestedTitle = remainder;
      }
      continue;
    }
    if (
      !suggestedTitle &&
      line.length >= 5 &&
      line.length <= 95 &&
      (headerIdx > 0 || !/^\d+\s+\d{5,}/.test(line)) &&
      /[a-zA-Z]{3,}/.test(line)
    ) {
      suggestedTitle = line.replace(/\t+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    }
  }

  const bomStartIdx = headerIdx >= 0 ? headerIdx + 1 : 0;

  for (let idx = bomStartIdx; idx < lines.length; idx += 1) {
    const line = lines[idx];

    if (isLikelyPdfFooterLine(line)) {
      continue;
    }

    // Skip obvious header/page rows when they do not contain a 5+ char part number
    const hasLongNumber = /\d[\d\s.\-/]{3,}\d/.test(line);
    if (
      !hasLongNumber &&
      (isBomTableHeaderLine(line) || /^page\s+\d+/i.test(line))
    ) {
      continue;
    }

    // Split on pipes, tabs, CSV semicolons, or >=2 spaces to preserve columns (including spaced part numbers!)
    let cols: string[];
    if (line.includes('|')) {
      cols = line.split('|').map((c) => c.trim()).filter(Boolean);
    } else if (line.includes('\t')) {
      cols = line.split('\t').map((c) => c.trim()).filter(Boolean);
    } else if (line.includes(';')) {
      cols = line.split(';').map((c) => c.trim()).filter(Boolean);
    } else {
      cols = line.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
    }

    let pos = '';
    let partNumber = '';
    let remainingDescTokens: string[] = [];

    // Strategy A: Multi-column layout (search any column for the Part Number)
    if (cols.length >= 2) {
      for (let cIdx = 0; cIdx < cols.length; cIdx += 1) {
        let detectedPrevPos = '';
        if (cIdx > 0) {
          for (let pIdx = cIdx - 1; pIdx >= 0; pIdx -= 1) {
            const candidatePos = cleanPosCandidate(cols[pIdx]);
            if (candidatePos) {
              detectedPrevPos = candidatePos;
              break;
            }
            if (pIdx === 0 && isOcrOneLookalikeToken(cols[pIdx])) {
              detectedPrevPos = '1';
              break;
            }
          }
        }
        const hit = tryExtractPartFromCell(cols[cIdx], Boolean(detectedPrevPos));
        if (!hit) continue;

        partNumber = hit.partNumber;
        if (hit.pos) {
          pos = hit.pos;
        } else if (detectedPrevPos) {
          pos = detectedPrevPos;
        }

        const otherCols: string[] = [];
        if (hit.remainderDesc) {
          otherCols.push(
            ...hit.remainderDesc
              .replace(/[|¦]/g, ' ')
              .split(/\s+/)
              .map((w) => w.trim())
              .filter(Boolean)
          );
        }
        for (let oIdx = 0; oIdx < cols.length; oIdx += 1) {
          if (oIdx === cIdx) continue;
          if (
            !hit.pos &&
            pos &&
            oIdx < cIdx &&
            (cleanPosCandidate(cols[oIdx]) === pos ||
              (oIdx === 0 && pos === '1' && isOcrOneLookalikeToken(cols[oIdx])))
          ) {
            continue;
          }
          otherCols.push(
            ...cols[oIdx]
              .replace(/[|¦]/g, ' ')
              .split(/\s+/)
              .map((w) => w.trim())
              .filter(Boolean)
          );
        }
        remainingDescTokens = otherCols;
        break;
      }
    }

    // Strategy B: Single-space / collapsed-column line scanning (handles spaced part numbers split across tabs too)
    if (!partNumber) {
      const words = line
        .replace(/[\]|¦]+/g, ' ')
        .split(/\s+/)
        .filter(Boolean);
      if (words.length >= 1) {
        const firstPos =
          cleanPosCandidate(words[0]) ||
          (isOcrOneLookalikeToken(words[0]) ? '1' : null);
        const matchAtZero = isOcrOneLookalikeToken(words[0])
          ? null
          : matchSpacedPartNumberAt(words, 0);

        if (matchAtZero && matchAtZero.consumed >= 3) {
          partNumber = matchAtZero.partNumber;
          remainingDescTokens = words.slice(matchAtZero.consumed);
        } else {
          const startScanIdx = firstPos && words.length >= 2 ? 1 : 0;
          const scanOffsets = startScanIdx === 1 ? [1, 0] : [0];
          for (const offset of scanOffsets) {
            for (let wIdx = offset; wIdx < words.length; wIdx += 1) {
              const match = matchSpacedPartNumberAt(words, wIdx);
              if (!match) continue;

              partNumber = match.partNumber;
              if (offset === 1 && firstPos) {
                pos = firstPos;
              } else if (wIdx > 0) {
                pos =
                  cleanPosCandidate(words[0]) ||
                  (isOcrOneLookalikeToken(words[0]) ? '1' : '');
              }

              const beforeStart = pos ? 1 : 0;
              const beforePart = words.slice(beforeStart, wIdx);
              const afterPart = words.slice(wIdx + match.consumed);
              remainingDescTokens = [...beforePart, ...afterPart];
              break;
            }
            if (partNumber) break;
          }
        }
      }
    }

    if (!partNumber) continue;

    // Normalize any slipped "<1-3 digit pos>/<5+ digit part>" token (e.g. "1/1849399" -> "1849399")
    const slashedNormalized = partNumber.match(/^(\d{1,3})[/:](\d{5,14})$/);
    if (slashedNormalized && isLikelyPartNumberToken(slashedNormalized[2])) {
      if (!pos) pos = slashedNormalized[1];
      partNumber = slashedNormalized[2];
    }

    // Clean any header tokens if OCR accidentally merged the header line with Row #1
    if (remainingDescTokens.length >= 2 && isBomTableHeaderLine(remainingDescTokens.slice(0, 4).join(' '))) {
      remainingDescTokens = stripMergedHeaderPrefix(remainingDescTokens);
    }

    const { qty, note, supersession, descTokens } = extractTrailingQtyAndNote(
      remainingDescTokens,
      hasSeePageCol
    );
    const description = descTokens.join(' ').replace(/\s{2,}/g, ' ').trim();

    bomRows.push({
      id: `pdf_bom_${idx}_${partNumber}_${bomRows.length}`,
      selected: true,
      pos: pos || String(bomRows.length + 1),
      partNumber,
      description,
      qty: qty || '1',
      supersession,
      note,
    });
  }

  return {
    suggestedSubgroup: suggestedSubgroup || `${defaultGroupCode}-01`,
    suggestedTitle,
    bomRows,
  };
}

export async function extractPdfPageTextAndBom(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  defaultGroupCode = '01',
  crop?: NormalizedCropRect | null
): Promise<PdfPageTextExtraction> {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const vpTransform = viewport.transform as [number, number, number, number, number, number];
  const vpScale = Math.max(0.01, Math.hypot(vpTransform[0], vpTransform[1]));
  const textContent = await page.getTextContent();
  const cells: TextCell[] = [];
  let totalPageTextItems = 0;

  const useCrop = Boolean(crop && (crop.x > 0.005 || crop.y > 0.005 || crop.w < 0.995 || crop.h < 0.995));
  const vx0 = useCrop && crop ? Math.max(0, crop.x) * viewport.width : 0;
  const vy0 = useCrop && crop ? Math.max(0, crop.y) * viewport.height : 0;
  const vx1 = useCrop && crop ? Math.min(1, crop.x + crop.w) * viewport.width : viewport.width;
  const vy1 = useCrop && crop ? Math.min(1, crop.y + crop.h) * viewport.height : viewport.height;

  for (const item of textContent.items) {
    if (!('str' in item)) continue;
    const str = normalizePdfTextStr(item.str);
    if (!str || !str.trim()) continue;
    totalPageTextItems += 1;

    const m = Util.transform(vpTransform, item.transform);
    const vx = m[4];
    const vy = m[5];
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue;

    const charHeight = Math.max(
      4,
      Math.hypot(m[0], m[1]) || Math.hypot(m[2], m[3]) || (item.height || 9) * vpScale
    );
    const width = Math.max(2, (item.width || str.length * (charHeight * 0.5)) * vpScale);

    if (useCrop) {
      const padX = 10;
      const padYTop = 6;
      const padYBottom = Math.max(10, charHeight + 2);
      if (
        vx + width < vx0 - padX ||
        vx > vx1 + padX ||
        vy < vy0 - padYTop ||
        vy > vy1 + padYBottom
      ) {
        continue;
      }
    }

    cells.push({
      str,
      x: vx,
      y: vy,
      width,
      charHeight,
    });
  }

  // Strictly transitive sort by Y then X before clustering rows
  cells.sort((a, b) => a.y - b.y || a.x - b.x);

  const rows: TextCell[][] = [];
  for (const cell of cells) {
    const lastRow = rows[rows.length - 1];
    if (lastRow) {
      const pairH = Math.min(lastRow[0].charHeight, cell.charHeight);
      const localYTol = Math.max(3.5, Math.min(8.0, pairH * 0.52));
      if (Math.abs(lastRow[0].y - cell.y) <= localYTol) {
        lastRow.push(cell);
        continue;
      }
    }
    rows.push([cell]);
  }

  const rawLines = rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    let line = '';
    let prevEnd = row[0].x;
    let prevHeight = row[0].charHeight;
    for (let i = 0; i < row.length; i += 1) {
      const c = row[i];
      if (i > 0) {
        const gap = c.x - prevEnd;
        const refHeight = Math.min(c.charHeight, prevHeight);
        const spaceHint = Math.max(1.8, refHeight * 0.22);
        const colGapThreshold = Math.max(7.5, refHeight * 0.72);
        if (gap > colGapThreshold) {
          line += '  ';
        } else if (gap > spaceHint && !line.endsWith(' ') && !c.str.startsWith(' ')) {
          line += ' ';
        }
      }
      line += c.str;
      prevEnd = c.x + c.width;
      prevHeight = c.charHeight;
    }
    return line.trim();
  });

  const nonEmptyLines = rawLines.filter(Boolean);
  const rawText = nonEmptyLines.join('\n');
  const parsed = parsePartbookLinesToBom(rawText, defaultGroupCode);

  return {
    rawText,
    ...parsed,
    totalPageTextItems,
    matchedCropTextItems: cells.length,
    rawLineCount: nonEmptyLines.length,
  };
}

export function cropCanvasRegionToDataUrl(
  sourceCanvas: HTMLCanvasElement,
  crop: NormalizedCropRect,
  options?: { maxOutputDim?: number; targetMaxChars?: number }
): string {
  const sx = Math.max(0, Math.round(crop.x * sourceCanvas.width));
  const sy = Math.max(0, Math.round(crop.y * sourceCanvas.height));
  const sw = Math.max(10, Math.min(sourceCanvas.width - sx, Math.round(crop.w * sourceCanvas.width)));
  const sh = Math.max(10, Math.min(sourceCanvas.height - sy, Math.round(crop.h * sourceCanvas.height)));

  const maxOutputDim = options?.maxOutputDim ?? 1440;
  const scale = Math.min(1, maxOutputDim / Math.max(sw, sh));
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = dw;
  outCanvas.height = dh;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) {
    outCanvas.width = 0;
    outCanvas.height = 0;
    throw new Error('Canvas context tidak tersedia untuk crop.');
  }
  try {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, dw, dh);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, dw, dh);

    return compressCanvasToWebpDataUrl(outCanvas, options?.targetMaxChars ?? 650000);
  } finally {
    outCanvas.width = 0;
    outCanvas.height = 0;
  }
}

export interface VectorSvgExtractionResult {
  dataUrl: string;
  format: 'svg' | 'image';
  vectorPathCount: number;
  textCount: number;
  sizeKb: number;
  note?: string;
}

interface SvgGState {
  ctm: [number, number, number, number, number, number];
  lineWidth: number;
  isHairline: boolean;
  lineCap: 'butt' | 'round' | 'square';
  lineJoin: 'miter' | 'round' | 'bevel';
  miterLimit: number;
  dashArray: number[];
  strokeColor: string;
  fillColor: string;
  strokeAlpha: number;
  fillAlpha: number;
}

const PDF_LINE_CAPS: Array<'butt' | 'round' | 'square'> = ['butt', 'round', 'square'];
const PDF_LINE_JOINS: Array<'miter' | 'round' | 'bevel'> = ['miter', 'round', 'bevel'];

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) => {
    const scaled = v <= 1 && v >= 0 && !Number.isInteger(v) ? Math.round(v * 255) : Math.round(v);
    return Math.max(0, Math.min(255, scaled)).toString(16).padStart(2, '0');
  };
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function isArrayLikeNumbers(val: unknown): val is ArrayLike<number> {
  return (
    val !== null &&
    typeof val === 'object' &&
    'length' in val &&
    typeof (val as ArrayLike<unknown>).length === 'number'
  );
}

function toMatrix6(val: unknown): [number, number, number, number, number, number] | null {
  if (!isArrayLikeNumbers(val) || val.length < 6) return null;
  const out: [number, number, number, number, number, number] = [
    Number(val[0]),
    Number(val[1]),
    Number(val[2]),
    Number(val[3]),
    Number(val[4]),
    Number(val[5]),
  ];
  return out.every(Number.isFinite) ? out : null;
}

function toNumberArray(val: unknown): number[] {
  if (!isArrayLikeNumbers(val)) return [];
  const out: number[] = [];
  for (let i = 0; i < val.length; i += 1) {
    const n = Number(val[i]);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

function normalizeColorArg(arg: unknown): string {
  if (typeof arg === 'string') {
    if (arg === 'transparent') return 'none';
    return arg;
  }
  if (isArrayLikeNumbers(arg) && arg.length >= 3) {
    const r = Number(arg[0]);
    const g = Number(arg[1]);
    const b = Number(arg[2]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return rgbToHex(r, g, b);
    }
  }
  return '#000000';
}

function extractPatternFallbackColor(args: unknown[]): string {
  for (const item of args) {
    if (typeof item === 'string' && /^#[0-9a-f]{3,8}$/i.test(item.trim())) {
      return item.trim();
    }
  }
  return '#334155';
}

function transformPt(
  ctm: [number, number, number, number, number, number],
  x: number,
  y: number
): [number, number] {
  return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
}

function roundCoord(n: number, decimals: number): number {
  const factor = decimals === 1 ? 10 : 100;
  const r = Math.round(n * factor) / factor;
  return Object.is(r, -0) ? 0 : r;
}

export interface VectorCommand {
  type: 'M' | 'L' | 'C' | 'Q' | 'Z';
  pts: number[];
}

export interface VectorSubpathInput {
  cmds: VectorCommand[];
  fillVal: string;
  fillAlpha: number;
  evenOdd: boolean;
  strokeVal: string;
  strokeWidth: number;
  strokeAlpha: number;
  lineCap: 'butt' | 'round' | 'square';
  lineJoin: 'miter' | 'round' | 'bevel';
  dashArray: number[];
}

function distSq(x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  return dx * dx + dy * dy;
}

function perpDistToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function snapKeyCoord(n: number, grid = 0.45): number {
  return Math.round(n / grid);
}

function snapPtKey(x: number, y: number, grid = 0.45): string {
  return `${snapKeyCoord(x, grid)},${snapKeyCoord(y, grid)}`;
}

function computeCmdBoundsAndLength(cmds: VectorCommand[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  totalLen: number;
  closed: boolean;
  segmentCount: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let totalLen = 0;
  let closed = false;
  let segmentCount = 0;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  const track = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const cmd of cmds) {
    if (cmd.type === 'M') {
      cx = cmd.pts[0];
      cy = cmd.pts[1];
      sx = cx;
      sy = cy;
      track(cx, cy);
    } else if (cmd.type === 'L') {
      const nx = cmd.pts[0];
      const ny = cmd.pts[1];
      totalLen += Math.hypot(nx - cx, ny - cy);
      cx = nx;
      cy = ny;
      track(cx, cy);
      segmentCount += 1;
    } else if (cmd.type === 'Q') {
      const x1 = cmd.pts[0];
      const y1 = cmd.pts[1];
      const x2 = cmd.pts[2];
      const y2 = cmd.pts[3];
      totalLen += Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x2 - x1, y2 - y1);
      track(x1, y1);
      track(x2, y2);
      cx = x2;
      cy = y2;
      segmentCount += 1;
    } else if (cmd.type === 'C') {
      const x1 = cmd.pts[0];
      const y1 = cmd.pts[1];
      const x2 = cmd.pts[2];
      const y2 = cmd.pts[3];
      const x3 = cmd.pts[4];
      const y3 = cmd.pts[5];
      totalLen +=
        Math.hypot(x1 - cx, y1 - cy) +
        Math.hypot(x2 - x1, y2 - y1) +
        Math.hypot(x3 - x2, y3 - y2);
      track(x1, y1);
      track(x2, y2);
      track(x3, y3);
      cx = x3;
      cy = y3;
      segmentCount += 1;
    } else if (cmd.type === 'Z') {
      totalLen += Math.hypot(sx - cx, sy - cy);
      cx = sx;
      cy = sy;
      closed = true;
    }
  }

  return { minX, minY, maxX, maxY, totalLen, closed, segmentCount };
}

function simplifyCommands(cmds: VectorCommand[]): VectorCommand[] {
  if (cmds.length < 2) return cmds;

  // Convert nearly-straight cubic beziers (often emitted by CAD exporters) into L
  const normalized: VectorCommand[] = [];
  let curX = 0;
  let curY = 0;
  let subStartX = 0;
  let subStartY = 0;

  for (let idx = 0; idx < cmds.length; idx += 1) {
    const cmd = cmds[idx];
    if (cmd.type === 'M') {
      curX = cmd.pts[0];
      curY = cmd.pts[1];
      subStartX = curX;
      subStartY = curY;
      normalized.push({ type: 'M', pts: [curX, curY] });
    } else if (cmd.type === 'L') {
      const nx = cmd.pts[0];
      const ny = cmd.pts[1];
      const isEndpoint = idx === cmds.length - 1 || cmds[idx + 1]?.type === 'Z';
      const minStepSq = isEndpoint ? 0.0025 : 0.015;
      if (distSq(curX, curY, nx, ny) >= minStepSq) {
        normalized.push({ type: 'L', pts: [nx, ny] });
        curX = nx;
        curY = ny;
      }
    } else if (cmd.type === 'C') {
      const [x1, y1, x2, y2, x3, y3] = cmd.pts;
      const chordLen = Math.hypot(x3 - curX, y3 - curY);
      const d1 = perpDistToSegment(x1, y1, curX, curY, x3, y3);
      const d2 = perpDistToSegment(x2, y2, curX, curY, x3, y3);
      if (d1 <= 0.25 && d2 <= 0.25 && chordLen >= 0.35) {
        normalized.push({ type: 'L', pts: [x3, y3] });
      } else {
        normalized.push(cmd);
      }
      curX = x3;
      curY = y3;
    } else if (cmd.type === 'Q') {
      const [x1, y1, x2, y2] = cmd.pts;
      const chordLen = Math.hypot(x2 - curX, y2 - curY);
      const d1 = perpDistToSegment(x1, y1, curX, curY, x2, y2);
      if (d1 <= 0.25 && chordLen >= 0.35) {
        normalized.push({ type: 'L', pts: [x2, y2] });
      } else {
        normalized.push(cmd);
      }
      curX = x2;
      curY = y2;
    } else if (cmd.type === 'Z') {
      normalized.push(cmd);
      curX = subStartX;
      curY = subStartY;
    }
  }

  // Collapse collinear intermediate L vertices within 0.25pt tolerance
  const simplified: VectorCommand[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const c = normalized[i];
    if (
      c.type === 'L' &&
      simplified.length >= 1 &&
      i + 1 < normalized.length &&
      normalized[i + 1].type === 'L'
    ) {
      const prev = simplified[simplified.length - 1];
      const next = normalized[i + 1];
      if (prev.type === 'M' || prev.type === 'L') {
        const ax = prev.pts[0];
        const ay = prev.pts[1];
        const bx = next.pts[0];
        const by = next.pts[1];
        const err = perpDistToSegment(c.pts[0], c.pts[1], ax, ay, bx, by);
        if (err <= 0.25) {
          continue;
        }
      }
    }
    simplified.push(c);
  }

  return simplified;
}

function commandsToSvgD(cmds: VectorCommand[], decimals: number): string {
  return cmds
    .map((cmd) => {
      if (cmd.type === 'Z') return 'Z';
      const coords = cmd.pts.map((n) => roundCoord(n, decimals));
      return `${cmd.type}${coords.join(' ')}`;
    })
    .join('');
}

export function deduplicateAndSimplifyVectorSubpaths(params: {
  subpaths: VectorSubpathInput[];
  vx0: number;
  vy0: number;
  vw: number;
  vh: number;
  decimals: number;
}): {
  pathEls: string[];
  rawSubpathCount: number;
  keptShapeCount: number;
  keptSubpathCount: number;
  keptSegmentCount: number;
} {
  const { subpaths, vx0, vy0, vw, vh, decimals } = params;
  const vx1 = vx0 + vw;
  const vy1 = vy0 + vh;
  const pad = 16;

  const seenKeys = new Set<string>();
  const filledPaths: string[] = [];
  let keptSubpathCount = 0;
  let keptSegmentCount = 0;

  interface OpenPolyline {
    styleKey: string;
    strokeVal: string;
    strokeWidth: number;
    strokeAlpha: number;
    lineCap: 'butt' | 'round' | 'square';
    lineJoin: 'miter' | 'round' | 'bevel';
    dashArray: number[];
    cmds: VectorCommand[];
    startPt: [number, number];
    endPt: [number, number];
  }

  const openStrokePolylines: OpenPolyline[] = [];

  for (const sp of subpaths) {
    const hasVisibleFill = sp.fillVal !== 'none' && sp.fillAlpha >= 0.05;
    const hasVisibleStroke = sp.strokeVal !== 'none' && sp.strokeAlpha >= 0.05;
    if (!hasVisibleFill && !hasVisibleStroke) continue;

    const simplifiedCmds = simplifyCommands(sp.cmds);
    if (simplifiedCmds.length < 2) continue;

    const bounds = computeCmdBoundsAndLength(simplifiedCmds);
    if (
      !Number.isFinite(bounds.minX) ||
      bounds.maxX < vx0 - pad ||
      bounds.minX > vx1 + pad ||
      bounds.maxY < vy0 - pad ||
      bounds.minY > vy1 + pad
    ) {
      continue;
    }

    const boxW = bounds.maxX - bounds.minX;
    const boxH = bounds.maxY - bounds.minY;

    // Filter full-page white background fill rectangles
    if (
      hasVisibleFill &&
      !hasVisibleStroke &&
      boxW >= vw * 0.85 &&
      boxH >= vh * 0.85 &&
      (sp.fillVal.toLowerCase() === '#ffffff' || sp.fillVal.toLowerCase() === '#fff')
    ) {
      continue;
    }

    // Filter zero/sub-point micro-noise specks while keeping real fine CAD threads/outlines
    if (!hasVisibleFill && Math.max(boxW, boxH) < 0.3 && bounds.totalLen < 0.4) {
      continue;
    }
    if (bounds.totalLen < 0.1 && Math.max(boxW, boxH) < 0.2) {
      continue;
    }

    const sw = hasVisibleStroke ? Math.max(0.25, roundCoord(sp.strokeWidth, 2)) : 0;
    const strokeAlphaRounded = hasVisibleStroke ? roundCoord(sp.strokeAlpha, 2) : 0;
    const fillAlphaRounded = hasVisibleFill ? roundCoord(sp.fillAlpha, 2) : 0;
    const dashStr = hasVisibleStroke && sp.dashArray.length > 0 ? sp.dashArray.join(' ') : '';

    const styleKey = [
      hasVisibleFill ? `${sp.fillVal}@${fillAlphaRounded}${sp.evenOdd ? ':eo' : ''}` : 'nofill',
      hasVisibleStroke
        ? `${sp.strokeVal}:${sw}@${strokeAlphaRounded}:${sp.lineCap}:${sp.lineJoin}:${dashStr}`
        : 'nostroke',
    ].join('|');

    // Canonical geometric deduplication:
    // Use 0.45pt tolerance on straight segments >= 2pt (overdrawn CAD lines),
    // and finer 0.1pt quantization on curves/fills/tiny lines so fine details stay intact.
    const isSingleStraightLine =
      !hasVisibleFill &&
      !bounds.closed &&
      simplifiedCmds.length === 2 &&
      simplifiedCmds[0].type === 'M' &&
      simplifiedCmds[1].type === 'L';

    let geomKey: string;
    if (isSingleStraightLine && bounds.totalLen >= 2.0) {
      const k1 = snapPtKey(simplifiedCmds[0].pts[0], simplifiedCmds[0].pts[1], 0.45);
      const k2 = snapPtKey(simplifiedCmds[1].pts[0], simplifiedCmds[1].pts[1], 0.45);
      geomKey = k1 <= k2 ? `SEG:${k1}->${k2}` : `SEG:${k2}->${k1}`;
    } else {
      const grid = bounds.totalLen >= 10 && !hasVisibleFill ? 0.25 : 0.1;
      geomKey = simplifiedCmds
        .map(
          (c) =>
            `${c.type}${c.pts
              .map((v) => snapKeyCoord(v, grid))
              .join(',')}`
        )
        .join(';');
    }

    const dedupKey = `${styleKey}#${geomKey}`;
    if (seenKeys.has(dedupKey)) {
      continue;
    }
    seenKeys.add(dedupKey);

    keptSubpathCount += 1;
    keptSegmentCount += Math.max(1, bounds.segmentCount);

    const isPureOpenPolyline =
      !hasVisibleFill &&
      hasVisibleStroke &&
      !bounds.closed &&
      simplifiedCmds.every((c) => c.type === 'M' || c.type === 'L');

    if (isPureOpenPolyline) {
      const lastCmd = simplifiedCmds[simplifiedCmds.length - 1];
      openStrokePolylines.push({
        styleKey,
        strokeVal: sp.strokeVal,
        strokeWidth: sw,
        strokeAlpha: strokeAlphaRounded,
        lineCap: sp.lineCap,
        lineJoin: sp.lineJoin,
        dashArray: sp.dashArray,
        cmds: simplifiedCmds,
        startPt: [simplifiedCmds[0].pts[0], simplifiedCmds[0].pts[1]],
        endPt: [lastCmd.pts[0], lastCmd.pts[1]],
      });
      continue;
    }

    const attrs: string[] = [
      `d="${commandsToSvgD(simplifiedCmds, decimals)}"`,
      `fill="${hasVisibleFill ? sp.fillVal : 'none'}"`,
    ];
    if (hasVisibleFill && fillAlphaRounded < 0.99) {
      attrs.push(`fill-opacity="${fillAlphaRounded}"`);
    }
    if (hasVisibleFill && sp.evenOdd) {
      attrs.push('fill-rule="evenodd"');
    }
    if (hasVisibleStroke) {
      attrs.push(`stroke="${sp.strokeVal}"`);
      attrs.push(`stroke-width="${sw}"`);
      if (sp.lineCap !== 'butt') attrs.push(`stroke-linecap="${sp.lineCap}"`);
      if (sp.lineJoin !== 'miter') attrs.push(`stroke-linejoin="${sp.lineJoin}"`);
      if (strokeAlphaRounded < 0.99) {
        attrs.push(`stroke-opacity="${strokeAlphaRounded}"`);
      }
      if (dashStr) {
        attrs.push(`stroke-dasharray="${dashStr}"`);
      }
    } else {
      attrs.push('stroke="none"');
    }
    filledPaths.push(`<path ${attrs.join(' ')}/>`);
  }

  // Group and stitch open stroke polylines sharing endpoints (within 0.45pt) & matching style
  const stitchedByStyle = new Map<string, OpenPolyline[]>();
  const ENDPOINT_TOL_SQ = 0.45 * 0.45;

  for (const poly of openStrokePolylines) {
    const bucket = stitchedByStyle.get(poly.styleKey) || [];
    let merged = false;
    const scanStart = Math.max(0, bucket.length - 12);
    for (let j = bucket.length - 1; j >= scanStart; j -= 1) {
      const target = bucket[j];
      if (distSq(target.endPt[0], target.endPt[1], poly.startPt[0], poly.startPt[1]) <= ENDPOINT_TOL_SQ) {
        target.cmds.push(...poly.cmds.slice(1));
        target.endPt = poly.endPt;
        merged = true;
        break;
      }
      if (distSq(target.endPt[0], target.endPt[1], poly.endPt[0], poly.endPt[1]) <= ENDPOINT_TOL_SQ) {
        const revTail: VectorCommand[] = [];
        for (let k = poly.cmds.length - 2; k >= 0; k -= 1) {
          revTail.push({ type: 'L', pts: poly.cmds[k].pts });
        }
        target.cmds.push(...revTail);
        target.endPt = poly.startPt;
        merged = true;
        break;
      }
    }
    if (!merged) {
      bucket.push(poly);
      stitchedByStyle.set(poly.styleKey, bucket);
    }
  }

  const groupedStrokePaths: string[] = [];
  for (const bucket of stitchedByStyle.values()) {
    if (bucket.length === 0) continue;
    const sample = bucket[0];
    let combinedD = '';
    const MAX_CHUNK_D_CHARS = 18000;

    const flushCombined = () => {
      if (!combinedD) return;
      const attrs: string[] = [
        `d="${combinedD}"`,
        'fill="none"',
        `stroke="${sample.strokeVal}"`,
        `stroke-width="${sample.strokeWidth}"`,
      ];
      if (sample.lineCap !== 'butt') attrs.push(`stroke-linecap="${sample.lineCap}"`);
      if (sample.lineJoin !== 'miter') attrs.push(`stroke-linejoin="${sample.lineJoin}"`);
      if (sample.strokeAlpha < 0.99) attrs.push(`stroke-opacity="${sample.strokeAlpha}"`);
      if (sample.dashArray.length > 0) {
        attrs.push(`stroke-dasharray="${sample.dashArray.join(' ')}"`);
      }
      groupedStrokePaths.push(`<path ${attrs.join(' ')}/>`);
      combinedD = '';
    };

    for (const poly of bucket) {
      const cleanCmds = simplifyCommands(poly.cmds);
      const dPart = commandsToSvgD(cleanCmds, decimals);
      if (!dPart) continue;
      if (combinedD.length + dPart.length > MAX_CHUNK_D_CHARS) {
        flushCombined();
      }
      combinedD += dPart;
    }
    flushCombined();
  }

  const allPaths = [...filledPaths, ...groupedStrokePaths];
  return {
    pathEls: allPaths,
    rawSubpathCount: subpaths.length,
    keptShapeCount: allPaths.length,
    keptSubpathCount,
    keptSegmentCount,
  };
}

export function buildSvgFromOps(params: {
  opList: {
    fnArray: ArrayLike<number>;
    argsArray: ArrayLike<unknown>;
  };
  textItems: Awaited<ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['getTextContent']>>['items'];
  viewportTransform: [number, number, number, number, number, number];
  vx0: number;
  vy0: number;
  vw: number;
  vh: number;
  decimals: number;
}): {
  svgString: string;
  vectorPathCount: number;
  keptShapeCount: number;
  keptSegmentCount: number;
  textCount: number;
  rasterImageOpCount: number;
  cropRasterImageCount: number;
} {
  const { opList, textItems, viewportTransform, vx0, vy0, vw, vh, decimals } = params;
  const vx1 = vx0 + vw;
  const vy1 = vy0 + vh;

  let state: SvgGState = {
    ctm: [...viewportTransform],
    lineWidth: 1,
    isHairline: false,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    dashArray: [],
    strokeColor: '#000000',
    fillColor: '#000000',
    strokeAlpha: 1,
    fillAlpha: 1,
  };
  const stateStack: SvgGState[] = [];

  const collectedSubpaths: VectorSubpathInput[] = [];
  let rasterImageOpCount = 0;
  let cropRasterImageCount = 0;

  const cloneState = (s: SvgGState): SvgGState => ({
    ...s,
    ctm: [...s.ctm] as [number, number, number, number, number, number],
    dashArray: [...s.dashArray],
  });

  const recordRasterOpIfInCrop = (isSolidMask = false) => {
    rasterImageOpCount += 1;
    if (isSolidMask) return;
    const p00 = transformPt(state.ctm, 0, 0);
    const p10 = transformPt(state.ctm, 1, 0);
    const p11 = transformPt(state.ctm, 1, 1);
    const p01 = transformPt(state.ctm, 0, 1);
    const minX = Math.min(p00[0], p10[0], p11[0], p01[0]);
    const maxX = Math.max(p00[0], p10[0], p11[0], p01[0]);
    const minY = Math.min(p00[1], p10[1], p11[1], p01[1]);
    const maxY = Math.max(p00[1], p10[1], p11[1], p01[1]);
    if (maxX >= vx0 && minX <= vx1 && maxY >= vy0 && minY <= vy1) {
      const iw = maxX - minX;
      const ih = maxY - minY;
      // Only count meaningful image regions (ignore tiny 1-8px bullets/icons)
      if (iw >= 14 && ih >= 14) {
        cropRasterImageCount += 1;
      }
    }
  };

  const applyGStatePair = (key: string, val: unknown) => {
    switch (key) {
      case 'LW': {
        const lw = Number(val);
        if (Number.isFinite(lw)) {
          if (lw === 0) {
            state.lineWidth = 0.6;
            state.isHairline = true;
          } else {
            state.lineWidth = Math.max(0.05, Math.abs(lw));
            state.isHairline = false;
          }
        }
        break;
      }
      case 'LC':
        state.lineCap = PDF_LINE_CAPS[Number(val)] || 'butt';
        break;
      case 'LJ':
        state.lineJoin = PDF_LINE_JOINS[Number(val)] || 'miter';
        break;
      case 'ML': {
        const ml = Number(val);
        if (Number.isFinite(ml) && ml > 0) state.miterLimit = ml;
        break;
      }
      case 'D':
        if (Array.isArray(val) && isArrayLikeNumbers(val[0])) {
          state.dashArray = toNumberArray(val[0]);
        }
        break;
      case 'CA': {
        const a = Number(val);
        if (Number.isFinite(a)) state.strokeAlpha = Math.max(0, Math.min(1, a));
        break;
      }
      case 'ca': {
        const a = Number(val);
        if (Number.isFinite(a)) state.fillAlpha = Math.max(0, Math.min(1, a));
        break;
      }
      default:
        break;
    }
  };

  // Fallback accumulator in case an unoptimized operator list uses standalone path ops
  let standalonePathBuf: number[] = [];
  let standaloneCurX = 0;
  let standaloneCurY = 0;

  const pushConstructedPath = (
    paintOp: number,
    drawData: ArrayLike<number> | null | undefined
  ) => {
    if (!drawData || drawData.length === 0) return;
    if (paintOp === OPS.endPath || paintOp === OPS.clip || paintOp === OPS.eoClip) {
      return;
    }

    const doStroke =
      paintOp === OPS.stroke ||
      paintOp === OPS.closeStroke ||
      paintOp === OPS.fillStroke ||
      paintOp === OPS.eoFillStroke ||
      paintOp === OPS.closeFillStroke ||
      paintOp === OPS.closeEOFillStroke;
    const doFill =
      paintOp === OPS.fill ||
      paintOp === OPS.eoFill ||
      paintOp === OPS.fillStroke ||
      paintOp === OPS.eoFillStroke ||
      paintOp === OPS.closeFillStroke ||
      paintOp === OPS.closeEOFillStroke ||
      paintOp === OPS.rawFillPath;
    const closeAtEnd =
      paintOp === OPS.closeStroke ||
      paintOp === OPS.closeFillStroke ||
      paintOp === OPS.closeEOFillStroke;
    const evenOdd =
      paintOp === OPS.eoFill ||
      paintOp === OPS.eoFillStroke ||
      paintOp === OPS.closeEOFillStroke;

    if (!doStroke && !doFill) return;

    const fillVal = doFill ? state.fillColor : 'none';
    const strokeVal = doStroke ? state.strokeColor : 'none';
    if (fillVal === 'none' && strokeVal === 'none') return;

    const ctmScale = Math.max(
      0.0005,
      (Math.hypot(state.ctm[0], state.ctm[1]) + Math.hypot(state.ctm[2], state.ctm[3])) / 2
    );
    const effectiveLineWidth = state.isHairline ? 0.6 : state.lineWidth * ctmScale;
    const scaledDash = state.dashArray
      .map((d) => Math.max(0.4, roundCoord(d * ctmScale, 1)))
      .filter((d) => Number.isFinite(d) && d > 0);

    // Split constructPath into independent subpaths on MoveTo so duplicate/overdrawn strokes are caught cleanly
    const subCmdGroups: VectorCommand[][] = [];
    let currentGroup: VectorCommand[] = [];
    let subStartX = 0;
    let subStartY = 0;
    let lastX = 0;
    let lastY = 0;

    for (let p = 0; p < drawData.length; ) {
      const cmd = drawData[p++];
      if (cmd === 0) {
        if (currentGroup.length > 1) {
          subCmdGroups.push(currentGroup);
        }
        const [tx, ty] = transformPt(state.ctm, drawData[p++], drawData[p++]);
        subStartX = tx;
        subStartY = ty;
        lastX = tx;
        lastY = ty;
        currentGroup = [{ type: 'M', pts: [tx, ty] }];
      } else if (cmd === 1) {
        const [tx, ty] = transformPt(state.ctm, drawData[p++], drawData[p++]);
        if (currentGroup.length === 0) {
          subStartX = lastX;
          subStartY = lastY;
          currentGroup = [{ type: 'M', pts: [lastX, lastY] }];
        }
        lastX = tx;
        lastY = ty;
        currentGroup.push({ type: 'L', pts: [tx, ty] });
      } else if (cmd === 2) {
        const [x1, y1] = transformPt(state.ctm, drawData[p++], drawData[p++]);
        const [x2, y2] = transformPt(state.ctm, drawData[p++], drawData[p++]);
        const [x3, y3] = transformPt(state.ctm, drawData[p++], drawData[p++]);
        if (currentGroup.length === 0) {
          subStartX = lastX;
          subStartY = lastY;
          currentGroup = [{ type: 'M', pts: [lastX, lastY] }];
        }
        lastX = x3;
        lastY = y3;
        currentGroup.push({ type: 'C', pts: [x1, y1, x2, y2, x3, y3] });
      } else if (cmd === 3) {
        const [x1, y1] = transformPt(state.ctm, drawData[p++], drawData[p++]);
        const [x2, y2] = transformPt(state.ctm, drawData[p++], drawData[p++]);
        if (currentGroup.length === 0) {
          subStartX = lastX;
          subStartY = lastY;
          currentGroup = [{ type: 'M', pts: [lastX, lastY] }];
        }
        lastX = x2;
        lastY = y2;
        currentGroup.push({ type: 'Q', pts: [x1, y1, x2, y2] });
      } else if (cmd === 4) {
        if (currentGroup.length > 0) {
          currentGroup.push({ type: 'Z', pts: [] });
          lastX = subStartX;
          lastY = subStartY;
        }
      } else {
        break;
      }
    }
    if (currentGroup.length > 1) {
      subCmdGroups.push(currentGroup);
    }

    if (doFill && subCmdGroups.length > 1) {
      const combinedCmds = subCmdGroups.flat();
      if (closeAtEnd && combinedCmds[combinedCmds.length - 1]?.type !== 'Z') {
        combinedCmds.push({ type: 'Z', pts: [] });
      }
      collectedSubpaths.push({
        cmds: combinedCmds,
        fillVal,
        fillAlpha: state.fillAlpha,
        evenOdd,
        strokeVal,
        strokeWidth: effectiveLineWidth,
        strokeAlpha: state.strokeAlpha,
        lineCap: state.lineCap,
        lineJoin: state.lineJoin,
        dashArray: scaledDash,
      });
    } else {
      for (const grp of subCmdGroups) {
        if (closeAtEnd && grp[grp.length - 1]?.type !== 'Z') {
          grp.push({ type: 'Z', pts: [] });
        }
        collectedSubpaths.push({
          cmds: grp,
          fillVal,
          fillAlpha: state.fillAlpha,
          evenOdd,
          strokeVal,
          strokeWidth: effectiveLineWidth,
          strokeAlpha: state.strokeAlpha,
          lineCap: state.lineCap,
          lineJoin: state.lineJoin,
          dashArray: scaledDash,
        });
      }
    }
  };

  for (let i = 0; i < opList.fnArray.length; i += 1) {
    const fn = opList.fnArray[i];
    const rawArgs = opList.argsArray[i];
    const args = Array.isArray(rawArgs) ? rawArgs : [];

    switch (fn) {
      case OPS.save:
      case OPS.beginGroup:
        stateStack.push(cloneState(state));
        break;
      case OPS.restore:
      case OPS.endGroup:
        if (stateStack.length > 0) {
          state = stateStack.pop()!;
        }
        break;
      case OPS.paintFormXObjectBegin: {
        stateStack.push(cloneState(state));
        const mat = toMatrix6(args[0]);
        if (mat) {
          state.ctm = Util.transform(state.ctm, mat) as [
            number,
            number,
            number,
            number,
            number,
            number,
          ];
        }
        break;
      }
      case OPS.paintFormXObjectEnd:
        if (stateStack.length > 0) {
          state = stateStack.pop()!;
        }
        break;
      case OPS.transform: {
        const mat = toMatrix6(isArrayLikeNumbers(rawArgs) ? rawArgs : args);
        if (mat) {
          state.ctm = Util.transform(state.ctm, mat) as [
            number,
            number,
            number,
            number,
            number,
            number,
          ];
        }
        break;
      }
      case OPS.setLineWidth: {
        const lw = Number(args[0]);
        if (Number.isFinite(lw)) {
          if (lw === 0) {
            state.lineWidth = 0.6;
            state.isHairline = true;
          } else {
            state.lineWidth = Math.max(0.05, Math.abs(lw));
            state.isHairline = false;
          }
        }
        break;
      }
      case OPS.setLineCap:
        state.lineCap = PDF_LINE_CAPS[Number(args[0])] || 'butt';
        break;
      case OPS.setLineJoin:
        state.lineJoin = PDF_LINE_JOINS[Number(args[0])] || 'miter';
        break;
      case OPS.setMiterLimit: {
        const ml = Number(args[0]);
        if (Number.isFinite(ml) && ml > 0) state.miterLimit = ml;
        break;
      }
      case OPS.setDash:
        state.dashArray = toNumberArray(args[0]);
        break;
      case OPS.setGState:
        if (Array.isArray(args[0])) {
          for (const pair of args[0] as Array<[string, unknown]>) {
            if (Array.isArray(pair) && pair.length >= 2) {
              applyGStatePair(pair[0], pair[1]);
            }
          }
        }
        break;
      case OPS.setStrokeRGBColor:
        state.strokeColor = normalizeColorArg(args.length >= 3 ? args : args[0]);
        break;
      case OPS.setFillRGBColor:
        state.fillColor = normalizeColorArg(args.length >= 3 ? args : args[0]);
        break;
      case OPS.setStrokeGray: {
        const g = Math.max(0, Math.min(255, Math.round(Number(args[0]) * 255)));
        state.strokeColor = rgbToHex(g, g, g);
        break;
      }
      case OPS.setFillGray: {
        const g = Math.max(0, Math.min(255, Math.round(Number(args[0]) * 255)));
        state.fillColor = rgbToHex(g, g, g);
        break;
      }
      case OPS.setStrokeCMYKColor: {
        const [c, m, y, k] = args.map(Number);
        state.strokeColor = rgbToHex(
          Math.round(255 * (1 - c) * (1 - k)),
          Math.round(255 * (1 - m) * (1 - k)),
          Math.round(255 * (1 - y) * (1 - k))
        );
        break;
      }
      case OPS.setFillCMYKColor: {
        const [c, m, y, k] = args.map(Number);
        state.fillColor = rgbToHex(
          Math.round(255 * (1 - c) * (1 - k)),
          Math.round(255 * (1 - m) * (1 - k)),
          Math.round(255 * (1 - y) * (1 - k))
        );
        break;
      }
      case OPS.setStrokeColorN:
        state.strokeColor = extractPatternFallbackColor(args);
        break;
      case OPS.setFillColorN:
        state.fillColor = extractPatternFallbackColor(args);
        break;
      case OPS.setStrokeTransparent:
        state.strokeColor = 'none';
        break;
      case OPS.setFillTransparent:
        state.fillColor = 'none';
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.paintImageMaskXObjectGroup:
      case OPS.paintInlineImageXObjectGroup:
        recordRasterOpIfInCrop(false);
        break;
      case OPS.paintSolidColorImageMask:
        recordRasterOpIfInCrop(true);
        break;
      case OPS.moveTo:
        standaloneCurX = Number(args[0]) || 0;
        standaloneCurY = Number(args[1]) || 0;
        standalonePathBuf.push(0, standaloneCurX, standaloneCurY);
        break;
      case OPS.lineTo:
        standaloneCurX = Number(args[0]) || 0;
        standaloneCurY = Number(args[1]) || 0;
        standalonePathBuf.push(1, standaloneCurX, standaloneCurY);
        break;
      case OPS.curveTo:
        standaloneCurX = Number(args[4]) || 0;
        standaloneCurY = Number(args[5]) || 0;
        standalonePathBuf.push(
          2,
          Number(args[0]) || 0,
          Number(args[1]) || 0,
          Number(args[2]) || 0,
          Number(args[3]) || 0,
          standaloneCurX,
          standaloneCurY
        );
        break;
      case OPS.curveTo2:
        standalonePathBuf.push(
          2,
          standaloneCurX,
          standaloneCurY,
          Number(args[0]) || 0,
          Number(args[1]) || 0,
          Number(args[2]) || 0,
          Number(args[3]) || 0
        );
        standaloneCurX = Number(args[2]) || 0;
        standaloneCurY = Number(args[3]) || 0;
        break;
      case OPS.curveTo3:
        standaloneCurX = Number(args[2]) || 0;
        standaloneCurY = Number(args[3]) || 0;
        standalonePathBuf.push(
          2,
          Number(args[0]) || 0,
          Number(args[1]) || 0,
          standaloneCurX,
          standaloneCurY,
          standaloneCurX,
          standaloneCurY
        );
        break;
      case OPS.closePath:
        standalonePathBuf.push(4);
        break;
      case OPS.rectangle: {
        const rx = Number(args[0]) || 0;
        const ry = Number(args[1]) || 0;
        const rw = Number(args[2]) || 0;
        const rh = Number(args[3]) || 0;
        standalonePathBuf.push(0, rx, ry, 1, rx + rw, ry, 1, rx + rw, ry + rh, 1, rx, ry + rh, 4);
        standaloneCurX = rx;
        standaloneCurY = ry;
        break;
      }
      case OPS.stroke:
      case OPS.closeStroke:
      case OPS.fill:
      case OPS.eoFill:
      case OPS.fillStroke:
      case OPS.eoFillStroke:
      case OPS.closeFillStroke:
      case OPS.closeEOFillStroke:
      case OPS.endPath:
      case OPS.clip:
      case OPS.eoClip:
        if (standalonePathBuf.length > 0) {
          pushConstructedPath(fn, standalonePathBuf);
          standalonePathBuf = [];
        }
        break;
      case OPS.constructPath: {
        const paintOp = Number(args[0]);
        const arg1 = args[1];
        const drawData = Array.isArray(arg1)
          ? (arg1[0] as ArrayLike<number> | null | undefined)
          : isArrayLikeNumbers(arg1)
          ? arg1
          : undefined;
        pushConstructedPath(paintOp, drawData);
        break;
      }
      default:
        break;
    }
  }

  const deduped = deduplicateAndSimplifyVectorSubpaths({
    subpaths: collectedSubpaths,
    vx0,
    vy0,
    vw,
    vh,
    decimals,
  });

  // Extract crisp vector callout text labels inside the crop bounds
  const textEls: string[] = [];
  const seenTextKeys = new Set<string>();
  for (const item of textItems) {
    if (!('str' in item)) continue;
    const str = item.str;
    if (!str || !str.trim()) continue;
    const m = Util.transform(viewportTransform, item.transform);
    const tx = roundCoord(m[4], decimals);
    const ty = roundCoord(m[5], decimals);

    if (tx < vx0 - 8 || tx > vx1 + 8 || ty < vy0 - 8 || ty > vy1 + 8) {
      continue;
    }

    const dedupTextKey = `${str.trim()}@${snapPtKey(tx, ty, 0.5)}`;
    if (seenTextKeys.has(dedupTextKey)) continue;
    seenTextKeys.add(dedupTextKey);

    const fontSize = Math.max(4, roundCoord(Math.hypot(m[0], m[1]) || item.height || 8, 1));
    const angleDeg = roundCoord((Math.atan2(m[1], m[0]) * 180) / Math.PI, 1);
    const transformAttr =
      Math.abs(angleDeg) > 1 ? ` transform="rotate(${angleDeg} ${tx} ${ty})"` : '';

    textEls.push(
      `<text x="${tx}" y="${ty}" font-family="Helvetica, Arial, sans-serif" font-size="${fontSize}" fill="#0f172a"${transformAttr}>${escapeXml(
        str
      )}</text>`
    );
  }

  const vbX = roundCoord(vx0, 1);
  const vbY = roundCoord(vy0, 1);
  const vbW = Math.max(10, roundCoord(vw, 1));
  const vbH = Math.max(10, roundCoord(vh, 1));

  const svgString = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${vbW}" height="${vbH}">`,
    `<rect x="${vbX}" y="${vbY}" width="${vbW}" height="${vbH}" fill="#ffffff"/>`,
    ...deduped.pathEls,
    ...textEls,
    '</svg>',
  ].join('');

  return {
    svgString,
    vectorPathCount: deduped.keptSubpathCount,
    keptShapeCount: deduped.keptShapeCount,
    keptSegmentCount: deduped.keptSegmentCount,
    textCount: textEls.length,
    rasterImageOpCount,
    cropRasterImageCount,
  };
}

function isMuPdfWhiteColor(
  colorspace: import('mupdf').ColorSpace | null | undefined,
  color: number[] | null | undefined
): boolean {
  if (!colorspace || !color) return false;
  try {
    const c0 = Number(color[0] ?? -1);
    const c1 = Number(color[1] ?? -1);
    const c2 = Number(color[2] ?? -1);
    const c3 = Number(color[3] ?? -1);
    if (colorspace.isRGB()) {
      return color.length >= 3 && c0 >= 0.98 && c1 >= 0.98 && c2 >= 0.98;
    }
    if (colorspace.isGray()) {
      return color.length >= 1 && c0 >= 0.98;
    }
    if (colorspace.isCMYK()) {
      return color.length >= 4 && c0 <= 0.02 && c1 <= 0.02 && c2 <= 0.02 && c3 <= 0.02;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Compacts MuPDF's verbose SVG output (8-9 decimal coordinates & redundant default stroke attributes)
 * while keeping <defs> font EM-paths at 3-decimal precision and transform matrices at 3-decimal precision.
 */
export function compactMuPdfSvg(rawSvg: string, bodyDecimals: 2 | 1 = 2): string {
  const roundNumStr = (numStr: string, decimals: number): string => {
    const n = Number(numStr);
    if (!Number.isFinite(n)) return numStr;
    const factor = decimals === 1 ? 10 : decimals === 2 ? 100 : decimals === 3 ? 1000 : 10000;
    const r = Math.round(n * factor) / factor;
    if (Object.is(r, -0) || r === 0) return '0';
    return String(r).replace(/^0\./, '.').replace(/^-0\./, '-.');
  };

  const compactSegment = (seg: string, decimals: number) =>
    seg
      .replace(/\s+xmlns:inkscape="[^"]*"/g, '')
      .replace(/\s+stroke-linecap="butt"/g, '')
      .replace(/\s+stroke-linejoin="miter"/g, '')
      .replace(/\s+stroke-miterlimit="10"/g, '')
      .replace(
        /\b(d|transform|points|x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|stroke-width|stroke-dasharray|viewBox)="([^"]+)"/g,
        (_full, attrName: string, attrVal: string) => {
          const targetDec =
            attrName === 'transform'
              ? 4
              : attrName === 'stroke-width'
                ? Math.max(2, decimals)
                : decimals;
          const minDigits = targetDec + 1;
          const rx = new RegExp(`-?\\d*\\.\\d{${minDigits},}`, 'g');
          const rounded = attrVal.replace(rx, (m, offset: number, fullStr: string) => {
            const out = roundNumStr(m, targetDec);
            const nextChar = fullStr[offset + m.length];
            if (nextChar === '.' && !out.includes('.')) {
              return `${out} `;
            }
            return out;
          });
          return `${attrName}="${rounded}"`;
        }
      );

  const defsEndIdx = rawSvg.indexOf('</defs>');
  if (defsEndIdx > 0) {
    const defsPart = rawSvg.slice(0, defsEndIdx + 7);
    const bodyPart = rawSvg.slice(defsEndIdx + 7);
    return compactSegment(defsPart, 3) + compactSegment(bodyPart, bodyDecimals);
  }
  return compactSegment(rawSvg, bodyDecimals);
}

function yieldUiFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function extractPdfRegionToSvgWithMuPdfDoc(params: {
  mupdf: typeof import('mupdf');
  doc: import('mupdf').Document;
  pageNumber: number;
  crop: NormalizedCropRect;
  fallbackCanvas?: HTMLCanvasElement | null;
  maxSvgChars?: number;
  onProgress?: (pct: number, label: string) => void;
}): Promise<VectorSvgExtractionResult | null> {
  const {
    mupdf,
    doc,
    pageNumber,
    crop,
    fallbackCanvas,
    maxSvgChars = 60_000_000,
    onProgress,
  } = params;
  const pageIdx = Math.max(0, Math.min(doc.countPages() - 1, pageNumber - 1));
  const page = doc.loadPage(pageIdx);
  let dl: import('mupdf').DisplayList | null = null;

  try {
    const rawBounds = page.getBounds();
    const bx0 = Math.min(Number(rawBounds[0] ?? 0), Number(rawBounds[2] ?? 600));
    const by0 = Math.min(Number(rawBounds[1] ?? 0), Number(rawBounds[3] ?? 800));
    const bx1 = Math.max(Number(rawBounds[0] ?? 0), Number(rawBounds[2] ?? 600));
    const by1 = Math.max(Number(rawBounds[1] ?? 0), Number(rawBounds[3] ?? 800));
    const pageW = Math.max(1, bx1 - bx0);
    const pageH = Math.max(1, by1 - by0);

    const vx0 = bx0 + clampCropVal(crop.x) * pageW;
    const vy0 = by0 + clampCropVal(crop.y) * pageH;
    const vw = Math.max(10, clampCropVal(crop.w) * pageW);
    const vh = Math.max(10, clampCropVal(crop.h) * pageH);
    const vbW = roundCoord(vw, 1);
    const vbH = roundCoord(vh, 1);

    const normRect = (
      b: import('mupdf').Rect | null | undefined
    ): [number, number, number, number] | null => {
      if (
        !b ||
        !Number.isFinite(b[0]) ||
        !Number.isFinite(b[1]) ||
        !Number.isFinite(b[2]) ||
        !Number.isFinite(b[3])
      ) {
        return null;
      }
      return [
        Math.min(b[0], b[2]),
        Math.min(b[1], b[3]),
        Math.max(b[0], b[2]),
        Math.max(b[1], b[3]),
      ];
    };

    const pad = 16;
    const intersectsCrop = (b: import('mupdf').Rect | null | undefined) => {
      const nr = normRect(b);
      if (!nr) return true;
      return nr[2] >= -pad && nr[0] <= vw + pad && nr[3] >= -pad && nr[1] <= vh + pad;
    };

    onProgress?.(18, 'Memeriksa struktur vektor halaman PDF...');
    await yieldUiFrame();

    dl = page.toDisplayList(true);
    const cropTranslation = mupdf.Matrix.translate(-vx0, -vy0);

    // Phase 1: Safe non-forwarding inspection pass to measure vectors, text, and raster images
    // without letting mupdf.js Device ColorSpace/Color type assertions abort extraction.
    let vectorCount = 0;
    let textCount = 0;
    let largeImageCount = 0;
    let inspectErrored = false;

    const inspectDev = new mupdf.Device({
      fillPath(path, _evenOdd, ctm, colorspace, color, alpha) {
        try {
          if (alpha < 0.03) return;
          const b = normRect(path.getBounds(null as unknown as import('mupdf').StrokeState, ctm));
          if (!intersectsCrop(b)) return;
          const bw = b ? Math.max(0, b[2] - b[0]) : 0;
          const bh = b ? Math.max(0, b[3] - b[1]) : 0;
          if (
            alpha >= 0.98 &&
            bw >= vw * 0.85 &&
            bh >= vh * 0.85 &&
            isMuPdfWhiteColor(colorspace, color as number[])
          ) {
            return;
          }
          vectorCount += 1;
        } catch {
          inspectErrored = true;
        }
      },
      strokePath(path, stroke, ctm, _colorspace, _color, alpha) {
        try {
          if (alpha < 0.03) return;
          const b = normRect(path.getBounds(stroke, ctm));
          if (!intersectsCrop(b)) return;
          vectorCount += 1;
        } catch {
          inspectErrored = true;
        }
      },
      clipPath() {},
      clipStrokePath() {},
      fillText(text, ctm, _colorspace, _color, alpha) {
        try {
          if (alpha < 0.03) return;
          const b = normRect(text.getBounds(null as unknown as import('mupdf').StrokeState, ctm));
          if (!intersectsCrop(b)) return;
          textCount += 1;
        } catch {
          inspectErrored = true;
        }
      },
      strokeText(text, stroke, ctm, _colorspace, _color, alpha) {
        try {
          if (alpha < 0.03) return;
          const b = normRect(text.getBounds(stroke, ctm));
          if (!intersectsCrop(b)) return;
          textCount += 1;
        } catch {
          inspectErrored = true;
        }
      },
      clipText() {},
      clipStrokeText() {},
      ignoreText() {},
      fillShade(shade, ctm, alpha) {
        try {
          if (alpha < 0.03) return;
          const b = normRect(mupdf.Rect.transform(shade.getBounds(), ctm));
          if (!intersectsCrop(b)) return;
          vectorCount += 1;
        } catch {
          inspectErrored = true;
        }
      },
      fillImage(_image, ctm, alpha) {
        try {
          if (alpha < 0.03) return;
          const b = normRect(mupdf.Rect.transform([0, 0, 1, 1], ctm));
          if (!intersectsCrop(b) || !b) return;
          const ix0 = Math.max(0, b[0]);
          const iy0 = Math.max(0, b[1]);
          const ix1 = Math.min(vw, b[2]);
          const iy1 = Math.min(vh, b[3]);
          const overlapArea = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
          if (overlapArea >= vw * vh * 0.2 || (b[2] - b[0] >= 60 && b[3] - b[1] >= 60)) {
            largeImageCount += 1;
          }
        } catch {
          inspectErrored = true;
        }
      },
      fillImageMask(_image, ctm, _colorspace, _color, alpha) {
        try {
          if (alpha < 0.03) return;
          const b = normRect(mupdf.Rect.transform([0, 0, 1, 1], ctm));
          if (!intersectsCrop(b) || !b) return;
          if (b[2] - b[0] >= 60 && b[3] - b[1] >= 60) {
            largeImageCount += 1;
          }
        } catch {
          inspectErrored = true;
        }
      },
      clipImageMask() {},
      popClip() {},
      beginMask() {},
      endMask() {},
      beginGroup() {},
      endGroup() {},
      beginTile() {
        return 0;
      },
      endTile() {},
      beginLayer() {},
      endLayer() {},
    });

    try {
      dl.run(inspectDev, cropTranslation);
      inspectDev.close();
    } catch {
      inspectErrored = true;
    } finally {
      try {
        inspectDev.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }

    const isPureRasterScan =
      !inspectErrored &&
      ((vectorCount === 0 && textCount === 0) ||
        (vectorCount <= 4 && textCount === 0 && largeImageCount > 0));

    const displayList = dl;

    const extractMuPdfRasterCropToImageUrl = (
      reasonNote: string
    ): VectorSvgExtractionResult => {
      // Render exact cropped region at crisp high-DPI directly from MuPDF DisplayList
      // and store as a sharp raster WebP image (no lossy contour tracing).
      if (displayList && typeof document !== 'undefined') {
        const targetMaxDim = 2400;
        const pixScale = Math.min(4.5, targetMaxDim / Math.max(10, vbW, vbH));
        const pixW = Math.max(4, Math.round(vbW * pixScale));
        const pixH = Math.max(4, Math.round(vbH * pixScale));
        const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, pixW, pixH], true);
        const tmpCanvas = document.createElement('canvas');
        try {
          pix.clear(255);
          const drawDev = new mupdf.DrawDevice(
            mupdf.Matrix.concat(
              mupdf.Matrix.translate(-vx0, -vy0),
              mupdf.Matrix.scale(pixScale, pixScale)
            ),
            pix
          );
          try {
            displayList.run(drawDev, mupdf.Matrix.identity);
            drawDev.close();
          } finally {
            drawDev.destroy();
          }
          const rawPixels = pix.getPixels();
          const copy = new Uint8ClampedArray(rawPixels.length);
          copy.set(rawPixels);
          const actualW = pix.getWidth();
          const actualH = pix.getHeight();
          tmpCanvas.width = actualW;
          tmpCanvas.height = actualH;
          const tctx = tmpCanvas.getContext('2d');
          if (tctx) {
            tctx.putImageData(new ImageData(copy, actualW, actualH), 0, 0);
            const imgUrl = compressCanvasToWebpDataUrl(tmpCanvas, 900_000, 0.78);
            return {
              dataUrl: imgUrl,
              format: 'image',
              vectorPathCount: 0,
              textCount: 0,
              sizeKb: Math.round(imgUrl.length / 1024),
              note: reasonNote,
            };
          }
        } catch (pixErr) {
          console.warn('MuPDF high-DPI raster crop fallback:', pixErr);
        } finally {
          tmpCanvas.width = 0;
          tmpCanvas.height = 0;
          pix.destroy();
        }
      }

      if (fallbackCanvas) {
        const imgUrl = cropCanvasRegionToDataUrl(fallbackCanvas, crop, {
          maxOutputDim: 2200,
          targetMaxChars: 900_000,
        });
        return {
          dataUrl: imgUrl,
          format: 'image',
          vectorPathCount: 0,
          textCount: 0,
          sizeKb: Math.round(imgUrl.length / 1024),
          note: reasonNote,
        };
      }

      throw new Error('DisplayList MuPDF tidak tersedia untuk mengekstrak gambar.');
    };

    onProgress?.(42, 'Mengekstrak jalur vektor asli PDF...');
    await yieldUiFrame();

    const hasSvgGeometry = (svgStr: string): boolean =>
      /<(path|use|text|circle|rect|ellipse|polygon|polyline|line|image)\b/i.test(svgStr);

    const runMuPdfSvgWriter = (
      textOpt: 'text=path' | 'text=text',
      useCropFilter: boolean
    ): string | null => {
      let buf: import('mupdf').Buffer | null = null;
      let writer: import('mupdf').DocumentWriter | null = null;
      let svgDev: import('mupdf').Device | null = null;
      let filterDev: import('mupdf').Device | null = null;
      let filterAborted = false;

      try {
        buf = new mupdf.Buffer();
        writer = new mupdf.DocumentWriter(buf, 'svg', textOpt);
        svgDev = writer.beginPage([0, 0, vbW, vbH]);
        const targetDev = svgDev;
        const defaultCs = mupdf.ColorSpace.DeviceRGB;
        const defaultCol = [0, 0, 0] as import('mupdf').Color;
        const isFullPageCrop = crop.w >= 0.96 && crop.h >= 0.96;

        if (!useCropFilter || isFullPageCrop) {
          displayList.run(targetDev, cropTranslation);
        } else {
          filterDev = new mupdf.Device({
            fillPath(path, evenOdd, ctm, colorspace, color, alpha) {
              if (filterAborted || alpha < 0.03) return;
              let b: [number, number, number, number] | null = null;
              try {
                b = normRect(path.getBounds(null as unknown as import('mupdf').StrokeState, ctm));
              } catch {
                b = null;
              }
              if (!intersectsCrop(b)) return;
              const bw = b ? Math.max(0, b[2] - b[0]) : 0;
              const bh = b ? Math.max(0, b[3] - b[1]) : 0;
              const muColor = (color || defaultCol) as import('mupdf').Color;
              if (
                alpha >= 0.98 &&
                bw >= vw * 0.85 &&
                bh >= vh * 0.85 &&
                isMuPdfWhiteColor(colorspace, muColor)
              ) {
                return;
              }
              try {
                targetDev.fillPath(path, evenOdd, ctm, colorspace || defaultCs, muColor, alpha);
              } catch {
                filterAborted = true;
              }
            },
            strokePath(path, stroke, ctm, colorspace, color, alpha) {
              if (filterAborted || alpha < 0.03) return;
              let b: [number, number, number, number] | null = null;
              try {
                b = normRect(path.getBounds(stroke, ctm));
              } catch {
                b = null;
              }
              if (!intersectsCrop(b)) return;
              try {
                targetDev.strokePath(
                  path,
                  stroke,
                  ctm,
                  colorspace || defaultCs,
                  (color || defaultCol) as import('mupdf').Color,
                  alpha
                );
              } catch {
                filterAborted = true;
              }
            },
            clipPath(path, evenOdd, ctm) {
              if (filterAborted) return;
              try {
                targetDev.clipPath(path, evenOdd, ctm);
              } catch {
                filterAborted = true;
              }
            },
            clipStrokePath(path, stroke, ctm) {
              if (filterAborted) return;
              try {
                targetDev.clipStrokePath(path, stroke, ctm);
              } catch {
                filterAborted = true;
              }
            },
            fillText(text, ctm, colorspace, color, alpha) {
              if (filterAborted || alpha < 0.03) return;
              let b: [number, number, number, number] | null = null;
              try {
                b = normRect(text.getBounds(null as unknown as import('mupdf').StrokeState, ctm));
              } catch {
                b = null;
              }
              if (!intersectsCrop(b)) return;
              try {
                targetDev.fillText(
                  text,
                  ctm,
                  colorspace || defaultCs,
                  (color || defaultCol) as import('mupdf').Color,
                  alpha
                );
              } catch {
                filterAborted = true;
              }
            },
            strokeText(text, stroke, ctm, colorspace, color, alpha) {
              if (filterAborted || alpha < 0.03) return;
              let b: [number, number, number, number] | null = null;
              try {
                b = normRect(text.getBounds(stroke, ctm));
              } catch {
                b = null;
              }
              if (!intersectsCrop(b)) return;
              try {
                targetDev.strokeText(
                  text,
                  stroke,
                  ctm,
                  colorspace || defaultCs,
                  (color || defaultCol) as import('mupdf').Color,
                  alpha
                );
              } catch {
                filterAborted = true;
              }
            },
            clipText(text, ctm) {
              if (filterAborted) return;
              try {
                targetDev.clipText(text, ctm);
              } catch {
                filterAborted = true;
              }
            },
            clipStrokeText(text, stroke, ctm) {
              if (filterAborted) return;
              try {
                targetDev.clipStrokeText(text, stroke, ctm);
              } catch {
                filterAborted = true;
              }
            },
            ignoreText(text, ctm) {
              if (filterAborted) return;
              try {
                targetDev.ignoreText(text, ctm);
              } catch {
                filterAborted = true;
              }
            },
            fillShade(shade, ctm, alpha) {
              if (filterAborted || alpha < 0.03) return;
              try {
                const b = normRect(mupdf.Rect.transform(shade.getBounds(), ctm));
                if (!intersectsCrop(b)) return;
                targetDev.fillShade(shade, ctm, alpha);
              } catch {
                filterAborted = true;
              }
            },
            fillImage(image, ctm, alpha) {
              if (filterAborted || alpha < 0.03) return;
              try {
                const b = normRect(mupdf.Rect.transform([0, 0, 1, 1], ctm));
                if (!intersectsCrop(b)) return;
                targetDev.fillImage(image, ctm, alpha);
              } catch {
                filterAborted = true;
              }
            },
            fillImageMask(image, ctm, colorspace, color, alpha) {
              if (filterAborted || alpha < 0.03) return;
              try {
                const b = normRect(mupdf.Rect.transform([0, 0, 1, 1], ctm));
                if (!intersectsCrop(b)) return;
                targetDev.fillImageMask(
                  image,
                  ctm,
                  colorspace || defaultCs,
                  (color || defaultCol) as import('mupdf').Color,
                  alpha
                );
              } catch {
                filterAborted = true;
              }
            },
            clipImageMask(image, ctm) {
              if (filterAborted) return;
              try {
                targetDev.clipImageMask(image, ctm);
              } catch {
                filterAborted = true;
              }
            },
            popClip() {
              if (filterAborted) return;
              try {
                targetDev.popClip();
              } catch {
                filterAborted = true;
              }
            },
            beginMask(area, luminosity, colorspace, color) {
              if (filterAborted) return;
              try {
                targetDev.beginMask(
                  area,
                  luminosity,
                  colorspace || defaultCs,
                  (color || defaultCol) as import('mupdf').Color
                );
              } catch {
                filterAborted = true;
              }
            },
            endMask() {
              if (filterAborted) return;
              try {
                targetDev.endMask();
              } catch {
                filterAborted = true;
              }
            },
            beginGroup(area, colorspace, isolated, knockout, blendmode, alpha) {
              if (filterAborted) return;
              try {
                targetDev.beginGroup(
                  area,
                  colorspace || defaultCs,
                  isolated,
                  knockout,
                  blendmode,
                  alpha
                );
              } catch {
                filterAborted = true;
              }
            },
            endGroup() {
              if (filterAborted) return;
              try {
                targetDev.endGroup();
              } catch {
                filterAborted = true;
              }
            },
            beginTile(area, view, xstep, ystep, ctm, id, docId) {
              if (filterAborted) return 1;
              try {
                return targetDev.beginTile(area, view, xstep, ystep, ctm, id, docId);
              } catch {
                filterAborted = true;
                return 1;
              }
            },
            endTile() {
              if (filterAborted) return;
              try {
                targetDev.endTile();
              } catch {
                filterAborted = true;
              }
            },
            beginLayer(name) {
              if (filterAborted) return;
              try {
                targetDev.beginLayer(name);
              } catch {
                filterAborted = true;
              }
            },
            endLayer() {
              if (filterAborted) return;
              try {
                targetDev.endLayer();
              } catch {
                filterAborted = true;
              }
            },
          });

          displayList.run(filterDev, cropTranslation);
          filterDev.close();
          filterDev.destroy();
          filterDev = null;
        }

        writer.endPage();
        svgDev.destroy();
        svgDev = null;
        writer.close();
        writer = null;

        if (filterAborted) return null;
        const svgStr = buf.asString();
        if (!isPureRasterScan && (vectorCount + textCount > 0 || inspectErrored) && !hasSvgGeometry(svgStr)) {
          return null;
        }
        return svgStr;
      } catch {
        return null;
      } finally {
        try {
          filterDev?.destroy();
        } catch {
          // Ignore cleanup errors
        }
        try {
          svgDev?.destroy();
        } catch {
          // Ignore cleanup errors
        }
        try {
          writer?.close();
        } catch {
          // Ignore cleanup errors
        }
        try {
          buf?.destroy();
        } catch {
          // Ignore cleanup errors
        }
      }
    };

    const tryNativeTextMode = (
      textOpt: 'text=path' | 'text=text'
    ): VectorSvgExtractionResult | null => {
      // Try crop-trimmed device first (smallest output), then direct C/WASM DisplayList->SVG
      const rawMuPdfSvg =
        runMuPdfSvgWriter(textOpt, true) ?? runMuPdfSvgWriter(textOpt, false);
      if (!rawMuPdfSvg) return null;

      // Preserve MuPDF's original PDF coordinates 100% untouched (no coordinate rounding)
      const baseRawSvg = rawMuPdfSvg.replace(
        /(<svg\b[^>]*>)/i,
        `$1<rect x="0" y="0" width="${vbW}" height="${vbH}" fill="#ffffff"/>`
      );

      try {
        const svgDataUrl = sanitizeSvgToDataUrl(baseRawSvg, maxSvgChars);
        if (vectorCount <= 4 && textCount === 0 && isSvgWrappingOnlyRasterImage(svgDataUrl)) {
          return extractMuPdfRasterCropToImageUrl(
            'Halaman PDF ini hanya berisi gambar scan/foto (tanpa garis vektor asli); diimpor langsung sebagai gambar resolusi tinggi.'
          );
        }
        return {
          dataUrl: svgDataUrl,
          format: 'svg',
          vectorPathCount: vectorCount,
          textCount,
          sizeKb: Math.round(svgDataUrl.length / 1024),
        };
      } catch {
        return null;
      }
    };

    if (isPureRasterScan) {
      onProgress?.(68, 'Mengekstrak gambar scan PDF resolusi tinggi...');
      await yieldUiFrame();
      const rasterRes = extractMuPdfRasterCropToImageUrl(
        'Area PDF ini berisi gambar scan/foto (tanpa garis vektor asli); diimpor langsung sebagai gambar resolusi tinggi.'
      );
      onProgress?.(82, 'Gambar siap.');
      return rasterRes;
    }

    onProgress?.(68, 'Memverifikasi Vektor SVG asli PDF...');
    await yieldUiFrame();

    const nativePathRes = tryNativeTextMode('text=path');
    if (nativePathRes) {
      onProgress?.(82, 'Vektor SVG asli PDF siap.');
      return nativePathRes;
    }

    onProgress?.(74, 'Mengoptimalkan label teks vektor...');
    await yieldUiFrame();

    const nativeTextRes = tryNativeTextMode('text=text');
    if (nativeTextRes) {
      onProgress?.(82, 'Vektor SVG asli PDF siap.');
      return nativeTextRes;
    }

    if (vectorCount === 0 && textCount === 0) {
      onProgress?.(76, 'Mengekstrak gambar resolusi tinggi...');
      await yieldUiFrame();
      const rasterRes = extractMuPdfRasterCropToImageUrl(
        'Area crop berisi gambar; diimpor langsung sebagai gambar resolusi tinggi.'
      );
      onProgress?.(82, 'Gambar siap.');
      return rasterRes;
    }

    // Native vectors exist but MuPDF SVG writer failed: let caller fall back to PDF.js native vector ops
    return null;
  } finally {
    try {
      dl?.destroy();
    } catch {
      // Ignore cleanup errors
    }
    try {
      page.destroy();
    } catch {
      // Ignore cleanup errors
    }
  }
}

export async function estimatePdfRegionSvgSizeBytes(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  crop: NormalizedCropRect
): Promise<{ estimatedBytes: number; kind: 'native_vector' | 'raster_image' } | null> {
  try {
    const muHandle = await getOrOpenMuPdfDocument(pdfDoc);
    if (!muHandle) return null;
    const { mupdf, doc } = muHandle;
    const pageIdx = Math.max(0, Math.min(doc.countPages() - 1, pageNumber - 1));
    const page = doc.loadPage(pageIdx);
    let dl: import('mupdf').DisplayList | null = null;

    try {
      const rawBounds = page.getBounds();
      const bx0 = Math.min(Number(rawBounds[0] ?? 0), Number(rawBounds[2] ?? 600));
      const by0 = Math.min(Number(rawBounds[1] ?? 0), Number(rawBounds[3] ?? 800));
      const bx1 = Math.max(Number(rawBounds[0] ?? 0), Number(rawBounds[2] ?? 600));
      const by1 = Math.max(Number(rawBounds[1] ?? 0), Number(rawBounds[3] ?? 800));
      const pageW = Math.max(1, bx1 - bx0);
      const pageH = Math.max(1, by1 - by0);

      const vx0 = bx0 + clampCropVal(crop.x) * pageW;
      const vy0 = by0 + clampCropVal(crop.y) * pageH;
      const vw = Math.max(10, clampCropVal(crop.w) * pageW);
      const vh = Math.max(10, clampCropVal(crop.h) * pageH);
      const pad = 16;

      const intersects = (b: import('mupdf').Rect | null | undefined) => {
        if (!b || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) return true;
        const x0 = Math.min(b[0], b[2]);
        const y0 = Math.min(b[1], b[3]);
        const x1 = Math.max(b[0], b[2]);
        const y1 = Math.max(b[1], b[3]);
        return x1 >= -pad && x0 <= vw + pad && y1 >= -pad && y0 <= vh + pad;
      };

      let pathCount = 0;
      let textOps = 0;
      let rasterImages = 0;
      dl = page.toDisplayList(true);
      const inspectDev = new mupdf.Device({
        fillPath(path, _eo, ctm, _cs, _col, alpha) {
          if (alpha < 0.03) return;
          try {
            const b = path.getBounds(null as unknown as import('mupdf').StrokeState, ctm);
            if (intersects(b)) pathCount += 1;
          } catch {
            pathCount += 1;
          }
        },
        strokePath(path, stroke, ctm, _cs, _col, alpha) {
          if (alpha < 0.03) return;
          try {
            const b = path.getBounds(stroke, ctm);
            if (intersects(b)) pathCount += 1;
          } catch {
            pathCount += 1;
          }
        },
        fillText(text, ctm, _cs, _col, alpha) {
          if (alpha < 0.03) return;
          try {
            const b = text.getBounds(null as unknown as import('mupdf').StrokeState, ctm);
            if (intersects(b)) textOps += 1;
          } catch {
            textOps += 1;
          }
        },
        fillImage(_img, ctm, alpha) {
          if (alpha < 0.03) return;
          try {
            const b = mupdf.Rect.transform([0, 0, 1, 1], ctm);
            if (intersects(b) && Math.abs(b[2] - b[0]) >= 60 && Math.abs(b[3] - b[1]) >= 60) {
              rasterImages += 1;
            }
          } catch {
            // Ignore
          }
        },
      });
      dl.run(inspectDev, mupdf.Matrix.translate(-vx0, -vy0));
      inspectDev.close();
      inspectDev.destroy();

      const looksRasterOnly = pathCount <= 4 && textOps === 0 && rasterImages > 0;
      if (looksRasterOnly) {
        const approxRasterBytes = Math.round(
          Math.max(120 * 1024, Math.min(900 * 1024, vw * vh * 1.1))
        );
        return { estimatedBytes: approxRasterBytes, kind: 'raster_image' };
      }

      // Rough realistic base64 SVG byte estimate: ~220 chars per vector path + ~650 per text block
      const rawSvgBytes = 1200 + pathCount * 220 + textOps * 650 + rasterImages * 90_000;
      const base64Bytes = Math.round(rawSvgBytes * 1.34);
      return { estimatedBytes: Math.max(12 * 1024, base64Bytes), kind: 'native_vector' };
    } finally {
      try {
        dl?.destroy();
      } catch {
        // Ignore
      }
      try {
        page.destroy();
      } catch {
        // Ignore
      }
    }
  } catch {
    return null;
  }
}

export async function extractPdfRegionToSvgDataUrl(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  crop: NormalizedCropRect,
  fallbackCanvas?: HTMLCanvasElement | null,
  options?: { maxSvgChars?: number; onProgress?: (pct: number, label: string) => void }
): Promise<VectorSvgExtractionResult> {
  const maxSvgChars = options?.maxSvgChars ?? 60_000_000;
  const onProgress = options?.onProgress;

  // Primary engine: Artifex MuPDF (same core vector rendering engine as WPS Office iPad)
  try {
    onProgress?.(10, 'Memuat mesin vektor PDF...');
    const muHandle = await getOrOpenMuPdfDocument(pdfDoc);
    if (muHandle) {
      const muRes = await extractPdfRegionToSvgWithMuPdfDoc({
        mupdf: muHandle.mupdf,
        doc: muHandle.doc,
        pageNumber,
        crop,
        fallbackCanvas,
        maxSvgChars,
        onProgress,
      });
      if (muRes) return muRes;
    }
  } catch (muErr) {
    console.warn('MuPDF SVG extraction fallback to PDF.js operator parser:', muErr);
  }

  onProgress?.(40, 'Mengekstrak operator vektor PDF...');
  await yieldUiFrame();

  // Fallback engine: PDF.js operator list SVG builder
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const opList = await page.getOperatorList();
  const textContent = await page.getTextContent();

  const vx0 = clampCropVal(crop.x) * viewport.width;
  const vy0 = clampCropVal(crop.y) * viewport.height;
  const vw = Math.max(10, clampCropVal(crop.w) * viewport.width);
  const vh = Math.max(10, clampCropVal(crop.h) * viewport.height);
  const vpTransform = viewport.transform as [number, number, number, number, number, number];

  const cropCanvasImageFallback = (reasonNote?: string): VectorSvgExtractionResult | null => {
    if (!fallbackCanvas || fallbackCanvas.width < 4 || fallbackCanvas.height < 4) return null;
    const imgUrl = cropCanvasRegionToDataUrl(fallbackCanvas, crop, {
      maxOutputDim: 2200,
      targetMaxChars: 900_000,
    });
    return {
      dataUrl: imgUrl,
      format: 'image',
      vectorPathCount: 0,
      textCount: 0,
      sizeKb: Math.round(imgUrl.length / 1024),
      note: reasonNote,
    };
  };

  // Try 2-decimal precision first, fall back to 1-decimal precision if large
  for (const decimals of [2, 1]) {
    const built = buildSvgFromOps({
      opList,
      textItems: textContent.items,
      viewportTransform: vpTransform,
      vx0,
      vy0,
      vw,
      vh,
      decimals,
    });

    const hasMeaningfulVectorGeometry =
      built.vectorPathCount >= 5 ||
      built.keptSegmentCount >= 8 ||
      (built.vectorPathCount >= 1 && built.cropRasterImageCount === 0);

    if (
      !hasMeaningfulVectorGeometry &&
      (built.cropRasterImageCount > 0 || (built.rasterImageOpCount > 0 && built.vectorPathCount === 0)) &&
      built.textCount < 3
    ) {
      const imgRes = cropCanvasImageFallback(
        'Area PDF ini berisi gambar scan/foto; diimpor langsung sebagai gambar resolusi tinggi.'
      );
      if (imgRes) return imgRes;
    }

    if (built.vectorPathCount === 0 && built.textCount === 0) {
      const imgRes = cropCanvasImageFallback(
        'Area crop tidak memiliki objek vektor native; diimpor langsung sebagai gambar.'
      );
      if (imgRes) return imgRes;
    }

    try {
      const svgDataUrl = sanitizeSvgToDataUrl(built.svgString, maxSvgChars);
      return {
        dataUrl: svgDataUrl,
        format: 'svg',
        vectorPathCount: built.vectorPathCount,
        textCount: built.textCount,
        sizeKb: Math.round(svgDataUrl.length / 1024),
      };
    } catch {
      if (decimals === 1) {
        const imgRes = cropCanvasImageFallback(
          `Diagram memiliki ${built.vectorPathCount.toLocaleString()} garis; diimpor sebagai gambar resolusi tinggi.`
        );
        if (imgRes) return imgRes;
      }
    }
  }

  const finalImg = cropCanvasImageFallback('Diimpor sebagai gambar resolusi tinggi.');
  if (finalImg) return finalImg;
  throw new Error('Gagal mengekstrak diagram dari halaman PDF.');
}

function clampCropVal(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function normalizePosToken(raw: string): string {
  return raw
    .trim()
    .replace(/^[([{#*•·\-–—\s]+|[)\]}.,:;#*•·\-–—\s]+$/g, '')
    .toUpperCase();
}

const PDF_CALLOUT_PREV_PREFIX_BLOCKLIST = new Set([
  'FIG', 'PAGE', 'HAL', 'REV', 'GROUP', 'GRP', 'CAT', 'SEC', 'SECTION',
  'NO', 'QTY', 'M', 'R', 'X', 'PART', 'CODE', 'TYPE', 'SERIE', 'SERIES',
  'DC', 'DT', 'PDE', 'XPI', 'HPI', 'EURO', 'ISO', 'DIN', 'SAE', 'STEP',
  'SCALE', 'POS', 'PO', 'ITEM', 'REF', 'DWG', 'SHEET', 'MOD', 'VER',
]);

const PDF_CALLOUT_NEXT_UNIT_BLOCKLIST = new Set([
  'MM', 'CM', 'DM', 'KM', 'NM', 'KG', 'GR', 'G', 'MG', 'ML', 'CL', 'DL',
  'L', 'BAR', 'PSI', 'KPA', 'MPA', 'KW', 'HP', 'HZ', 'RPM', 'VDC', 'VAC',
  'V', 'A', 'W', 'OHM', 'DEG', 'PCS', 'PC', 'EA', 'SET', 'X', 'MIN', 'SEC',
]);

function isDimensionOrUnitToken(rawToken: string): boolean {
  const upper = rawToken.trim().toUpperCase();
  if (/^\d+(\.\d+)?(MM|CM|DM|KM|NM|KG|G|L|ML|BAR|PSI|KPA|MPA|KW|HP|HZ|RPM|V|A|W|OHM)$/.test(upper)) {
    return true;
  }
  if (/^(M\d+[X×]\d+|Ø\d+|R\d+(\.\d+)?|\d+[X×]\d+)$/.test(upper)) {
    return true;
  }
  return false;
}

export async function extractPdfCalloutHotspots(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number,
  crop: NormalizedCropRect,
  bomPositions: string[],
  options?: {
    allowOcrFallback?: boolean;
    discoverNumericCallouts?: boolean;
    forceOcrFallback?: boolean;
    fallbackCanvas?: HTMLCanvasElement | null;
    onProgress?: (pct: number, label: string) => void;
  }
): Promise<PartCalloutHotspot[]> {
  const discoverNumericCallouts = options?.discoverNumericCallouts ?? true;
  const exactPosMap = new Map<string, string>();
  const loosePosMap = new Map<string, string>();
  const uniqueTargetPositions = new Set<string>();

  const compactPosMap = new Map<string, string>();
  for (const rawPos of bomPositions) {
    const clean = normalizePosToken(rawPos);
    if (!clean) continue;
    const canonicalDisplay = rawPos.trim();
    exactPosMap.set(clean, canonicalDisplay);
    uniqueTargetPositions.add(canonicalDisplay);
    const stripped = clean.replace(/^0+(?=\d)/, '');
    if (stripped && !exactPosMap.has(stripped) && !loosePosMap.has(stripped)) {
      loosePosMap.set(stripped, canonicalDisplay);
    }
    const compactKey = clean.replace(/[^A-Z0-9]/g, '');
    if (compactKey && !exactPosMap.has(compactKey) && !compactPosMap.has(compactKey)) {
      compactPosMap.set(compactKey, canonicalDisplay);
    }
  }
  if (exactPosMap.size === 0 && !discoverNumericCallouts) return [];

  const resolvePosToken = (
    rawToken: string
  ): { pos: string; isExact: boolean; isDiscovered: boolean } | null => {
    const clean = normalizePosToken(rawToken);
    if (!clean || clean.length > 12) return null;
    const exact = exactPosMap.get(clean);
    if (exact) return { pos: exact, isExact: true, isDiscovered: false };
    const stripped = clean.replace(/^0+(?=\d)/, '');
    if (stripped) {
      const exactStripped = exactPosMap.get(stripped);
      if (exactStripped) return { pos: exactStripped, isExact: false, isDiscovered: false };
      const loose = loosePosMap.get(stripped);
      if (loose) return { pos: loose, isExact: false, isDiscovered: false };
    }
    const compactKey = clean.replace(/[^A-Z0-9]/g, '');
    if (compactKey) {
      const compactHit =
        exactPosMap.get(compactKey) ??
        loosePosMap.get(compactKey) ??
        compactPosMap.get(compactKey);
      if (compactHit) return { pos: compactHit, isExact: false, isDiscovered: false };
    }

    if (discoverNumericCallouts && /^0*[1-9]\d{0,2}$/.test(clean)) {
      const val = parseInt(clean, 10);
      if (val >= 1 && val <= 999) {
        return { pos: String(val), isExact: true, isDiscovered: true };
      }
    }

    return null;
  };

  const foundByPos = new Map<string, { spot: PartCalloutHotspot; score: number }>();
  const recordHit = (
    pos: string,
    xPercent: number,
    yPercent: number,
    sizePercent: number,
    score: number
  ) => {
    if (xPercent < 1.5 || xPercent > 98.5 || yPercent < 1.5 || yPercent > 98.5) return;
    const clampedSize = Math.round(Math.max(0.9, Math.min(5.0, sizePercent)) * 100) / 100;
    const existing = foundByPos.get(pos);
    if (!existing || score > existing.score) {
      foundByPos.set(pos, {
        score,
        spot: {
          pos,
          xPercent: Math.round(xPercent * 10) / 10,
          yPercent: Math.round(yPercent * 10) / 10,
          sizePercent: clampedSize,
        },
      });
    }
  };

  // Pass 1: MuPDF character-quad StructuredText (merges split digits like "1"+"4" -> "14" and splits wide horizontal gaps)
  let muHandle: { mupdf: typeof import('mupdf'); doc: import('mupdf').Document } | null = null;
  try {
    muHandle = await getOrOpenMuPdfDocument(pdfDoc);
    if (muHandle) {
      const { doc } = muHandle;
      const pageIdx = Math.max(0, Math.min(doc.countPages() - 1, pageNumber - 1));
      const muPage = doc.loadPage(pageIdx);
      let st: import('mupdf').StructuredText | null = null;
      try {
        const rawB = muPage.getBounds();
        const bx0 = Math.min(Number(rawB[0] ?? 0), Number(rawB[2] ?? 600));
        const by0 = Math.min(Number(rawB[1] ?? 0), Number(rawB[3] ?? 800));
        const bx1 = Math.max(Number(rawB[0] ?? 0), Number(rawB[2] ?? 600));
        const by1 = Math.max(Number(rawB[1] ?? 0), Number(rawB[3] ?? 800));
        const pageW = Math.max(1, bx1 - bx0);
        const pageH = Math.max(1, by1 - by0);

        const vx0 = bx0 + clampCropVal(crop.x) * pageW;
        const vy0 = by0 + clampCropVal(crop.y) * pageH;
        const vw = Math.max(10, clampCropVal(crop.w) * pageW);
        const vh = Math.max(10, clampCropVal(crop.h) * pageH);

        st = muPage.toStructuredText('preserve-whitespace');

        interface MuChar {
          c: string;
          x0: number;
          y0: number;
          x1: number;
          y1: number;
          size: number;
        }
        const linesChars: MuChar[][] = [];
        let activeLine: MuChar[] = [];

        st.walk({
          beginLine() {
            activeLine = [];
          },
          onChar(c, _origin, _font, size, quad) {
            const xs = [quad[0], quad[2], quad[4], quad[6]];
            const ys = [quad[1], quad[3], quad[5], quad[7]];
            activeLine.push({
              c,
              x0: Math.min(...xs),
              y0: Math.min(...ys),
              x1: Math.max(...xs),
              y1: Math.max(...ys),
              size: Math.max(4, size || 8),
            });
          },
          endLine() {
            if (activeLine.length > 0) {
              linesChars.push(activeLine);
              activeLine = [];
            }
          },
        });

        for (const chars of linesChars) {
          interface LineToken {
            text: string;
            minX: number;
            minY: number;
            maxX: number;
            maxY: number;
            avgSize: number;
            tokStartIdx: number;
            tokEndIdx: number;
          }
          const tokens: LineToken[] = [];
          let curChars: MuChar[] = [];

          const flushToken = () => {
            if (curChars.length === 0) return;
            const text = curChars.map((ch) => ch.c).join('').trim();
            if (text) {
              let minX = Infinity;
              let minY = Infinity;
              let maxX = -Infinity;
              let maxY = -Infinity;
              let sumSize = 0;
              for (const ch of curChars) {
                if (ch.x0 < minX) minX = ch.x0;
                if (ch.y0 < minY) minY = ch.y0;
                if (ch.x1 > maxX) maxX = ch.x1;
                if (ch.y1 > maxY) maxY = ch.y1;
                sumSize += ch.size;
              }
              const idx = tokens.length;
              tokens.push({
                text,
                minX,
                minY,
                maxX,
                maxY,
                avgSize: sumSize / curChars.length,
                tokStartIdx: idx,
                tokEndIdx: idx,
              });
            }
            curChars = [];
          };

          for (let i = 0; i < chars.length; i += 1) {
            const ch = chars[i];
            if (!ch.c || /^\s$/.test(ch.c)) {
              flushToken();
              continue;
            }
            if (curChars.length > 0) {
              const prev = curChars[curChars.length - 1];
              const refSize = Math.max(prev.size, ch.size);
              const dxGap = Math.max(0, ch.x0 - prev.x1);
              const dyGap = Math.abs((ch.y0 + ch.y1) / 2 - (prev.y0 + prev.y1) / 2);
              const splitTol = Math.max(1.8, refSize * 0.42);
              // Break token if horizontal gap is wide or characters sit on separate baselines
              if (dxGap > splitTol || (dyGap > refSize * 0.65 && Math.max(0, ch.y0 - prev.y1) > splitTol)) {
                flushToken();
              }
            }
            curChars.push(ch);
          }
          flushToken();

          if (tokens.length === 0) continue;
          const hasLongPartNumberOnLine = tokens.some((t) => {
            const cleaned = normalizePosToken(t.text).replace(/[^A-Z0-9]/g, '');
            return cleaned.length >= 5 && /\d{5,}/.test(cleaned);
          });
          const alphaWords = tokens.filter((t) => {
            if (!/[A-Z]{3,}/i.test(t.text) || /\d/.test(t.text)) return false;
            const resolved = resolvePosToken(t.text);
            return !resolved || resolved.isDiscovered;
          }).length;

          // Merge contiguous fragmented short tokens on the same line (e.g. "1"+"0"+"2"+"A" -> "102A", "1"+"4" -> "14")
          const mergedTokens: LineToken[] = [...tokens];
          for (let tIdx = 0; tIdx < tokens.length - 1; tIdx += 1) {
            const first = tokens[tIdx];
            if (first.text.length > 4 || !/^[0-9A-Z\-]{1,4}$/i.test(first.text)) continue;
            let acc = first.text;
            let minX = first.minX;
            let minY = first.minY;
            let maxX = first.maxX;
            let maxY = first.maxY;
            let maxAvg = first.avgSize;
            let prev = first;
            for (let tNext = tIdx + 1; tNext < Math.min(tokens.length, tIdx + 5); tNext += 1) {
              const cand = tokens[tNext];
              if (cand.text.length > 4 || !/^[0-9A-Z\-]{1,4}$/i.test(cand.text)) break;
              const refS = Math.max(prev.avgSize, cand.avgSize);
              const gapX = cand.minX - prev.maxX;
              const dy = Math.abs((prev.minY + prev.maxY) / 2 - (cand.minY + cand.maxY) / 2);
              if (dy > refS * 0.45 || gapX < -refS * 0.25 || gapX > refS * 0.72) break;
              acc += cand.text;
              minX = Math.min(minX, cand.minX);
              minY = Math.min(minY, cand.minY);
              maxX = Math.max(maxX, cand.maxX);
              maxY = Math.max(maxY, cand.maxY);
              maxAvg = Math.max(maxAvg, cand.avgSize);
              if (acc.length <= 12) {
                mergedTokens.push({
                  text: acc,
                  minX,
                  minY,
                  maxX,
                  maxY,
                  avgSize: maxAvg,
                  tokStartIdx: tIdx,
                  tokEndIdx: tNext,
                });
              }
              prev = cand;
            }
          }

          for (const tok of mergedTokens) {
            if (/^(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d+:\d+)$/.test(tok.text.trim())) {
              continue;
            }
            const prevRawToken =
              tok.tokStartIdx > 0 ? normalizePosToken(tokens[tok.tokStartIdx - 1]?.text || '') : '';
            const nextRawToken =
              tok.tokEndIdx + 1 < tokens.length
                ? normalizePosToken(tokens[tok.tokEndIdx + 1]?.text || '')
                : '';

            const subTokens = /[\/,]/.test(tok.text) ? tok.text.split(/[\/,]/) : [tok.text];
            const tokW = Math.max(2, tok.maxX - tok.minX);
            const tokH = Math.max(4, tok.maxY - tok.minY);

            for (let sIdx = 0; sIdx < subTokens.length; sIdx += 1) {
              const subRaw = subTokens[sIdx];
              const match = resolvePosToken(subRaw);
              if (!match) continue;
              if (!exactPosMap.has(normalizePosToken(subRaw)) && isDimensionOrUnitToken(subRaw)) {
                continue;
              }
              if (match.isDiscovered) {
                if (hasLongPartNumberOnLine || alphaWords >= 2) continue;
                if (prevRawToken && PDF_CALLOUT_PREV_PREFIX_BLOCKLIST.has(prevRawToken)) continue;
                if (nextRawToken && PDF_CALLOUT_NEXT_UNIT_BLOCKLIST.has(nextRawToken)) continue;
                if (tokH < 3 || tokH > vh * 0.08 || tokW > vw * 0.14) continue;
              }

              const cx =
                subTokens.length === 1
                  ? (tok.minX + tok.maxX) / 2
                  : tok.minX + ((sIdx + 0.5) / subTokens.length) * tokW;
              const cy = (tok.minY + tok.maxY) / 2;

              const xPercent = ((cx - vx0) / vw) * 100;
              const yPercent = ((cy - vy0) / vh) * 100;
              const sizePercent = (Math.max(tok.avgSize, tokH * 0.9) / vw) * 100 * 1.15;

              const isolatedBonus = tokens.length === 1 && alphaWords === 0 ? 4 : alphaWords <= 1 ? 1 : -8;
              const edgePenalty =
                yPercent < 5 || yPercent > 95 || xPercent < 4 || xPercent > 96 ? -2 : 0;
              const baseScore = match.isDiscovered ? 8 : match.isExact ? 12 : 9;
              const score = baseScore + isolatedBonus + edgePenalty;

              recordHit(match.pos, xPercent, yPercent, sizePercent, score);
            }
          }
        }
      } finally {
        try {
          st?.destroy();
        } catch {
          // Ignore
        }
        try {
          muPage.destroy();
        } catch {
          // Ignore
        }
      }
    }
  } catch {
    // Continue cleanly with PDF.js pass
  }

  // Pass 2: Upgraded PDF.js text layer (supports multi-callout lines & adjacent fragmented single-char digits)
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();

  const vx0 = clampCropVal(crop.x) * viewport.width;
  const vy0 = clampCropVal(crop.y) * viewport.height;
  const vw = Math.max(10, clampCropVal(crop.w) * viewport.width);
  const vh = Math.max(10, clampCropVal(crop.h) * viewport.height);
  const vpTransform = viewport.transform as [number, number, number, number, number, number];
  const vpScale = Math.max(0.01, Math.hypot(vpTransform[0], vpTransform[1]));

  interface PdfJsSpan {
    str: string;
    x: number;
    y: number;
    width: number;
    fontSize: number;
  }
  const pdfJsSpans: PdfJsSpan[] = [];
  for (const item of textContent.items) {
    if (!('str' in item)) continue;
    const rawStr = item.str;
    if (!rawStr || !rawStr.trim()) continue;
    const m = Util.transform(vpTransform, item.transform);
    const fontSize = Math.max(4, Math.hypot(m[0], m[1]) || (item.height || 8) * vpScale);
    const visualWidth = Math.max(fontSize * 0.45, (item.width || rawStr.trim().length * 4) * vpScale);
    pdfJsSpans.push({
      str: rawStr.trim(),
      x: m[4],
      y: m[5],
      width: visualWidth,
      fontSize,
    });
  }

  // Merge contiguous fragmented short tokens like "1"+"0"+"2"+"A" -> "102A" on same baseline
  const mergedSpans: PdfJsSpan[] = [...pdfJsSpans];
  for (let i = 0; i < pdfJsSpans.length - 1; i += 1) {
    const first = pdfJsSpans[i];
    if (first.str.length > 4 || !/^[0-9A-Z\-]{1,4}$/i.test(first.str)) continue;
    let acc = first.str;
    let minX = first.x;
    let maxRight = first.x + first.width;
    let sumY = first.y;
    let count = 1;
    let maxFont = first.fontSize;
    let prev = first;
    for (let j = i + 1; j < Math.min(pdfJsSpans.length, i + 5); j += 1) {
      const cand = pdfJsSpans[j];
      if (cand.str.length > 4 || !/^[0-9A-Z\-]{1,4}$/i.test(cand.str)) break;
      const refS = Math.max(prev.fontSize, cand.fontSize);
      if (Math.abs(prev.y - cand.y) > refS * 0.35) break;
      const gap = cand.x - (prev.x + prev.width);
      if (gap < -prev.fontSize * 0.25 || gap > refS * 0.55) break;
      acc += cand.str;
      minX = Math.min(minX, cand.x);
      maxRight = Math.max(maxRight, cand.x + cand.width);
      sumY += cand.y;
      count += 1;
      maxFont = Math.max(maxFont, cand.fontSize);
      if (acc.length <= 12) {
        mergedSpans.push({
          str: acc,
          x: minX,
          y: sumY / count,
          width: maxRight - minX,
          fontSize: maxFont,
        });
      }
      prev = cand;
    }
  }

  for (const span of mergedSpans) {
    const trimmed = span.str;
    const tokenMatches = Array.from(trimmed.matchAll(/\S+/g));
    if (tokenMatches.length === 0) continue;
    const hasLongPartNumberOnLine = tokenMatches.some((m) => {
      const cleaned = normalizePosToken(m[0]).replace(/[^A-Z0-9]/g, '');
      return cleaned.length >= 5 && /\d{5,}/.test(cleaned);
    });
    const alphaWords = tokenMatches.filter((m) => {
      const txt = m[0];
      if (!/[A-Z]{3,}/i.test(txt) || /\d/.test(txt)) return false;
      const resolved = resolvePosToken(txt);
      return !resolved || resolved.isDiscovered;
    }).length;

    for (let tIdx = 0; tIdx < tokenMatches.length; tIdx += 1) {
      const tm = tokenMatches[tIdx];
      const tokenStr = tm[0];
      const tokenOffset = tm.index ?? 0;
      if (/^(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d+:\d+)$/.test(tokenStr.trim())) continue;

      const prevRawToken =
        tIdx > 0 ? normalizePosToken(tokenMatches[tIdx - 1]?.[0] || '') : '';
      const nextRawToken =
        tIdx + 1 < tokenMatches.length
          ? normalizePosToken(tokenMatches[tIdx + 1]?.[0] || '')
          : '';

      const subTokens = /[\/,]/.test(tokenStr) ? tokenStr.split(/[\/,]/) : [tokenStr];
      const fracStart = tokenOffset / Math.max(1, trimmed.length);
      const fracSpan = tokenStr.length / Math.max(1, trimmed.length);

      for (let sIdx = 0; sIdx < subTokens.length; sIdx += 1) {
        const subRaw = subTokens[sIdx];
        const match = resolvePosToken(subRaw);
        if (!match) continue;
        if (!exactPosMap.has(normalizePosToken(subRaw)) && isDimensionOrUnitToken(subRaw)) {
          continue;
        }
        if (match.isDiscovered) {
          if (hasLongPartNumberOnLine || alphaWords >= 2) continue;
          if (prevRawToken && PDF_CALLOUT_PREV_PREFIX_BLOCKLIST.has(prevRawToken)) continue;
          if (nextRawToken && PDF_CALLOUT_NEXT_UNIT_BLOCKLIST.has(nextRawToken)) continue;
          const approxTokW = span.width * fracSpan;
          if (span.fontSize < 3 || span.fontSize > vh * 0.08 || approxTokW > vw * 0.14) continue;
        }

        const subCenterFrac =
          tokenMatches.length === 1 && subTokens.length === 1
            ? 0.5
            : fracStart + ((sIdx + 0.5) / subTokens.length) * fracSpan;
        const centerX = span.x + subCenterFrac * span.width;
        const centerY = span.y - span.fontSize * 0.35;

        const xPercent = ((centerX - vx0) / vw) * 100;
        const yPercent = ((centerY - vy0) / vh) * 100;
        const sizePercent = (span.fontSize / vw) * 100 * 1.15;

        const isolatedBonus =
          tokenMatches.length === 1 && alphaWords === 0 ? 4 : alphaWords <= 1 ? 1 : -8;
        const edgePenalty =
          yPercent < 5 || yPercent > 95 || xPercent < 4 || xPercent > 96 ? -2 : 0;
        const baseScore = match.isDiscovered ? 7 : match.isExact ? 11 : 8;
        const score = baseScore + isolatedBonus + edgePenalty;

        recordHit(match.pos, xPercent, yPercent, sizePercent, score);
      }
    }
  }

  // Pass 3: Multi-pass zoomed OCR fallback whenever targets are missing or forced/raster scan
  const shouldRunOcrFallback =
    Boolean(options?.allowOcrFallback) &&
    typeof document !== 'undefined' &&
    (Boolean(options?.forceOcrFallback) ||
      foundByPos.size < uniqueTargetPositions.size ||
      (discoverNumericCallouts && foundByPos.size < 3));

  if (shouldRunOcrFallback) {
    options?.onProgress?.(85, 'Memindai angka Callout tambahan (OCR diagram)...');
    let tempMuCanvas: HTMLCanvasElement | null = null;
    try {
      let ocrSourceCanvas: HTMLCanvasElement | null = null;
      let ocrCrop: NormalizedCropRect | null = crop;

      if (muHandle) {
        const { mupdf, doc } = muHandle;
        const pageIdx = Math.max(0, Math.min(doc.countPages() - 1, pageNumber - 1));
        const muPage = doc.loadPage(pageIdx);
        let dl: import('mupdf').DisplayList | null = null;
        let pix: import('mupdf').Pixmap | null = null;
        let drawDev: import('mupdf').DrawDevice | null = null;
        try {
          const rawB = muPage.getBounds();
          const bx0 = Math.min(Number(rawB[0] ?? 0), Number(rawB[2] ?? 600));
          const by0 = Math.min(Number(rawB[1] ?? 0), Number(rawB[3] ?? 800));
          const pageW = Math.max(1, Math.max(Number(rawB[0] ?? 0), Number(rawB[2] ?? 600)) - bx0);
          const pageH = Math.max(1, Math.max(Number(rawB[1] ?? 0), Number(rawB[3] ?? 800)) - by0);
          const rvx0 = bx0 + clampCropVal(crop.x) * pageW;
          const rvy0 = by0 + clampCropVal(crop.y) * pageH;
          const rvw = Math.max(10, clampCropVal(crop.w) * pageW);
          const rvh = Math.max(10, clampCropVal(crop.h) * pageH);

          const scale = Math.min(4.5, 2400 / Math.max(rvw, rvh, 10));
          const pw = Math.max(16, Math.round(rvw * scale));
          const ph = Math.max(16, Math.round(rvh * scale));

          dl = muPage.toDisplayList(true);
          pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, pw, ph], true);
          pix.clear(255);
          drawDev = new mupdf.DrawDevice(
            mupdf.Matrix.concat(mupdf.Matrix.translate(-rvx0, -rvy0), mupdf.Matrix.scale(scale, scale)),
            pix
          );
          dl.run(drawDev, mupdf.Matrix.identity);
          drawDev.close();
          drawDev.destroy();
          drawDev = null;

          tempMuCanvas = document.createElement('canvas');
          tempMuCanvas.width = pw;
          tempMuCanvas.height = ph;
          const ctx = tempMuCanvas.getContext('2d');
          if (ctx) {
            const rawPixels = pix.getPixels();
            const imgData = new ImageData(new Uint8ClampedArray(rawPixels), pw, ph);
            ctx.putImageData(imgData, 0, 0);
            ocrSourceCanvas = tempMuCanvas;
            ocrCrop = null;
          }
        } finally {
          try {
            drawDev?.destroy();
          } catch {
            // Ignore
          }
          try {
            pix?.destroy();
          } catch {
            // Ignore
          }
          try {
            dl?.destroy();
          } catch {
            // Ignore
          }
          try {
            muPage.destroy();
          } catch {
            // Ignore
          }
        }
      }

      if (!ocrSourceCanvas && options?.fallbackCanvas && options.fallbackCanvas.width >= 16) {
        ocrSourceCanvas = options.fallbackCanvas;
        ocrCrop = crop;
      }

      if (ocrSourceCanvas) {
        const { detectOcrCalloutCandidates } = await import('./canvasOcrExtractor');
        const ocrHits = await detectOcrCalloutCandidates(
          ocrSourceCanvas,
          ocrCrop,
          bomPositions,
          {
            discoverNumericCallouts,
            forceFullZoomScan: Boolean(
              options?.forceOcrFallback ||
                uniqueTargetPositions.size === 0 ||
                foundByPos.size < uniqueTargetPositions.size
            ),
            onProgress: options?.onProgress,
          }
        );
        for (const hit of ocrHits) {
          recordHit(
            hit.spot.pos,
            hit.spot.xPercent,
            hit.spot.yPercent,
            hit.spot.sizePercent ?? 1.8,
            hit.score
          );
        }
      }
    } catch {
      // Non-fatal: keep text-layer hotspots already found
    } finally {
      if (tempMuCanvas) {
        tempMuCanvas.width = 0;
        tempMuCanvas.height = 0;
      }
    }
  }

  return Array.from(foundByPos.values()).map((entry) => entry.spot);
}



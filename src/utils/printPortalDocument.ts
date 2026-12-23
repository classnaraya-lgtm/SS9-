import { flushSync } from 'react-dom';
import { resolveLocalMediaUrl } from '../services/localPortalStore';
import { ManualTableBlock } from '../types';
import { normalizeTableRows } from '../components/ManualTableEditor';

export type PrintableDocumentSpec =
  | {
      kind: 'parts';
      title: string;
      subtitle: string;
      diagramUrl: string;
      diagramCaption?: string;
      rows: Array<{
        pos: string;
        partNumber: string;
        description: string;
        qty: number | string;
        note?: string;
      }>;
    }
  | {
      kind: 'manual';
      title: string;
      docCode: string;
      tabLabel: string;
      metaLine?: string;
      summary: string;
      steps: string[];
      specs: Array<{ label: string; value: string }>;
      diagrams?: Array<{ url: string; caption?: string }>;
      tables?: ManualTableBlock[];
    }
  | {
      kind: 'picklist';
      title: string;
      subtitle: string;
      rows: Array<{
        partNumber: string;
        description: string;
        groupCode: string;
        assemblyTitle: string;
        quantity: number;
        note?: string;
      }>;
    };

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeImageSrc(src: string): string {
  const trimmed = (src || '').trim();
  if (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/')
  ) {
    return trimmed;
  }
  return '';
}

function makeDocSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'cetak-portal-ss9'
  );
}

export function buildStandalonePrintHtml(
  doc: PrintableDocumentSpec,
  options?: { includePrintBar?: boolean }
): string {
  const includePrintBar = options?.includePrintBar ?? true;
  const printedAt = new Date().toLocaleString('id-ID');
  let bodyContent = '';

  if (doc.kind === 'parts') {
    const safeImg = sanitizeImageSrc(doc.diagramUrl);
    const rowsHtml = doc.rows
      .map(
        (r) => `<tr>
          <td class="mono center">${escapeHtml(r.pos)}</td>
          <td class="mono bold">${escapeHtml(r.partNumber)}</td>
          <td>${escapeHtml(r.description)}${r.note ? `<div class="note">${escapeHtml(r.note)}</div>` : ''}</td>
          <td class="mono right">${escapeHtml(r.qty)}</td>
        </tr>`
      )
      .join('');

    bodyContent = `
      <header class="doc-head">
        <div>
          <div class="brand">PORTAL SS9 · KATALOG SUKU CADANG</div>
          <h1>${escapeHtml(doc.title)}</h1>
          <div class="sub">${escapeHtml(doc.subtitle)}</div>
        </div>
        <div class="stamp">Dicetak: ${escapeHtml(printedAt)}</div>
      </header>
      ${
        safeImg
          ? `<figure class="diagram-box">
              <img src="${escapeHtml(safeImg)}" alt="${escapeHtml(doc.title)}" />
              ${doc.diagramCaption ? `<figcaption>${escapeHtml(doc.diagramCaption)}</figcaption>` : ''}
            </figure>`
          : ''
      }
      <table>
        <thead>
          <tr>
            <th class="center" style="width:64px">Po.</th>
            <th style="width:150px">Part Number</th>
            <th>Deskripsi Suku Cadang</th>
            <th class="right" style="width:64px">Qty</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>`;
  } else if (doc.kind === 'manual') {
    const specsHtml = doc.specs
      .map(
        (s) => `<tr><td class="bold">${escapeHtml(s.label)}</td><td class="mono">${escapeHtml(s.value)}</td></tr>`
      )
      .join('');
    const stepsHtml = doc.steps.map((st) => `<li>${escapeHtml(st)}</li>`).join('');
    const diagramsHtml = (doc.diagrams || [])
      .map((d) => {
        const safeImg = sanitizeImageSrc(d.url);
        if (!safeImg) return '';
        return `<figure class="diagram-box">
          <img src="${escapeHtml(safeImg)}" alt="${escapeHtml(d.caption || doc.title)}" />
          ${d.caption ? `<figcaption>${escapeHtml(d.caption)}</figcaption>` : ''}
        </figure>`;
      })
      .filter(Boolean)
      .join('');

    const customTablesHtml = (doc.tables || [])
      .map((tbl) => {
        const normRows = normalizeTableRows(tbl.rows);
        const headerRows = Math.max(0, Math.min(normRows.length, tbl.headerRows ?? 1));
        const headRows = normRows.slice(0, headerRows);
        const bodyRows = normRows.slice(headerRows);

        const renderCells = (cells: typeof normRows[number]['cells'], isHead: boolean) =>
          cells
            .map((cell) => {
              if (cell.merged) return '';
              const attrs: string[] = [];
              if (cell.rowSpan && cell.rowSpan > 1) attrs.push(`rowspan="${cell.rowSpan}"`);
              if (cell.colSpan && cell.colSpan > 1) attrs.push(`colspan="${cell.colSpan}"`);
              const cls: string[] = [];
              if (cell.align === 'center' || (isHead && !cell.align && (cell.colSpan || 1) > 1)) {
                cls.push('center');
              } else if (cell.align === 'right') {
                cls.push('right');
              }
              if (cell.bold) cls.push('bold');
              if (cls.length > 0) attrs.push(`class="${cls.join(' ')}"`);
              const tag = isHead ? 'th' : 'td';
              const text = escapeHtml(cell.text || '').replace(/\n/g, '<br/>') || '&nbsp;';
              return `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>${text}</${tag}>`;
            })
            .join('');

        const theadHtml = headRows.length
          ? `<thead>${headRows.map((r) => `<tr>${renderCells(r.cells, true)}</tr>`).join('')}</thead>`
          : '';
        const tbodyHtml = bodyRows.length
          ? `<tbody>${bodyRows.map((r) => `<tr>${renderCells(r.cells, false)}</tr>`).join('')}</tbody>`
          : '';

        return `<div class="custom-table-wrap">
          ${tbl.title ? `<h2>${escapeHtml(tbl.title)}</h2>` : ''}
          <table>${theadHtml}${tbodyHtml}</table>
        </div>`;
      })
      .join('');

    bodyContent = `
      <header class="doc-head">
        <div>
          <div class="brand">PORTAL SS9 · WORKSHOP MANUAL · ${escapeHtml(doc.docCode)}</div>
          <h1>${escapeHtml(doc.title)}</h1>
          <div class="sub">${escapeHtml(doc.tabLabel)}${doc.metaLine ? ` · ${escapeHtml(doc.metaLine)}` : ''}</div>
        </div>
        <div class="stamp">Dicetak: ${escapeHtml(printedAt)}</div>
      </header>
      ${doc.summary ? `<p class="summary">${escapeHtml(doc.summary).replace(/\n/g, '<br/>')}</p>` : ''}
      ${diagramsHtml ? `<h2>Gambar &amp; Diagram Prosedur</h2>${diagramsHtml}` : ''}
      ${
        doc.specs.length > 0
          ? `<h2>Spesifikasi &amp; Torsi</h2>
             <table><tbody>${specsHtml}</tbody></table>`
          : ''
      }
      ${
        doc.steps.length > 0
          ? `<h2>Langkah Prosedur</h2>
             <ol class="steps">${stepsHtml}</ol>`
          : ''
      }
      ${customTablesHtml}`;
  } else {
    const totalQty = doc.rows.reduce((sum, r) => sum + (Number(r.quantity) || 0), 0);
    const rowsHtml = doc.rows
      .map(
        (r) => `<tr>
          <td class="mono bold">${escapeHtml(r.partNumber)}</td>
          <td>${escapeHtml(r.description)}${r.note ? `<div class="note">${escapeHtml(r.note)}</div>` : ''}</td>
          <td><span class="mono">[${escapeHtml(r.groupCode)}]</span> ${escapeHtml(r.assemblyTitle)}</td>
          <td class="mono right bold">${escapeHtml(r.quantity)}</td>
        </tr>`
      )
      .join('');

    bodyContent = `
      <header class="doc-head">
        <div>
          <div class="brand">PORTAL SS9 · PICK LIST SUKU CADANG</div>
          <h1>${escapeHtml(doc.title)}</h1>
          <div class="sub">${escapeHtml(doc.subtitle)} · Total ${escapeHtml(totalQty)} pcs</div>
        </div>
        <div class="stamp">Dicetak: ${escapeHtml(printedAt)}</div>
      </header>
      <table>
        <thead>
          <tr>
            <th style="width:150px">Part Number</th>
            <th>Deskripsi</th>
            <th>Rakitan / Grup</th>
            <th class="right" style="width:72px">Qty</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>`;
  }

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(doc.title)} — Portal SS9</title>
  <style>
    * { box-sizing: border-box; }
    @page { size: A4; margin: 12mm; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 20px; font-size: 12px; line-height: 1.5; background: #fff; }
    .print-bar { display: flex; gap: 8px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid #e2e8f0; }
    .print-btn { background: #041e42; color: #fff; border: 0; border-radius: 6px; padding: 8px 14px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .doc-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #041e42; padding-bottom: 10px; margin-bottom: 14px; }
    .brand { font-size: 10px; font-weight: 700; letter-spacing: 0.06em; color: #d6001c; }
    h1 { margin: 4px 0 2px; font-size: 17px; color: #041e42; }
    h2 { margin: 16px 0 8px; font-size: 13px; color: #041e42; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    .sub, .stamp { font-size: 11px; color: #475569; }
    .diagram-box { margin: 0 0 14px; padding: 10px; border: 1px solid #cbd5e1; border-radius: 6px; text-align: center; break-inside: avoid; page-break-inside: avoid; }
    .diagram-box img { max-width: 100%; max-height: 400px; height: auto; }
    figcaption { margin-top: 6px; font-size: 11px; color: #475569; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    .custom-table-wrap { margin-top: 12px; break-inside: avoid; page-break-inside: avoid; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; vertical-align: top; text-align: left; }
    th { background: #f8fafc; font-weight: 700; color: #334155; font-size: 11px; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .bold { font-weight: 700; }
    .center { text-align: center; }
    .right { text-align: right; }
    .note { font-size: 10px; color: #475569; margin-top: 2px; }
    .summary { background: #f8fafc; border-left: 3px solid #041e42; padding: 8px 12px; margin: 10px 0; }
    .steps { padding-left: 20px; }
    .steps li { margin-bottom: 6px; }
    @media print { .print-bar { display: none !important; } body { margin: 0; } }
  </style>
</head>
<body>
  ${
    includePrintBar
      ? `<div class="print-bar">
    <button class="print-btn" onclick="window.print()">Cetak / Simpan PDF</button>
  </div>`
      : ''
  }
  ${bodyContent}
</body>
</html>`;
}

export function buildPrintableHtmlFile(doc: PrintableDocumentSpec): File {
  const html = buildStandalonePrintHtml(doc, { includePrintBar: true });
  const fileName = `${makeDocSlug(doc.title)}.html`;
  return new File([html], fileName, { type: 'text/html;charset=utf-8' });
}

async function normalizeImageForPdf(rawUrl: string): Promise<string> {
  const resolved = (await resolveLocalMediaUrl(rawUrl)).trim();
  if (!resolved) return '';
  const lower = resolved.toLowerCase();
  if (lower.startsWith('data:image/png;base64,') || lower.startsWith('data:image/jpeg;base64,')) {
    return resolved;
  }

  return await new Promise<string>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const done = (out: string) => resolve(out);

    img.onload = () => {
      try {
        const natW = Math.max(1, img.naturalWidth || img.width || 1200);
        const natH = Math.max(1, img.naturalHeight || img.height || 900);
        const maxSide = 1800;
        const scale = Math.min(2, maxSide / Math.max(natW, natH));
        const targetW = Math.max(1, Math.round(natW * scale));
        const targetH = Math.max(1, Math.round(natH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          done('');
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);
        done(canvas.toDataURL('image/png'));
      } catch {
        done('');
      }
    };

    img.onerror = () => done('');
    img.src = resolved;
  });
}

async function prepareSpecForPdf(doc: PrintableDocumentSpec): Promise<PrintableDocumentSpec> {
  if (doc.kind === 'parts') {
    const diagramUrl = doc.diagramUrl ? await normalizeImageForPdf(doc.diagramUrl) : '';
    return { ...doc, diagramUrl };
  }
  if (doc.kind === 'manual') {
    const diagrams = doc.diagrams
      ? await Promise.all(
          doc.diagrams.map(async (d) => ({
            url: await normalizeImageForPdf(d.url),
            caption: d.caption,
          }))
        )
      : undefined;
    return {
      ...doc,
      diagrams: diagrams?.filter((d) => Boolean(d.url)),
    };
  }
  return doc;
}

export async function buildPrintablePdfFile(doc: PrintableDocumentSpec): Promise<File> {
  const preparedDoc = await prepareSpecForPdf(doc);
  const html = buildStandalonePrintHtml(preparedDoc, { includePrintBar: false });
  const mupdf = await import('mupdf');
  const htmlBytes = new TextEncoder().encode(html);
  const htmlDoc = mupdf.Document.openDocument(htmlBytes, 'text/html');
  const outBuf = new mupdf.Buffer();
  const writer = new mupdf.DocumentWriter(outBuf, 'pdf', '');

  try {
    htmlDoc.layout(595, 842, 11);
    const pageCount = htmlDoc.countPages();
    for (let i = 0; i < pageCount; i++) {
      const page = htmlDoc.loadPage(i);
      const dev = writer.beginPage(page.getBounds());
      try {
        page.run(dev, mupdf.Matrix.identity);
      } finally {
        writer.endPage();
        dev.destroy();
        page.destroy();
      }
    }
    writer.close();
  } finally {
    htmlDoc.destroy();
  }

  const pdfBytes = new Uint8Array(outBuf.asUint8Array());
  outBuf.destroy();

  return new File([pdfBytes], `${makeDocSlug(doc.title)}.pdf`, {
    type: 'application/pdf',
  });
}

type PrintSheetListener = (doc: PrintableDocumentSpec | null) => void;
let printSheetListener: PrintSheetListener | null = null;
let fallbackCleanupTimer: number | null = null;

export function subscribePortalPrintSheet(listener: PrintSheetListener): () => void {
  printSheetListener = listener;
  return () => {
    if (printSheetListener === listener) {
      printSheetListener = null;
    }
  };
}

export function clearPortalPrintSheet(): void {
  if (fallbackCleanupTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(fallbackCleanupTimer);
    fallbackCleanupTimer = null;
  }
  if (typeof document !== 'undefined') {
    delete document.body.dataset.portalPrinting;
  }
  if (printSheetListener) {
    printSheetListener(null);
  }
}

export function activatePortalPrintSheet(doc: PrintableDocumentSpec): void {
  if (fallbackCleanupTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(fallbackCleanupTimer);
    fallbackCleanupTimer = null;
  }
  if (typeof document !== 'undefined') {
    document.body.dataset.portalPrinting = '1';
  }
  if (printSheetListener) {
    flushSync(() => {
      printSheetListener?.(doc);
    });
  }
}

function detectEnvironmentPrintFlags() {
  let inIframe = false;
  try {
    inIframe = window.self !== window.top;
  } catch {
    inIframe = true;
  }
  const isStandalonePwa =
    Boolean((window.navigator as { standalone?: boolean }).standalone) ||
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches);
  return { inIframe, isStandalonePwa };
}

function executeNativePrintAttempt(
  doc: PrintableDocumentSpec,
  onBlocked: () => void,
  onPrinted?: () => void
): void {
  if (typeof window === 'undefined' || typeof window.print !== 'function') {
    clearPortalPrintSheet();
    onBlocked();
    return;
  }

  activatePortalPrintSheet(doc);

  let beforePrintFired = false;
  const onBeforePrint = () => {
    beforePrintFired = true;
  };
  const onAfterPrint = () => {
    clearPortalPrintSheet();
    window.removeEventListener('afterprint', onAfterPrint);
  };

  window.addEventListener('beforeprint', onBeforePrint, { once: true });
  window.addEventListener('afterprint', onAfterPrint, { once: true });

  const mql = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
  let printMediaActive = Boolean(mql?.matches);
  const onMqlChange = (ev: MediaQueryListEvent) => {
    if (ev.matches) printMediaActive = true;
  };
  mql?.addEventListener?.('change', onMqlChange);

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { inIframe, isStandalonePwa } = detectEnvironmentPrintFlags();

  try {
    window.print();
  } catch {
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('afterprint', onAfterPrint);
    mql?.removeEventListener?.('change', onMqlChange);
    clearPortalPrintSheet();
    onBlocked();
    return;
  }

  const elapsedMs =
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;

  // On desktop browsers, window.print() blocks until dialog closes (elapsedMs > 80) and fires beforeprint.
  // On iOS Safari top-level, beforeprint / matchMedia('print') / blur occurs as AirPrint opens.
  // Inside sandboxed iframes or restricted WebViews, window.print() returns in < 60ms without firing events or losing focus.
  window.setTimeout(() => {
    window.removeEventListener('beforeprint', onBeforePrint);
    mql?.removeEventListener?.('change', onMqlChange);

    const hasFocus = typeof document !== 'undefined' ? document.hasFocus() : true;
    const printTriggered =
      beforePrintFired || printMediaActive || elapsedMs >= 80 || !hasFocus;

    if (!printTriggered && (inIframe || isStandalonePwa || (elapsedMs < 40 && hasFocus))) {
      window.removeEventListener('afterprint', onAfterPrint);
      clearPortalPrintSheet();
      onBlocked();
      return;
    }

    onPrinted?.();
    fallbackCleanupTimer = window.setTimeout(() => {
      clearPortalPrintSheet();
      window.removeEventListener('afterprint', onAfterPrint);
    }, 60_000);
  }, 420);
}

/**
 * Mounts a clean dedicated print sheet into #portal-print-sheet and triggers native browser window.print().
 * Detects when a sandboxed iframe (like embedded previews) or restricted WebView blocks the print dialog,
 * and invokes onBlockedFallback so the UI can show the Print / Save PDF modal.
 */
export function triggerPortalPrint(
  doc: PrintableDocumentSpec,
  onBlockedFallback: () => void
): void {
  executeNativePrintAttempt(doc, onBlockedFallback);
}

export function tryPrintNowFromModal(doc: PrintableDocumentSpec): Promise<'printed' | 'blocked'> {
  return new Promise((resolve) => {
    executeNativePrintAttempt(
      doc,
      () => resolve('blocked'),
      () => resolve('printed')
    );
  });
}

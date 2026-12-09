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
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/')
  ) {
    return trimmed;
  }
  return '';
}

export function buildStandalonePrintHtml(doc: PrintableDocumentSpec): string {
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

    bodyContent = `
      <header class="doc-head">
        <div>
          <div class="brand">PORTAL SS9 · WORKSHOP MANUAL · ${escapeHtml(doc.docCode)}</div>
          <h1>${escapeHtml(doc.title)}</h1>
          <div class="sub">${escapeHtml(doc.tabLabel)}${doc.metaLine ? ` · ${escapeHtml(doc.metaLine)}` : ''}</div>
        </div>
        <div class="stamp">Dicetak: ${escapeHtml(printedAt)}</div>
      </header>
      ${doc.summary ? `<p class="summary">${escapeHtml(doc.summary)}</p>` : ''}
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
      }`;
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
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 20px; font-size: 12px; line-height: 1.5; }
    .print-bar { display: flex; gap: 8px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid #e2e8f0; }
    .print-btn { background: #041e42; color: #fff; border: 0; border-radius: 6px; padding: 8px 14px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .doc-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 2px solid #041e42; padding-bottom: 10px; margin-bottom: 14px; }
    .brand { font-size: 10px; font-weight: 700; letter-spacing: 0.06em; color: #d6001c; }
    h1 { margin: 4px 0 2px; font-size: 18px; color: #041e42; }
    h2 { margin: 16px 0 8px; font-size: 13px; color: #041e42; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    .sub, .stamp { font-size: 11px; color: #475569; }
    .diagram-box { margin: 0 0 14px; padding: 10px; border: 1px solid #cbd5e1; border-radius: 6px; text-align: center; }
    .diagram-box img { max-width: 100%; max-height: 440px; height: auto; }
    figcaption { margin-top: 6px; font-size: 11px; color: #475569; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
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
    @media print { .print-bar { display: none !important; } body { margin: 8mm; } }
  </style>
</head>
<body>
  <div class="print-bar">
    <button class="print-btn" onclick="window.print()">Cetak / Simpan PDF</button>
  </div>
  ${bodyContent}
</body>
</html>`;
}

export function buildPrintableHtmlFile(doc: PrintableDocumentSpec): File {
  const html = buildStandalonePrintHtml(doc);
  const slug = doc.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'cetak-portal-ss9';
  const fileName = `${slug}.html`;
  return new File([html], fileName, { type: 'text/html;charset=utf-8' });
}

/**
 * Triggers native browser window.print() and detects if a sandboxed iframe
 * (like embedded previews) or restricted WebView silently blocked the print dialog.
 * When blocked, invokes onBlockedFallback so the UI can show the AirPrint / Save Print Sheet modal.
 */
export function triggerPortalPrint(onBlockedFallback: () => void): void {
  if (typeof window === 'undefined' || typeof window.print !== 'function') {
    onBlockedFallback();
    return;
  }

  let beforePrintFired = false;
  const onBeforePrint = () => {
    beforePrintFired = true;
  };
  window.addEventListener('beforeprint', onBeforePrint, { once: true });

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let inIframe = false;
  try {
    inIframe = window.self !== window.top;
  } catch {
    inIframe = true;
  }

  try {
    window.print();
  } catch {
    window.removeEventListener('beforeprint', onBeforePrint);
    onBlockedFallback();
    return;
  }

  const elapsedMs =
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;

  // On desktop browsers, window.print() blocks until dialog closes (elapsedMs > 80).
  // On iOS Safari / Chrome top-level, beforeprint fires and the native AirPrint sheet opens.
  // Inside a sandboxed iframe, window.print() returns in < 20ms and beforeprint never fires.
  window.setTimeout(() => {
    window.removeEventListener('beforeprint', onBeforePrint);
    if (!beforePrintFired && elapsedMs < 60 && inIframe) {
      onBlockedFallback();
    }
  }, 350);
}

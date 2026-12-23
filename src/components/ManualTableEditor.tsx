import React, { useMemo, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  ClipboardPaste,
  Columns2,
  FileImage,
  Grid,
  Merge,
  Plus,
  Rows3,
  Split,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import {
  ManualTableBlock,
  ManualTableCell,
  ManualTableRow,
  ManualTableSection,
} from '../types';

export interface CellCoord {
  r: number;
  c: number;
}

export interface CellRect {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

function makeEmptyCell(): ManualTableCell {
  return { text: '' };
}

function makeId(prefix = 'tbl'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createDefaultManualTable(
  section: ManualTableSection,
  rowCount = 3,
  colCount = 3
): ManualTableBlock {
  const rows: ManualTableRow[] = [];
  for (let r = 0; r < rowCount; r++) {
    const cells: ManualTableCell[] = [];
    for (let c = 0; c < colCount; c++) {
      cells.push({
        text: r === 0 ? `Kolom ${c + 1}` : '',
      });
    }
    rows.push({ cells });
  }
  return {
    id: makeId(),
    title: '',
    section,
    headerRows: 1,
    rows,
  };
}

export function getTableColCount(rows: ManualTableRow[]): number {
  let max = 0;
  for (const row of rows) {
    if (Array.isArray(row?.cells) && row.cells.length > max) {
      max = row.cells.length;
    }
  }
  return Math.max(1, max);
}

/**
 * Normalizes a table grid so all rows share the same column count,
 * spans stay within bounds, and merged flags match anchor cells exactly.
 */
export function normalizeTableRows(rawRows: ManualTableRow[]): ManualTableRow[] {
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return [{ cells: [makeEmptyCell()] }];
  }
  const numRows = rawRows.length;
  const numCols = getTableColCount(rawRows);

  const grid: ManualTableCell[][] = Array.from({ length: numRows }, (_, r) => {
    const srcCells = Array.isArray(rawRows[r]?.cells) ? rawRows[r].cells : [];
    return Array.from({ length: numCols }, (_, c) => {
      const src = srcCells[c];
      if (!src) return makeEmptyCell();
      const cell: ManualTableCell = {
        text: typeof src.text === 'string' ? src.text : String(src.text ?? ''),
      };
      if (src.merged) {
        cell.merged = true;
      } else {
        const rs = Number.isFinite(src.rowSpan) ? Math.max(1, Math.floor(src.rowSpan!)) : 1;
        const cs = Number.isFinite(src.colSpan) ? Math.max(1, Math.floor(src.colSpan!)) : 1;
        if (rs > 1) cell.rowSpan = rs;
        if (cs > 1) cell.colSpan = cs;
      }
      if (src.align === 'center' || src.align === 'right' || src.align === 'left') {
        cell.align = src.align;
      }
      if (src.bold) {
        cell.bold = true;
      }
      return cell;
    });
  });

  // Recompute occupied map cleanly from anchors.
  const occupied: boolean[][] = Array.from({ length: numRows }, () =>
    Array.from({ length: numCols }, () => false)
  );

  for (let r = 0; r < numRows; r++) {
    for (let c = 0; c < numCols; c++) {
      const cell = grid[r][c];
      if (occupied[r][c]) {
        grid[r][c] = { text: '', merged: true };
        continue;
      }
      if (cell.merged) {
        // Orphan merged flag with no covering anchor — restore as empty normal cell.
        grid[r][c] = { text: cell.text || '' };
        occupied[r][c] = true;
        continue;
      }
      const maxRs = numRows - r;
      const maxCs = numCols - c;
      let rs = Math.min(maxRs, Math.max(1, cell.rowSpan || 1));
      let cs = Math.min(maxCs, Math.max(1, cell.colSpan || 1));

      // Shrink colSpan/rowSpan if it collides with an already-occupied slot.
      outer: for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          if (dr === 0 && dc === 0) continue;
          if (occupied[r + dr][c + dc]) {
            if (dr === 0) {
              cs = Math.max(1, dc);
            } else {
              rs = Math.max(1, dr);
            }
            break outer;
          }
        }
      }

      const next: ManualTableCell = { text: cell.text };
      if (rs > 1) next.rowSpan = rs;
      if (cs > 1) next.colSpan = cs;
      if (cell.align && cell.align !== 'left') next.align = cell.align;
      if (cell.bold) next.bold = true;
      grid[r][c] = next;

      for (let dr = 0; dr < rs; dr++) {
        for (let dc = 0; dc < cs; dc++) {
          occupied[r + dr][c + dc] = true;
          if (dr !== 0 || dc !== 0) {
            grid[r + dr][c + dc] = { text: '', merged: true };
          }
        }
      }
    }
  }

  return grid.map((cells) => ({ cells }));
}

export function sanitizeManualTableBlock(block: ManualTableBlock): ManualTableBlock {
  const rows = normalizeTableRows(block.rows);
  const headerRows = Math.max(
    0,
    Math.min(Math.min(2, rows.length), Math.floor(block.headerRows ?? 1))
  );
  const out: ManualTableBlock = {
    id: block.id || makeId(),
    section: block.section,
    headerRows,
    rows,
  };
  const cleanTitle = (block.title || '').trim();
  if (cleanTitle) out.title = cleanTitle;
  if (
    block.section === 'work' &&
    typeof block.linkedStep === 'number' &&
    Number.isFinite(block.linkedStep) &&
    block.linkedStep >= 1
  ) {
    out.linkedStep = Math.floor(block.linkedStep);
  }
  return out;
}

function findAnchorForSlot(rows: ManualTableRow[], targetR: number, targetC: number): CellRect {
  for (let r = 0; r <= targetR; r++) {
    const cells = rows[r]?.cells || [];
    for (let c = 0; c <= targetC; c++) {
      const cell = cells[c];
      if (!cell || cell.merged) continue;
      const rs = cell.rowSpan || 1;
      const cs = cell.colSpan || 1;
      if (targetR >= r && targetR < r + rs && targetC >= c && targetC < c + cs) {
        return { r0: r, c0: c, r1: r + rs - 1, c1: c + cs - 1 };
      }
    }
  }
  return { r0: targetR, c0: targetC, r1: targetR, c1: targetC };
}

/**
 * Expands a rectangular selection until it does not bisect any merged cell.
 */
export function expandSelectionRect(rows: ManualTableRow[], a: CellCoord, b: CellCoord): CellRect {
  let r0 = Math.min(a.r, b.r);
  let r1 = Math.max(a.r, b.r);
  let c0 = Math.min(a.c, b.c);
  let c1 = Math.max(a.c, b.c);

  const numRows = rows.length;
  const numCols = getTableColCount(rows);
  r0 = Math.max(0, Math.min(numRows - 1, r0));
  r1 = Math.max(0, Math.min(numRows - 1, r1));
  c0 = Math.max(0, Math.min(numCols - 1, c0));
  c1 = Math.max(0, Math.min(numCols - 1, c1));

  let changed = true;
  let guard = 0;
  while (changed && guard < 20) {
    changed = false;
    guard++;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const span = findAnchorForSlot(rows, r, c);
        if (span.r0 < r0) {
          r0 = span.r0;
          changed = true;
        }
        if (span.c0 < c0) {
          c0 = span.c0;
          changed = true;
        }
        if (span.r1 > r1) {
          r1 = span.r1;
          changed = true;
        }
        if (span.c1 > c1) {
          c1 = span.c1;
          changed = true;
        }
      }
    }
  }
  return { r0, c0, r1, c1 };
}

export function mergeTableRect(rows: ManualTableRow[], rect: CellRect): ManualTableRow[] {
  const norm = normalizeTableRows(rows);
  const full = expandSelectionRect(norm, { r: rect.r0, c: rect.c0 }, { r: rect.r1, c: rect.c1 });
  const rowSpan = full.r1 - full.r0 + 1;
  const colSpan = full.c1 - full.c0 + 1;
  if (rowSpan <= 1 && colSpan <= 1) return norm;

  const collected: string[] = [];
  const topLeft = norm[full.r0].cells[full.c0];
  for (let r = full.r0; r <= full.r1; r++) {
    for (let c = full.c0; c <= full.c1; c++) {
      const cell = norm[r].cells[c];
      if (!cell.merged && cell.text.trim()) {
        collected.push(cell.text.trim());
      }
      if (r === full.r0 && c === full.c0) {
        continue;
      }
      norm[r].cells[c] = { text: '', merged: true };
    }
  }

  const mergedCell: ManualTableCell = {
    text: collected.join('\n'),
  };
  if (rowSpan > 1) mergedCell.rowSpan = rowSpan;
  if (colSpan > 1) mergedCell.colSpan = colSpan;
  if (topLeft.align && topLeft.align !== 'left') mergedCell.align = topLeft.align;
  if (topLeft.bold) mergedCell.bold = true;
  norm[full.r0].cells[full.c0] = mergedCell;

  return normalizeTableRows(norm);
}

export function splitTableCell(rows: ManualTableRow[], coord: CellCoord): ManualTableRow[] {
  const norm = normalizeTableRows(rows);
  const span = findAnchorForSlot(norm, coord.r, coord.c);
  if (span.r0 === span.r1 && span.c0 === span.c1) return norm;

  const anchor = norm[span.r0].cells[span.c0];
  for (let r = span.r0; r <= span.r1; r++) {
    for (let c = span.c0; c <= span.c1; c++) {
      if (r === span.r0 && c === span.c0) {
        const next: ManualTableCell = { text: anchor.text };
        if (anchor.align && anchor.align !== 'left') next.align = anchor.align;
        if (anchor.bold) next.bold = true;
        norm[r].cells[c] = next;
      } else {
        norm[r].cells[c] = makeEmptyCell();
      }
    }
  }
  return normalizeTableRows(norm);
}

export function insertTableRow(rows: ManualTableRow[], atIndex: number): ManualTableRow[] {
  const norm = normalizeTableRows(rows);
  const numCols = getTableColCount(norm);
  const insertAt = Math.max(0, Math.min(norm.length, atIndex));
  const newCells: ManualTableCell[] = Array.from({ length: numCols }, () => makeEmptyCell());

  if (insertAt > 0 && insertAt < norm.length) {
    for (let r = 0; r < insertAt; r++) {
      for (let c = 0; c < numCols; c++) {
        const cell = norm[r].cells[c];
        if (!cell.merged && cell.rowSpan && r + cell.rowSpan > insertAt) {
          cell.rowSpan += 1;
          const cs = cell.colSpan || 1;
          for (let dc = 0; dc < cs; dc++) {
            newCells[c + dc] = { text: '', merged: true };
          }
        }
      }
    }
  }

  norm.splice(insertAt, 0, { cells: newCells });
  return normalizeTableRows(norm);
}

export function removeTableRow(rows: ManualTableRow[], rowIndex: number): ManualTableRow[] {
  const norm = normalizeTableRows(rows);
  if (norm.length <= 1) return norm;
  const idx = Math.max(0, Math.min(norm.length - 1, rowIndex));
  const numCols = getTableColCount(norm);

  // Adjust spans crossing or starting on idx.
  for (let r = 0; r < idx; r++) {
    for (let c = 0; c < numCols; c++) {
      const cell = norm[r].cells[c];
      if (!cell.merged && cell.rowSpan && r + cell.rowSpan > idx) {
        cell.rowSpan = Math.max(1, cell.rowSpan - 1);
      }
    }
  }
  if (idx + 1 < norm.length) {
    for (let c = 0; c < numCols; c++) {
      const cell = norm[idx].cells[c];
      if (!cell.merged && cell.rowSpan && cell.rowSpan > 1) {
        const promoted: ManualTableCell = { text: cell.text };
        if (cell.rowSpan - 1 > 1) promoted.rowSpan = cell.rowSpan - 1;
        if (cell.colSpan && cell.colSpan > 1) promoted.colSpan = cell.colSpan;
        if (cell.align && cell.align !== 'left') promoted.align = cell.align;
        if (cell.bold) promoted.bold = true;
        norm[idx + 1].cells[c] = promoted;
      }
    }
  }

  norm.splice(idx, 1);
  return normalizeTableRows(norm);
}

export function insertTableCol(rows: ManualTableRow[], atIndex: number): ManualTableRow[] {
  const norm = normalizeTableRows(rows);
  const numCols = getTableColCount(norm);
  const insertAt = Math.max(0, Math.min(numCols, atIndex));

  const crossingRows = new Set<number>();
  if (insertAt > 0 && insertAt < numCols) {
    for (let r = 0; r < norm.length; r++) {
      for (let c = 0; c < insertAt; c++) {
        const cell = norm[r].cells[c];
        if (!cell.merged && cell.colSpan && c + cell.colSpan > insertAt) {
          cell.colSpan += 1;
          const rs = cell.rowSpan || 1;
          for (let dr = 0; dr < rs; dr++) {
            crossingRows.add(r + dr);
          }
        }
      }
    }
  }

  for (let r = 0; r < norm.length; r++) {
    norm[r].cells.splice(
      insertAt,
      0,
      crossingRows.has(r) ? { text: '', merged: true } : makeEmptyCell()
    );
  }
  return normalizeTableRows(norm);
}

export function removeTableCol(rows: ManualTableRow[], colIndex: number): ManualTableRow[] {
  const norm = normalizeTableRows(rows);
  const numCols = getTableColCount(norm);
  if (numCols <= 1) return norm;
  const idx = Math.max(0, Math.min(numCols - 1, colIndex));

  for (let r = 0; r < norm.length; r++) {
    for (let c = 0; c < idx; c++) {
      const cell = norm[r].cells[c];
      if (!cell.merged && cell.colSpan && c + cell.colSpan > idx) {
        cell.colSpan = Math.max(1, cell.colSpan - 1);
      }
    }
    const cell = norm[r].cells[idx];
    if (!cell.merged && cell.colSpan && cell.colSpan > 1 && idx + 1 < numCols) {
      const promoted: ManualTableCell = { text: cell.text };
      if (cell.rowSpan && cell.rowSpan > 1) promoted.rowSpan = cell.rowSpan;
      if (cell.colSpan - 1 > 1) promoted.colSpan = cell.colSpan - 1;
      if (cell.align && cell.align !== 'left') promoted.align = cell.align;
      if (cell.bold) promoted.bold = true;
      norm[r].cells[idx + 1] = promoted;
    }
  }

  for (let r = 0; r < norm.length; r++) {
    norm[r].cells.splice(idx, 1);
  }
  return normalizeTableRows(norm);
}

/**
 * Parses clipboard HTML (Excel, Google Sheets, Word, web tables) preserving rowSpan/colSpan,
 * or falls back to plain TSV / Markdown pipe / multi-space text (common from PDF copy-paste).
 */
export function parseClipboardTableToBlock(
  section: ManualTableSection,
  plainText: string,
  htmlText?: string
): { block: ManualTableBlock; sourceLabel: string; mergedCount: number } | null {
  if (htmlText && /<table[\s>]/i.test(htmlText) && typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlText, 'text/html');
    const tableEl = doc.querySelector('table');
    if (tableEl) {
      const trs = Array.from(tableEl.querySelectorAll('tr'));
      if (trs.length > 0) {
        const occupied = new Map<string, boolean>();
        const grid: ManualTableCell[][] = [];
        let maxCols = 0;
        let detectedHeaderRows = 0;

        trs.forEach((tr, r) => {
          if (!grid[r]) grid[r] = [];
          const domCells = Array.from(tr.children).filter(
            (el) => el.tagName === 'TD' || el.tagName === 'TH'
          ) as HTMLElement[];

          let allTh = domCells.length > 0 && domCells.every((el) => el.tagName === 'TH');
          if (tr.parentElement?.tagName === 'THEAD') allTh = true;
          if (allTh && r === detectedHeaderRows && detectedHeaderRows < 2) {
            detectedHeaderRows++;
          }

          let c = 0;
          for (const el of domCells) {
            while (occupied.get(`${r},${c}`)) c++;

            const rawRs = parseInt(el.getAttribute('rowspan') || '1', 10);
            const rawCs = parseInt(el.getAttribute('colspan') || '1', 10);
            const rs = Number.isFinite(rawRs) && rawRs > 1 ? Math.min(rawRs, 50) : 1;
            const cs = Number.isFinite(rawCs) && rawCs > 1 ? Math.min(rawCs, 30) : 1;

            // Preserve intentional line breaks inside table cells.
            const clone = el.cloneNode(true) as HTMLElement;
            clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
            clone.querySelectorAll('p, div').forEach((blk, idx) => {
              if (idx > 0) blk.prepend('\n');
            });
            const text = (clone.textContent || '')
              .replace(/\r/g, '')
              .replace(/[ \t]+\n/g, '\n')
              .replace(/\n[ \t]+/g, '\n')
              .replace(/\n{3,}/g, '\n\n')
              .trim();

            const cell: ManualTableCell = { text };
            if (rs > 1) cell.rowSpan = rs;
            if (cs > 1) cell.colSpan = cs;

            const alignAttr = (el.getAttribute('align') || '').toLowerCase();
            const styleStr = (el.getAttribute('style') || '').toLowerCase();
            if (alignAttr === 'center' || styleStr.includes('text-align: center') || styleStr.includes('text-align:center')) {
              cell.align = 'center';
            } else if (alignAttr === 'right' || styleStr.includes('text-align: right') || styleStr.includes('text-align:right')) {
              cell.align = 'right';
            }

            if (
              el.tagName === 'TH' ||
              el.querySelector('b, strong') !== null ||
              /font-weight\s*:\s*(bold|600|700|800|900)/.test(styleStr)
            ) {
              cell.bold = true;
            }

            grid[r][c] = cell;
            for (let dr = 0; dr < rs; dr++) {
              for (let dc = 0; dc < cs; dc++) {
                occupied.set(`${r + dr},${c + dc}`, true);
                if (dr !== 0 || dc !== 0) {
                  if (!grid[r + dr]) grid[r + dr] = [];
                  grid[r + dr][c + dc] = { text: '', merged: true };
                }
              }
            }
            c += cs;
            if (c > maxCols) maxCols = c;
          }
          if (grid[r].length > maxCols) maxCols = grid[r].length;
        });

        const rawRows: ManualTableRow[] = grid.map((row) => ({
          cells: Array.from({ length: maxCols }, (_, c) => row?.[c] || makeEmptyCell()),
        }));
        const normRows = normalizeTableRows(rawRows);
        let mergedCount = 0;
        for (const row of normRows) {
          for (const cell of row.cells) {
            if (!cell.merged && ((cell.rowSpan || 1) > 1 || (cell.colSpan || 1) > 1)) {
              mergedCount++;
            }
          }
        }
        return {
          block: {
            id: makeId(),
            title: '',
            section,
            headerRows: detectedHeaderRows > 0 ? detectedHeaderRows : 1,
            rows: normRows,
          },
          sourceLabel:
            mergedCount > 0
              ? `HTML Excel/Word/Sheets (${mergedCount} sel tergabung terbaca otomatis)`
              : 'HTML Excel/Word/Sheets',
          mergedCount,
        };
      }
    }
  }

  const lines = plainText
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/\s+$/g, ''))
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) return null;

  let sourceLabel = 'Teks Biasa';
  let splitMatrix: string[][];

  if (lines.some((l) => l.includes('\t'))) {
    sourceLabel = 'TSV (Excel / Sheets)';
    splitMatrix = lines.map((l) => l.split('\t').map((c) => c.trim()));
  } else if (lines.filter((l) => l.includes('|')).length >= Math.max(1, Math.floor(lines.length / 2))) {
    sourceLabel = 'Format Pipa (|)';
    splitMatrix = lines
      .filter((l) => !/^[\s|:-]+$/.test(l))
      .map((l) =>
        l
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim())
      );
  } else if (lines.some((l) => /\s{2,}/.test(l.trim()))) {
    sourceLabel = 'Kolom Spasi (Copy PDF)';
    splitMatrix = lines.map((l) =>
      l
        .trim()
        .split(/\s{2,}/)
        .map((c) => c.trim())
    );
  } else {
    splitMatrix = lines.map((l) => [l.trim()]);
  }

  if (splitMatrix.length === 0) return null;
  const maxCols = Math.max(1, ...splitMatrix.map((r) => r.length));
  const rawRows: ManualTableRow[] = splitMatrix.map((r) => ({
    cells: Array.from({ length: maxCols }, (_, c) => ({ text: r[c] || '' })),
  }));

  return {
    block: {
      id: makeId(),
      title: '',
      section,
      headerRows: rawRows.length > 1 ? 1 : 0,
      rows: normalizeTableRows(rawRows),
    },
    sourceLabel,
    mergedCount: 0,
  };
}

// ---------- Read-only Table View ----------

interface ManualTableViewProps {
  table: ManualTableBlock;
  compact?: boolean;
}

export const ManualTableView: React.FC<ManualTableViewProps> = ({ table, compact = false }) => {
  const rows = useMemo(() => normalizeTableRows(table.rows), [table.rows]);
  const headerRows = Math.max(0, Math.min(rows.length, table.headerRows ?? 1));
  const headSlice = rows.slice(0, headerRows);
  const bodySlice = rows.slice(headerRows);

  const alignClass = (align?: 'left' | 'center' | 'right') => {
    if (align === 'center') return 'text-center';
    if (align === 'right') return 'text-right';
    return 'text-left';
  };

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      {table.title && (
        <div className="flex items-center gap-1.5 text-slate-900">
          <Table2 className="w-3.5 h-3.5 text-[#041E42] shrink-0" />
          <h4 className={compact ? 'text-xs font-bold' : 'text-sm font-bold'}>{table.title}</h4>
        </div>
      )}
      <div className="overflow-x-auto border border-slate-300 rounded-lg bg-white">
        <table className="w-full border-collapse text-xs">
          {headSlice.length > 0 && (
            <thead className="bg-[#041E42] text-white">
              {headSlice.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.cells.map((cell, cIdx) => {
                    if (cell.merged) return null;
                    return (
                      <th
                        key={cIdx}
                        rowSpan={cell.rowSpan}
                        colSpan={cell.colSpan}
                        className={`border border-slate-400/50 px-2.5 py-2 font-semibold align-middle whitespace-pre-line tabular-nums ${alignClass(
                          cell.align || (cell.colSpan && cell.colSpan > 1 ? 'center' : 'left')
                        )}`}
                      >
                        {cell.text || '\u00A0'}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
          )}
          <tbody>
            {bodySlice.map((row, rIdx) => (
              <tr
                key={rIdx}
                className={rIdx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}
              >
                {row.cells.map((cell, cIdx) => {
                  if (cell.merged) return null;
                  return (
                    <td
                      key={cIdx}
                      rowSpan={cell.rowSpan}
                      colSpan={cell.colSpan}
                      className={`border border-slate-200 px-2.5 py-2 align-top text-slate-800 whitespace-pre-line tabular-nums ${alignClass(
                        cell.align
                      )} ${cell.bold ? 'font-bold text-slate-950' : ''}`}
                    >
                      {cell.text || '\u00A0'}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

// ---------- Interactive Single Table Card Editor ----------

interface SingleTableEditorProps {
  table: ManualTableBlock;
  index: number;
  total: number;
  stepCount?: number;
  onChange: (next: ManualTableBlock) => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
}

const SingleTableEditor: React.FC<SingleTableEditorProps> = ({
  table,
  index,
  total,
  stepCount = 0,
  onChange,
  onMove,
  onDelete,
}) => {
  const rows = useMemo(() => normalizeTableRows(table.rows), [table.rows]);
  const numCols = getTableColCount(rows);
  const headerRows = Math.max(0, Math.min(2, table.headerRows ?? 1));

  const [selectMode, setSelectMode] = useState(false);
  const [anchor, setAnchor] = useState<CellCoord | null>({ r: 0, c: 0 });
  const [focus, setFocus] = useState<CellCoord | null>({ r: 0, c: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const selectionRect = useMemo(() => {
    if (!anchor || !focus) return null;
    if (anchor.r >= rows.length || anchor.c >= numCols) return null;
    if (focus.r >= rows.length || focus.c >= numCols) return null;
    return expandSelectionRect(rows, anchor, focus);
  }, [rows, anchor, focus, numCols]);

  const isCellSelected = (r: number, c: number) => {
    if (!selectionRect) return false;
    return (
      r >= selectionRect.r0 &&
      r <= selectionRect.r1 &&
      c >= selectionRect.c0 &&
      c <= selectionRect.c1
    );
  };

  const canMerge = Boolean(
    selectionRect &&
      (selectionRect.r1 > selectionRect.r0 || selectionRect.c1 > selectionRect.c0)
  );

  const activeAnchorCell = selectionRect ? rows[selectionRect.r0]?.cells[selectionRect.c0] : null;
  const canSplit = Boolean(
    activeAnchorCell && ((activeAnchorCell.rowSpan || 1) > 1 || (activeAnchorCell.colSpan || 1) > 1)
  );

  const commitRows = (nextRows: ManualTableRow[]) => {
    onChange({ ...table, rows: normalizeTableRows(nextRows) });
  };

  const handleCellClick = (r: number, c: number, shiftKey: boolean) => {
    if (shiftKey && anchor) {
      setFocus({ r, c });
      return;
    }
    if (selectMode) {
      if (!anchor || (focus && (focus.r !== anchor.r || focus.c !== anchor.c))) {
        setAnchor({ r, c });
        setFocus({ r, c });
      } else {
        setFocus({ r, c });
      }
      return;
    }
    setAnchor({ r, c });
    setFocus({ r, c });
  };

  const handleUpdateCellText = (r: number, c: number, text: string) => {
    const next = normalizeTableRows(rows);
    if (!next[r]?.cells[c]) return;
    next[r].cells[c] = { ...next[r].cells[c], text };
    onChange({ ...table, rows: next });
  };

  const handleUpdateSelectedStyle = (patch: Partial<Pick<ManualTableCell, 'align' | 'bold'>>) => {
    if (!selectionRect) return;
    const next = normalizeTableRows(rows);
    for (let r = selectionRect.r0; r <= selectionRect.r1; r++) {
      for (let c = selectionRect.c0; c <= selectionRect.c1; c++) {
        const cell = next[r]?.cells[c];
        if (!cell || cell.merged) continue;
        const updated: ManualTableCell = { ...cell, ...patch };
        if (updated.align === 'left') delete updated.align;
        if (!updated.bold) delete updated.bold;
        next[r].cells[c] = updated;
      }
    }
    onChange({ ...table, rows: next });
  };

  const handleMerge = () => {
    if (!selectionRect || !canMerge) return;
    const merged = mergeTableRect(rows, selectionRect);
    commitRows(merged);
    setAnchor({ r: selectionRect.r0, c: selectionRect.c0 });
    setFocus({ r: selectionRect.r0, c: selectionRect.c0 });
    setSelectMode(false);
  };

  const handleSplit = () => {
    if (!selectionRect || !canSplit) return;
    const split = splitTableCell(rows, { r: selectionRect.r0, c: selectionRect.c0 });
    commitRows(split);
  };

  const selectedRowIdx = selectionRect ? selectionRect.r1 : rows.length - 1;
  const selectedColIdx = selectionRect ? selectionRect.c1 : numCols - 1;

  return (
    <div
      className="border border-slate-300 rounded-lg bg-white overflow-hidden"
      onPointerUp={() => setIsDragging(false)}
      onPointerLeave={() => setIsDragging(false)}
    >
      {/* Header metadata bar */}
      <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 font-mono text-[11px] font-bold text-[#041E42] shrink-0">
          <Table2 className="w-3.5 h-3.5" />
          <span>Tabel {index + 1}</span>
        </span>
        <input
          type="text"
          value={table.title || ''}
          onChange={(e) => onChange({ ...table, title: e.target.value })}
          placeholder="Judul tabel (opsional, mis. Batas Keausan Silinder)"
          className="flex-1 min-w-[160px] border border-slate-300 bg-white rounded px-2 py-1 text-xs"
        />
        {table.section === 'work' && stepCount > 0 && (
          <select
            value={table.linkedStep || 0}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              onChange({
                ...table,
                linkedStep: v >= 1 ? v : undefined,
              });
            }}
            className="border border-slate-300 bg-white rounded px-2 py-1 text-[11px] font-medium text-slate-700"
            title="Letakkan tabel di bawah langkah tertentu atau di bagian umum"
          >
            <option value={0}>Umum (bawah langkah)</option>
            {Array.from({ length: stepCount }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                Di bawah Langkah {i + 1}
              </option>
            ))}
          </select>
        )}
        <div className="flex items-center gap-0.5 ml-auto">
          <button
            type="button"
            disabled={index === 0}
            onClick={() => onMove(-1)}
            title="Geser ke atas"
            className="p-1 rounded hover:bg-slate-200 disabled:opacity-30 text-slate-700 cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={index === total - 1}
            onClick={() => onMove(1)}
            title="Geser ke bawah"
            className="p-1 rounded hover:bg-slate-200 disabled:opacity-30 text-slate-700 cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onDelete}
            title="Hapus tabel"
            className="p-1 rounded hover:bg-red-100 text-red-600 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Formatting & Merge toolbar */}
      <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1.5 text-[11px]">
        <button
          type="button"
          onClick={() => setSelectMode((v) => !v)}
          className={`inline-flex items-center gap-1 px-2 py-1 rounded border font-semibold cursor-pointer ${
            selectMode
              ? 'bg-[#0070D2] text-white border-[#0070D2]'
              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
          }`}
          title="Aktifkan lalu ketuk dua sel untuk memilih rentang (mudah dipakai di iPad)"
        >
          <Grid className="w-3 h-3" />
          <span>{selectMode ? 'Mode Pilih Aktif' : 'Pilih Rentang'}</span>
        </button>

        <span className="h-4 w-px bg-slate-300 mx-0.5" />

        <button
          type="button"
          disabled={!canMerge}
          onClick={handleMerge}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#041E42]/30 bg-white hover:bg-[#041E42] hover:text-white disabled:opacity-40 disabled:hover:bg-white disabled:hover:text-slate-700 text-[#041E42] font-semibold cursor-pointer transition-colors"
          title="Gabungkan sel terpilih (Merge Cells)"
        >
          <Merge className="w-3 h-3" />
          <span>Gabung Sel</span>
        </button>
        <button
          type="button"
          disabled={!canSplit}
          onClick={handleSplit}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 text-slate-700 font-semibold cursor-pointer"
          title="Pisahkan sel gabungan (Split Cell)"
        >
          <Split className="w-3 h-3" />
          <span>Pisah Sel</span>
        </button>

        <span className="h-4 w-px bg-slate-300 mx-0.5" />

        <button
          type="button"
          onClick={() => commitRows(insertTableRow(rows, selectedRowIdx + 1))}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-medium cursor-pointer"
        >
          <Rows3 className="w-3 h-3" />
          <span>+ Baris</span>
        </button>
        <button
          type="button"
          disabled={rows.length <= 1}
          onClick={() => commitRows(removeTableRow(rows, selectedRowIdx))}
          className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-red-50 hover:text-red-700 disabled:opacity-40 text-slate-700 font-medium cursor-pointer"
        >
          − Baris
        </button>
        <button
          type="button"
          onClick={() => commitRows(insertTableCol(rows, selectedColIdx + 1))}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-medium cursor-pointer"
        >
          <Columns2 className="w-3 h-3" />
          <span>+ Kolom</span>
        </button>
        <button
          type="button"
          disabled={numCols <= 1}
          onClick={() => commitRows(removeTableCol(rows, selectedColIdx))}
          className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-red-50 hover:text-red-700 disabled:opacity-40 text-slate-700 font-medium cursor-pointer"
        >
          − Kolom
        </button>

        <span className="h-4 w-px bg-slate-300 mx-0.5" />

        <div className="inline-flex rounded border border-slate-300 overflow-hidden bg-white">
          <button
            type="button"
            onClick={() => handleUpdateSelectedStyle({ align: 'left' })}
            title="Rata kiri"
            className={`p-1 cursor-pointer ${
              (activeAnchorCell?.align || 'left') === 'left'
                ? 'bg-[#041E42] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <AlignLeft className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => handleUpdateSelectedStyle({ align: 'center' })}
            title="Rata tengah"
            className={`p-1 border-x border-slate-200 cursor-pointer ${
              activeAnchorCell?.align === 'center'
                ? 'bg-[#041E42] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <AlignCenter className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => handleUpdateSelectedStyle({ align: 'right' })}
            title="Rata kanan"
            className={`p-1 cursor-pointer ${
              activeAnchorCell?.align === 'right'
                ? 'bg-[#041E42] text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <AlignRight className="w-3 h-3" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => handleUpdateSelectedStyle({ bold: !activeAnchorCell?.bold })}
          title="Tebalkan teks sel"
          className={`p-1 rounded border cursor-pointer ${
            activeAnchorCell?.bold
              ? 'bg-[#041E42] text-white border-[#041E42]'
              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
          }`}
        >
          <Bold className="w-3 h-3" />
        </button>

        <label className="inline-flex items-center gap-1 ml-auto text-slate-600">
          <span>Header:</span>
          <select
            value={headerRows}
            onChange={(e) =>
              onChange({ ...table, headerRows: parseInt(e.target.value, 10) || 0 })
            }
            className="border border-slate-300 bg-white rounded px-1.5 py-0.5 text-[11px] font-semibold text-slate-800"
          >
            <option value={0}>0 baris</option>
            <option value={1}>1 baris</option>
            <option value={2}>2 baris</option>
          </select>
        </label>
      </div>

      {/* Editable Grid */}
      <div className="overflow-x-auto p-2 bg-white">
        <table className="w-full border-collapse text-xs select-none">
          <tbody>
            {rows.map((row, rIdx) => {
              const isHeader = rIdx < headerRows;
              return (
                <tr key={rIdx}>
                  {row.cells.map((cell, cIdx) => {
                    if (cell.merged) return null;
                    const selected = isCellSelected(rIdx, cIdx);
                    const alignCls =
                      cell.align === 'center'
                        ? 'text-center'
                        : cell.align === 'right'
                        ? 'text-right'
                        : 'text-left';
                    const isMergedAnchor = (cell.rowSpan || 1) > 1 || (cell.colSpan || 1) > 1;
                    return (
                      <td
                        key={cIdx}
                        rowSpan={cell.rowSpan}
                        colSpan={cell.colSpan}
                        onPointerDown={(e) => {
                          if (selectMode) {
                            e.preventDefault();
                            handleCellClick(rIdx, cIdx, e.shiftKey);
                            setIsDragging(true);
                          }
                        }}
                        onPointerEnter={() => {
                          if (isDragging) {
                            setFocus({ r: rIdx, c: cIdx });
                          }
                        }}
                        onClick={(e) => {
                          if (!selectMode) {
                            handleCellClick(rIdx, cIdx, e.shiftKey);
                          }
                        }}
                        className={`border relative p-0 align-top min-w-[96px] ${
                          selected
                            ? 'border-[#0070D2] ring-2 ring-inset ring-[#0070D2]/40 z-10'
                            : 'border-slate-300'
                        } ${
                          isHeader
                            ? 'bg-[#041E42]/90 text-white'
                            : selected
                            ? 'bg-sky-50/70'
                            : 'bg-white'
                        }`}
                      >
                        <textarea
                          rows={Math.max(1, Math.min(4, (cell.text.match(/\n/g)?.length || 0) + 1))}
                          value={cell.text}
                          readOnly={selectMode}
                          onChange={(e) => handleUpdateCellText(rIdx, cIdx, e.target.value)}
                          onFocus={() => {
                            if (!selectMode) {
                              setAnchor({ r: rIdx, c: cIdx });
                              setFocus({ r: rIdx, c: cIdx });
                            }
                          }}
                          placeholder={isHeader ? 'Header' : ''}
                          className={`w-full h-full min-h-[30px] px-2 py-1.5 bg-transparent resize-y focus:outline-none text-xs leading-snug tabular-nums ${alignCls} ${
                            isHeader ? 'text-white placeholder:text-slate-300 font-semibold' : 'text-slate-800'
                          } ${cell.bold ? 'font-bold' : ''} ${selectMode ? 'cursor-pointer pointer-events-none' : ''}`}
                        />
                        {isMergedAnchor && (
                          <span
                            className={`absolute bottom-0.5 right-1 text-[9px] font-mono pointer-events-none ${
                              isHeader ? 'text-sky-200' : 'text-[#0070D2]'
                            }`}
                          >
                            {cell.rowSpan || 1}×{cell.colSpan || 1}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="px-3 py-1 bg-slate-50 border-t border-slate-200 text-[10px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
        <span>
          {selectMode
            ? 'Ketuk sel awal lalu sel akhir (atau seret), kemudian klik "Gabung Sel".'
            : 'Tips: Aktifkan "Pilih Rentang" (iPad) atau tahan Shift + Klik (desktop) untuk menggabung beberapa sel.'}
        </span>
        <span className="font-mono tabular-nums">
          {rows.length} baris × {numCols} kolom
        </span>
      </div>
    </div>
  );
};

// ---------- Section Table List Editor ----------

interface ManualTableListEditorProps {
  section: ManualTableSection;
  title?: string;
  subtitle?: string;
  items: ManualTableBlock[];
  stepCount?: number;
  onChangeItems: (next: ManualTableBlock[]) => void;
  onOpenPdfCrop?: () => void;
}

export const ManualTableListEditor: React.FC<ManualTableListEditorProps> = ({
  section,
  title = 'Tabel Data & Spesifikasi (Dukung Gabung Sel)',
  subtitle = 'Buat tabel custom dengan Merge/Split cell, atau tempel langsung dari Excel, Google Sheets, Word, atau PDF.',
  items,
  stepCount = 0,
  onChangeItems,
  onOpenPdfCrop,
}) => {
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pastePreview, setPastePreview] = useState<{
    block: ManualTableBlock;
    sourceLabel: string;
    mergedCount: number;
  } | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);

  const handleAddBlank = () => {
    onChangeItems([...items, createDefaultManualTable(section, 3, 3)]);
  };

  const handleClipboardPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const htmlData = e.clipboardData?.getData('text/html') || '';
    const plainData = e.clipboardData?.getData('text/plain') || '';
    const parsed = parseClipboardTableToBlock(section, plainData, htmlData);
    if (parsed) {
      e.preventDefault();
      setPasteText(plainData || '[Tabel HTML terbaca]');
      setPastePreview(parsed);
      setPasteError(null);
    }
  };

  const handleManualParse = () => {
    const parsed = parseClipboardTableToBlock(section, pasteText);
    if (!parsed) {
      setPasteError('Belum ada isi tabel yang bisa dibaca. Tempel data dari Excel, Sheets, Word, atau PDF.');
      return;
    }
    setPastePreview(parsed);
    setPasteError(null);
  };

  const handleConfirmImport = () => {
    if (!pastePreview) return;
    onChangeItems([...items, pastePreview.block]);
    setPasteOpen(false);
    setPasteText('');
    setPastePreview(null);
    setPasteError(null);
  };

  const handleMove = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= items.length) return;
    const copy = [...items];
    const [moved] = copy.splice(idx, 1);
    copy.splice(target, 0, moved);
    onChangeItems(copy);
  };

  return (
    <div className="space-y-3 p-3 rounded-lg border border-slate-200 bg-slate-50/70">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold text-slate-800 flex items-center gap-1.5">
            <Table2 className="w-4 h-4 text-[#041E42]" />
            <span>{title}</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleAddBlank}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#041E42] hover:bg-[#0A2D5E] text-white text-[11px] font-semibold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Tambah Tabel</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setPasteOpen((v) => !v);
              setPasteError(null);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#0070D2]/40 bg-white hover:bg-sky-50 text-[#0070D2] text-[11px] font-semibold cursor-pointer"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            <span>Tempel Excel / Word</span>
          </button>
          {onOpenPdfCrop && (
            <button
              type="button"
              onClick={onOpenPdfCrop}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-semibold cursor-pointer"
              title="Untuk tabel PDF OEM yang sangat rumit, potong langsung sebagai gambar"
            >
              <FileImage className="w-3.5 h-3.5" />
              <span>Potong dari PDF</span>
            </button>
          )}
        </div>
      </div>

      {/* Paste Importer Panel */}
      {pasteOpen && (
        <div className="p-3 rounded-lg border border-sky-200 bg-white space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-bold text-[#041E42]">
              Impor Cepat dari Excel / Google Sheets / Word / Web / PDF
            </p>
            <button
              type="button"
              onClick={() => {
                setPasteOpen(false);
                setPastePreview(null);
                setPasteError(null);
              }}
              className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-[11px] text-slate-600">
            Salin (Copy) tabel dari <strong>Excel / Sheets / Word</strong> lalu tekan{' '}
            <strong>Tempel (Paste / Ctrl+V)</strong> di kotak bawah — struktur sel tergabung
            (merge) akan ikut terbaca otomatis.
          </p>
          <textarea
            rows={4}
            value={pasteText}
            onPaste={handleClipboardPaste}
            onChange={(e) => {
              setPasteText(e.target.value);
              setPastePreview(null);
            }}
            placeholder={`Tempel tabel di sini...\nContoh manual:\nKomponen | Min | Max\nBore Silinder | 130.00 mm | 130.05 mm`}
            className="w-full border border-slate-300 rounded px-2.5 py-2 text-xs font-mono"
          />
          {pasteError && <p className="text-[11px] text-red-600 font-medium">{pasteError}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleManualParse}
              className="px-3 py-1 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              Baca / Pratinjau Teks
            </button>
            {pastePreview && (
              <>
                <span className="text-[11px] text-emerald-700 font-semibold">
                  Sumber: {pastePreview.sourceLabel} · {pastePreview.block.rows.length} baris ×{' '}
                  {getTableColCount(pastePreview.block.rows)} kolom
                </span>
                <button
                  type="button"
                  onClick={handleConfirmImport}
                  className="ml-auto px-3 py-1 rounded bg-[#0070D2] hover:bg-[#005BB0] text-white text-xs font-semibold cursor-pointer"
                >
                  Masukkan Tabel
                </button>
              </>
            )}
          </div>
          {pastePreview && (
            <div className="pt-1 border-t border-slate-200">
              <ManualTableView table={pastePreview.block} compact />
            </div>
          )}
        </div>
      )}

      {items.length === 0 ? (
        <p className="p-3 rounded border border-dashed border-slate-300 bg-white text-center text-[11px] text-slate-500">
          Belum ada tabel tambahan pada bagian ini. Klik <strong>Tambah Tabel</strong> atau{' '}
          <strong>Tempel Excel / Word</strong>.
        </p>
      ) : (
        <div className="space-y-3">
          {items.map((tbl, idx) => (
            <SingleTableEditor
              key={tbl.id || idx}
              table={tbl}
              index={idx}
              total={items.length}
              stepCount={stepCount}
              onChange={(updated) =>
                onChangeItems(items.map((t, i) => (i === idx ? updated : t)))
              }
              onMove={(delta) => handleMove(idx, delta)}
              onDelete={() => onChangeItems(items.filter((_, i) => i !== idx))}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export function parseDelimitedRows(rawText: string): string[][] {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = cleaned.split('\n').filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  // Detect delimiter from first non-empty line
  const sampleLine = lines[0];
  let delimiter = ',';
  if (sampleLine.includes('\t')) {
    delimiter = '\t';
  } else {
    const semicolons = (sampleLine.match(/;/g) || []).length;
    const commas = (sampleLine.match(/,/g) || []).length;
    if (semicolons > commas) {
      delimiter = ';';
    }
  }

  const rows: string[][] = [];
  for (const line of lines) {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }

  return rows;
}

export function looksLikeHeaderRow(row: string[], headerTokens: string[]): boolean {
  if (!row.length) return false;
  const joined = row.map((c) => c.toLowerCase()).join(' ');
  return headerTokens.some((tok) => joined.includes(tok.toLowerCase()));
}

export function downloadCsvTemplate(filename: string, csvContent: string): void {
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

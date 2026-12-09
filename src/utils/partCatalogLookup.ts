import { SCANIA_MAIN_GROUPS } from '../data/scaniaStructure';
import { PartAssembly, PortalSection } from '../types';
import { matchesVehicleAndVin, matchesVinFilter } from './vehicleMatcher';

export interface PartCatalogMatch {
  partNumber: string;
  matchedTerm: string;
  description: string;
  groupCode: string;
  groupTitle: string;
  assemblyId: string;
  subgroupCode: string;
  assemblyTitle: string;
  pos: string;
  diagramUrl?: string;
}

export function normalizePartNumberToken(raw: string): string {
  return raw.trim().toUpperCase();
}

export function parsePartNumberListInput(raw: string): string[] {
  if (!raw.trim()) return [];
  return Array.from(
    new Set(
      raw
        .split(/[\s,;\n]+/)
        .map((token) => token.trim().toUpperCase())
        .filter((token) => token.length >= 2)
    )
  ).slice(0, 20);
}

export function formatPartNumberListInput(list?: string[]): string {
  return Array.isArray(list) ? list.join(', ') : '';
}

export function buildPartCatalogIndex(params: {
  partsSectionsMap: Record<string, PortalSection<PartAssembly>>;
  selectedVehicleId: string;
  activeVin?: string;
}): {
  index: Map<string, PartCatalogMatch>;
  list: PartCatalogMatch[];
} {
  const { partsSectionsMap, selectedVehicleId, activeVin = '' } = params;
  const index = new Map<string, PartCatalogMatch>();
  const list: PartCatalogMatch[] = [];
  const seenPrimary = new Set<string>();

  const registerMatch = (match: PartCatalogMatch, key: string) => {
    const norm = normalizePartNumberToken(key);
    if (!norm || norm === '-' || norm.length < 3) return;
    if (!index.has(norm)) {
      index.set(norm, match);
    }
  };

  // Pass 1: Assemblies & BOM items matching the active vehicle/VIN
  // Pass 2: Any remaining assemblies/BOM items as fallback so cross-variant links still work
  const orderedSectionEntries: Array<{ code: string; defaultTitle: string; sec: PortalSection<PartAssembly> }> = [];
  const seenSecIds = new Set<string>();
  for (const grp of SCANIA_MAIN_GROUPS) {
    const id = `parts_${grp.code}`;
    const sec = partsSectionsMap[id];
    if (sec && Array.isArray(sec.items)) {
      seenSecIds.add(id);
      orderedSectionEntries.push({ code: grp.code, defaultTitle: grp.title, sec });
    }
  }
  for (const [id, sec] of Object.entries(partsSectionsMap)) {
    if (seenSecIds.has(id) || !id.startsWith('parts_') || !sec || !Array.isArray(sec.items)) {
      continue;
    }
    const code = sec.groupCode || id.slice('parts_'.length);
    orderedSectionEntries.push({ code, defaultTitle: sec.groupTitle || code, sec });
  }

  for (const pass of ['matched', 'fallback'] as const) {
    for (const { code, defaultTitle, sec } of orderedSectionEntries) {
      const groupTitle = sec.groupTitle || defaultTitle;
      const grp = { code, title: defaultTitle };

      for (const asm of sec.items) {
        const asmMatches = matchesVehicleAndVin({
          vehicleIds: asm.vehicleIds,
          includeVins: asm.includeVins,
          excludeVins: asm.excludeVins,
          selectedVehicleId,
          activeVin,
        });
        if (pass === 'matched' && !asmMatches) continue;
        if (pass === 'fallback' && asmMatches) continue;

        for (const row of asm.bom || []) {
          const rowMatches = matchesVinFilter({
            includeVins: row.includeVins,
            excludeVins: row.excludeVins,
            activeVin,
          });
          if (pass === 'matched' && !rowMatches) continue;

          const partNo = normalizePartNumberToken(row.partNumber || '');
          if (!partNo || partNo === '-') continue;

          const match: PartCatalogMatch = {
            partNumber: row.partNumber.trim(),
            matchedTerm: row.partNumber.trim(),
            description: row.description,
            groupCode: grp.code,
            groupTitle,
            assemblyId: asm.id,
            subgroupCode: asm.subgroupCode,
            assemblyTitle: asm.title,
            pos: row.pos,
            diagramUrl: asm.diagramUrl,
          };

          if (pass === 'matched' && !seenPrimary.has(`${asm.id}_${row.id}`)) {
            seenPrimary.add(`${asm.id}_${row.id}`);
            list.push(match);
          }

          registerMatch(match, partNo);

          // Also index supersession tokens (e.g. "Exch: 574210" or "2274910")
          if (row.supersession && row.supersession !== '-') {
            const supTokens = row.supersession
              .split(/[\s,;:/]+/)
              .map((t) => t.trim())
              .filter((t) => /^[A-Za-z0-9-]{4,}$/.test(t) && /\d/.test(t));
            for (const sup of supTokens) {
              registerMatch({ ...match, matchedTerm: sup }, sup);
            }
          }
        }
      }
    }
  }

  return { index, list };
}

export function findPartMatch(
  index: Map<string, PartCatalogMatch>,
  partNumberOrToken: string
): PartCatalogMatch | undefined {
  const norm = normalizePartNumberToken(partNumberOrToken);
  if (!norm) return undefined;
  return index.get(norm);
}

export type TextPartSegment =
  | { type: 'text'; value: string }
  | { type: 'part'; value: string; match: PartCatalogMatch };

/**
 * Splits prose into plain text and clickable Part Number tokens that exist in the Partbook index.
 */
export function tokenizeTextWithPartNumbers(
  text: string,
  index: Map<string, PartCatalogMatch>
): TextPartSegment[] {
  if (!text || index.size === 0) {
    return [{ type: 'text', value: text }];
  }

  const regex = /\b([A-Za-z0-9][A-Za-z0-9-]{2,20}[A-Za-z0-9])\b/g;
  const segments: TextPartSegment[] = [];
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = regex.exec(text)) !== null) {
    const token = m[1];
    const match = /\d/.test(token) ? index.get(token.toUpperCase()) : undefined;
    if (!match) continue;

    if (m.index > lastIdx) {
      segments.push({ type: 'text', value: text.slice(lastIdx, m.index) });
    }
    segments.push({ type: 'part', value: token, match });
    lastIdx = m.index + token.length;
  }

  if (lastIdx < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIdx) });
  }

  return segments.length > 0 ? segments : [{ type: 'text', value: text }];
}

/**
 * Extracts explicit part numbers mentioned inside a code field like "Grup 01 / 2418932" or "2481092".
 */
export function extractMatchingPartNumbersFromText(
  text: string,
  index: Map<string, PartCatalogMatch>
): string[] {
  if (!text) return [];
  const matches = text.match(/\b([A-Za-z0-9][A-Za-z0-9-]{2,20}[A-Za-z0-9])\b/g) || [];
  const found: string[] = [];
  for (const tok of matches) {
    if (!/\d/.test(tok)) continue;
    const norm = tok.toUpperCase();
    if (index.has(norm) && !found.includes(norm)) {
      found.push(norm);
    }
  }
  return found;
}

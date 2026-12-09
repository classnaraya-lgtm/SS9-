import {
  FaultCodeEntry,
  FlatRateEntry,
  MaintenanceSchedule,
  ManualEntry,
  PartAssembly,
  PortalSection,
  ServiceBulletin,
  VehicleModel,
  WiringDiagram,
} from '../types';
import { SCANIA_MAIN_GROUPS } from '../data/scaniaStructure';

export function normalizeVin(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s]+/g, '');
}

export function extractVehicleVins(chassisCode: string): string[] {
  return (chassisCode || '')
    .split(/[,;\n]+/)
    .map((s) => normalizeVin(s))
    .filter(Boolean);
}

export function getPrimaryVehicleVin(v: VehicleModel): string {
  const list = extractVehicleVins(v.chassisCode);
  return list[0] || v.chassisCode || '';
}

export function parseVinListInput(raw: string): string[] {
  return Array.from(
    new Set(
      (raw || '')
        .split(/[,;\n]+/)
        .map((s) => normalizeVin(s))
        .filter(Boolean)
    )
  );
}

export function formatVinListInput(list?: string[]): string {
  return Array.isArray(list) ? list.join(', ') : '';
}

function vinMatchesPattern(patternRaw: string, activeNorm: string): boolean {
  const pat = normalizeVin(patternRaw);
  if (!pat || !activeNorm) return false;
  if (pat === activeNorm) return true;
  if (pat.length >= 4 && activeNorm.endsWith(pat)) return true;
  if (activeNorm.length >= 4 && pat.endsWith(activeNorm)) return true;
  return false;
}

export function matchesVinFilter(params: {
  includeVins?: string[];
  excludeVins?: string[];
  activeVin?: string;
}): boolean {
  const { includeVins, excludeVins, activeVin } = params;
  const normActive = normalizeVin(activeVin || '');
  if (!normActive) return true;

  if (excludeVins && excludeVins.length > 0) {
    if (excludeVins.some((v) => vinMatchesPattern(v, normActive))) {
      return false;
    }
  }
  if (includeVins && includeVins.length > 0) {
    return includeVins.some((v) => vinMatchesPattern(v, normActive));
  }
  return true;
}

export function matchesVehicleAndVin(params: {
  vehicleIds?: string[];
  includeVins?: string[];
  excludeVins?: string[];
  selectedVehicleId: string;
  activeVin?: string;
}): boolean {
  const { vehicleIds, includeVins, excludeVins, selectedVehicleId, activeVin } = params;
  const modelMatch =
    selectedVehicleId === 'all' ||
    !vehicleIds ||
    vehicleIds.length === 0 ||
    vehicleIds.includes(selectedVehicleId);
  if (!modelMatch) return false;
  return matchesVinFilter({ includeVins, excludeVins, activeVin });
}

export interface VehicleMatchResult {
  status: 'empty_input' | 'matched' | 'ambiguous' | 'mismatch' | 'no_match';
  vehicle?: VehicleModel;
  matchedVin?: string;
  candidates?: VehicleModel[];
  vinCandidates?: VehicleModel[];
  unitVehicle?: VehicleModel;
  message?: string;
}

function vehicleMatchesVin(v: VehicleModel, normVin: string): { matched: boolean; exact: boolean; matchedVin: string } {
  if (!normVin) return { matched: false, exact: false, matchedVin: '' };
  const vins = extractVehicleVins(v.chassisCode);
  for (const code of vins) {
    if (code === normVin) {
      return { matched: true, exact: true, matchedVin: code };
    }
  }
  if (normVin.length >= 4) {
    for (const code of vins) {
      if (code.endsWith(normVin) || code.includes(normVin)) {
        return { matched: true, exact: false, matchedVin: code };
      }
    }
  }
  return { matched: false, exact: false, matchedVin: '' };
}

function vehicleMatchesUnitText(v: VehicleModel, unitQuery: string): boolean {
  const q = unitQuery.trim().toLowerCase();
  if (!q) return false;
  const hay = `${v.modelSeries} ${v.engineType} ${v.axleConfig} ${v.cabType} ${v.emissionClass}`.toLowerCase();
  return hay.includes(q);
}

export function matchVehiclesByUnitAndVin(params: {
  vehicles: VehicleModel[];
  selectedUnitId: string;
  unitSearchText?: string;
  vinInput: string;
}): VehicleMatchResult {
  const { vehicles, selectedUnitId, unitSearchText = '', vinInput } = params;
  const hasSelectedUnit = Boolean(selectedUnitId && selectedUnitId !== 'none');
  const normUnitText = unitSearchText.trim();
  const normVin = normalizeVin(vinInput);

  if (!hasSelectedUnit && !normUnitText && !normVin) {
    return {
      status: 'empty_input',
      message: 'Masukkan Jenis Unit atau Nomor VIN (minimal salah satu) sebelum menekan Oke.',
    };
  }

  if (vehicles.length === 0) {
    return {
      status: 'no_match',
      message: 'Belum ada daftar unit kendaraan yang didaftarkan oleh Editor.',
    };
  }

  // Determine unit-side matches
  let unitCandidates: VehicleModel[] = [];
  let explicitUnitVehicle: VehicleModel | undefined;
  if (hasSelectedUnit) {
    explicitUnitVehicle = vehicles.find((v) => v.id === selectedUnitId);
    if (explicitUnitVehicle) {
      unitCandidates = [explicitUnitVehicle];
    }
  } else if (normUnitText) {
    unitCandidates = vehicles.filter((v) => vehicleMatchesUnitText(v, normUnitText));
  }

  // Determine VIN-side matches
  let vinMatches: Array<{ vehicle: VehicleModel; exact: boolean; matchedVin: string }> = [];
  if (normVin) {
    for (const v of vehicles) {
      const res = vehicleMatchesVin(v, normVin);
      if (res.matched) {
        vinMatches.push({ vehicle: v, exact: res.exact, matchedVin: res.matchedVin });
      }
    }
    const exactOnly = vinMatches.filter((m) => m.exact);
    if (exactOnly.length > 0) {
      vinMatches = exactOnly;
    }
  }

  const hasUnitSide = hasSelectedUnit || Boolean(normUnitText);
  const hasVinSide = Boolean(normVin);

  // Case 1: Both Unit and VIN provided -> verify consistency!
  if (hasUnitSide && hasVinSide) {
    if (unitCandidates.length === 0 && vinMatches.length === 0) {
      return {
        status: 'no_match',
        message: `Jenis unit "${normUnitText || selectedUnitId}" dan nomor VIN "${normVin}" tidak ditemukan dalam data armada.`,
      };
    }

    if (unitCandidates.length === 0) {
      return {
        status: 'no_match',
        vinCandidates: vinMatches.map((m) => m.vehicle),
        message: `Jenis unit "${normUnitText}" tidak terdaftar. Periksa kembali jenis unit atau kosongkan kolom jenis unit jika ingin mencari berdasarkan VIN saja.`,
      };
    }

    if (vinMatches.length === 0) {
      return {
        status: 'no_match',
        unitVehicle: unitCandidates[0],
        message: `Nomor VIN "${normVin}" tidak cocok dengan unit ${unitCandidates[0].modelSeries} maupun armada terdaftar lainnya.`,
      };
    }

    const intersection = vinMatches.filter((vm) =>
      unitCandidates.some((uc) => uc.id === vm.vehicle.id)
    );

    if (intersection.length === 1) {
      return {
        status: 'matched',
        vehicle: intersection[0].vehicle,
        matchedVin: intersection[0].matchedVin,
      };
    }

    if (intersection.length > 1) {
      return {
        status: 'ambiguous',
        candidates: intersection.map((i) => i.vehicle),
        message: 'Ditemukan lebih dari satu unit yang cocok. Pilih unit yang paling sesuai di bawah ini.',
      };
    }

    return {
      status: 'mismatch',
      unitVehicle: unitCandidates[0],
      vinCandidates: vinMatches.map((m) => m.vehicle),
      message: `Nomor VIN "${normVin}" terdaftar pada ${vinMatches[0].vehicle.modelSeries}, bukan ${unitCandidates[0].modelSeries}.`,
    };
  }

  // Case 2: Only Unit provided
  if (hasUnitSide) {
    if (unitCandidates.length === 1) {
      return {
        status: 'matched',
        vehicle: unitCandidates[0],
        matchedVin: getPrimaryVehicleVin(unitCandidates[0]),
      };
    }
    if (unitCandidates.length > 1) {
      return {
        status: 'ambiguous',
        candidates: unitCandidates,
        message: `Ditemukan ${unitCandidates.length} unit yang cocok dengan "${normUnitText}". Pilih salah satu unit di bawah ini.`,
      };
    }
    return {
      status: 'no_match',
      message: `Jenis unit "${normUnitText}" tidak ditemukan dalam daftar unit terdaftar.`,
    };
  }

  // Case 3: Only VIN provided
  if (vinMatches.length === 1) {
    return {
      status: 'matched',
      vehicle: vinMatches[0].vehicle,
      matchedVin: vinMatches[0].matchedVin,
    };
  }
  if (vinMatches.length > 1) {
    return {
      status: 'ambiguous',
      candidates: vinMatches.map((m) => m.vehicle),
      message: `Nomor VIN "${normVin}" cocok dengan ${vinMatches.length} unit. Pilih unit spesifik atau masukkan nomor VIN lebih lengkap.`,
    };
  }

  return {
    status: 'no_match',
    message:
      normVin.length < 4
        ? 'Masukkan minimal 4 karakter terakhir nomor VIN/sasis atau pilih Jenis Unit dari daftar.'
        : `Nomor VIN / sasis "${normVin}" tidak ditemukan pada data armada terdaftar.`,
  };
}

export interface MatchedContentSummary {
  partsCount: number;
  manualsCount: number;
  maintenanceCount: number;
  wiringCount: number;
  faultCodesCount: number;
  bulletinsCount: number;
  flatRatesCount: number;
  unitSpecificCount: number;
  totalItems: number;
}

export function countMatchingPortalContent(
  vehicle: VehicleModel,
  sections: Record<string, PortalSection<unknown>>,
  activeVin = ''
): MatchedContentSummary {
  let partsCount = 0;
  let unitSpecificCount = 0;

  for (const [secId, rawSec] of Object.entries(sections)) {
    if (!secId.startsWith('parts_')) continue;
    const sec = rawSec as PortalSection<PartAssembly> | undefined;
    if (!sec?.items) continue;
    for (const asm of sec.items) {
      const ok = matchesVehicleAndVin({
        vehicleIds: asm.vehicleIds,
        includeVins: asm.includeVins,
        excludeVins: asm.excludeVins,
        selectedVehicleId: vehicle.id,
        activeVin,
      });
      if (ok) {
        partsCount += 1;
        if (asm.vehicleIds?.includes(vehicle.id) || (asm.includeVins?.length || 0) > 0) {
          unitSpecificCount += 1;
        }
      }
    }
  }

  const countList = <
    T extends { vehicleIds?: string[]; includeVins?: string[]; excludeVins?: string[] }
  >(
    list: T[] | undefined
  ): number => {
    if (!Array.isArray(list)) return 0;
    let total = 0;
    for (const item of list) {
      const ok = matchesVehicleAndVin({
        vehicleIds: item.vehicleIds,
        includeVins: item.includeVins,
        excludeVins: item.excludeVins,
        selectedVehicleId: vehicle.id,
        activeVin,
      });
      if (ok) {
        total += 1;
        if (item.vehicleIds?.includes(vehicle.id) || (item.includeVins?.length || 0) > 0) {
          unitSpecificCount += 1;
        }
      }
    }
    return total;
  };

  const manualsCount = countList(sections.manuals?.items as ManualEntry[] | undefined);
  const maintenanceCount = countList(sections.maintenance?.items as MaintenanceSchedule[] | undefined);
  const wiringCount = countList(sections.wiring?.items as WiringDiagram[] | undefined);
  const faultCodesCount = countList(sections.fault_codes?.items as FaultCodeEntry[] | undefined);
  const bulletinsCount = countList(sections.bulletins?.items as ServiceBulletin[] | undefined);
  const flatRatesCount = countList(sections.flat_rates?.items as FlatRateEntry[] | undefined);

  const totalItems =
    partsCount +
    manualsCount +
    maintenanceCount +
    wiringCount +
    faultCodesCount +
    bulletinsCount +
    flatRatesCount;

  return {
    partsCount,
    manualsCount,
    maintenanceCount,
    wiringCount,
    faultCodesCount,
    bulletinsCount,
    flatRatesCount,
    unitSpecificCount,
    totalItems,
  };
}

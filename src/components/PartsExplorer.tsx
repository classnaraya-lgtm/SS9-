import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Edit3,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Layers,
  Maximize2,
  PackagePlus,
  Plus,
  Printer,
  ShoppingCart,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CsvImportModal } from './CsvImportModal';
import { PdfPartbookExtractorModal } from './PdfPartbookExtractorModal';
import { PrintPreviewModal } from './PrintPreviewModal';
import { VinScopeInputs } from './VinScopeInputs';
import {
  PrintableDocumentSpec,
  triggerPortalPrint,
} from '../utils/printPortalDocument';
import {
  formatVinListInput,
  matchesVehicleAndVin,
  matchesVinFilter,
  parseVinListInput,
} from '../utils/vehicleMatcher';
import {
  BUILTIN_DIAGRAM_PRESETS,
  IMG_ENGINE_EXPLODED,
  SCANIA_MAIN_GROUPS,
} from '../data/scaniaStructure';
import {
  compressImageFileToDataUrl,
  estimateSectionPayloadBytes,
} from '../services/portalService';
import { LOCAL_SECTION_SAFE_BYTE_LIMIT } from '../services/localPortalStore';
import {
  MainGroupDef,
  PartAssembly,
  PartBomItem,
  PartCalloutHotspot,
  PortalSection,
  VehicleModel,
} from '../types';
import { ScaniaMultiShell } from './ScaniaGroupRail';
import { usePinchZoom } from '../hooks/usePinchZoom';
import { useResolvedMediaUrl } from '../hooks/useResolvedMediaUrl';

function normalizeBomPosKey(raw: string): string {
  return raw
    .trim()
    .replace(/^0+(?=\d)/, '')
    .toUpperCase();
}

function isEmptyBomRow(row: Pick<PartBomItem, 'partNumber' | 'description'>): boolean {
  return !(row.partNumber || '').trim() && !(row.description || '').trim();
}

function sortBomRowsByPos<T extends { pos: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const ka = (a.pos || '').trim();
    const kb = (b.pos || '').trim();
    if (!ka && !kb) return 0;
    if (!ka) return 1;
    if (!kb) return -1;
    return ka.localeCompare(kb, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function mergeBomRowsSmart(
  existing: PartBomItem[],
  incoming: PartBomItem[],
  mode: 'replace' | 'append'
): PartBomItem[] {
  if (mode === 'replace') return sortBomRowsByPos(incoming);
  const result = existing.map((r) => ({ ...r }));
  const filledPlaceholderIndices = new Set<number>();

  for (const inc of incoming) {
    const incKey = normalizeBomPosKey(inc.pos);
    let matchedIdx = -1;
    if (incKey) {
      matchedIdx = result.findIndex(
        (r, idx) =>
          !filledPlaceholderIndices.has(idx) &&
          isEmptyBomRow(r) &&
          normalizeBomPosKey(r.pos) === incKey
      );
    }
    if (matchedIdx !== -1) {
      filledPlaceholderIndices.add(matchedIdx);
      const preservedPos = result[matchedIdx].pos.trim() || inc.pos;
      result[matchedIdx] = {
        ...inc,
        pos: preservedPos,
      };
    } else {
      result.push(inc);
    }
  }
  return sortBomRowsByPos(result);
}

function mergeHotspotsPreserveTwins(
  existing: PartCalloutHotspot[],
  incoming: PartCalloutHotspot[]
): PartCalloutHotspot[] {
  const merged = [...existing];
  for (const spot of incoming) {
    const spotKey = normalizeBomPosKey(spot.pos);
    const alreadyPresent = merged.some(
      (h) =>
        normalizeBomPosKey(h.pos) === spotKey &&
        Math.abs(h.xPercent - spot.xPercent) < 0.6 &&
        Math.abs(h.yPercent - spot.yPercent) < 0.6
    );
    if (!alreadyPresent) {
      merged.push(spot);
    }
  }
  return merged;
}

interface PartsExplorerProps {
  selectedGroupCode: string;
  onSelectGroupCode: (code: string) => void;
  mainGroups?: MainGroupDef[];
  onSaveMainGroups?: (nextGroups: MainGroupDef[]) => Promise<void>;
  sectionsMap: Record<string, PortalSection<PartAssembly>>;
  vehicles: VehicleModel[];
  selectedVehicleId: string;
  activeVin?: string;
  globalQuery: string;
  onSearchPartNumber?: (query: string) => void;
  canEdit: boolean;
  canUsePickList: boolean;
  onSaveGroupAssemblies: (
    groupCode: string,
    groupTitle: string,
    items: PartAssembly[]
  ) => Promise<void>;
  onAddToPickList: (item: PartBomItem, groupCode: string, assemblyTitle: string) => void;
  openTreeSignal?: number;
  selectedAssemblyId?: string | null;
  onSelectAssemblyId?: (id: string | null) => void;
  partDeepLink?: {
    groupCode: string;
    assemblyId: string;
    pos: string;
    partNumber: string;
    nonce: number;
  } | null;
}

export const PartsExplorer: React.FC<PartsExplorerProps> = ({
  selectedGroupCode,
  onSelectGroupCode,
  mainGroups,
  onSaveMainGroups,
  sectionsMap,
  vehicles,
  selectedVehicleId,
  activeVin = '',
  globalQuery,
  onSearchPartNumber,
  canEdit,
  canUsePickList,
  onSaveGroupAssemblies,
  onAddToPickList,
  openTreeSignal = 0,
  selectedAssemblyId: controlledAssemblyId,
  onSelectAssemblyId,
  partDeepLink = null,
}) => {
  const [internalAssemblyId, setInternalAssemblyId] = useState<string | null>(null);
  const selectedAssemblyId =
    controlledAssemblyId !== undefined ? controlledAssemblyId : internalAssemblyId;
  const setSelectedAssemblyId = (id: string | null) => {
    setInternalAssemblyId(id);
    onSelectAssemblyId?.(id);
  };
  const [treeOpen, setTreeOpen] = useState<boolean>(
    () => typeof window !== 'undefined' && window.innerWidth >= 1024
  );
  const [techInfoOpen, setTechInfoOpen] = useState<boolean>(false);
  const [editingTechInfo, setEditingTechInfo] = useState<boolean>(false);
  const [techInfoDraft, setTechInfoDraft] = useState<string>('');

  useEffect(() => {
    if (openTreeSignal > 0) {
      setTreeOpen(true);
    }
  }, [openTreeSignal]);

  const [confirmDeleteAsmId, setConfirmDeleteAsmId] = useState<string | null>(null);
  const [highlightedPos, setHighlightedPos] = useState<string | null>(null);
  const [highlightedSpotIdx, setHighlightedSpotIdx] = useState<number | null>(null);
  const [placingPinPos, setPlacingPinPos] = useState<string | null>(null);
  const [pinPlacementMode, setPinPlacementMode] = useState<'replace' | 'add_duplicate'>('replace');
  const [pinPlacementSizePct, setPinPlacementSizePct] = useState<number>(1.8);
  const [pinPlacementStyle, setPinPlacementStyle] = useState<'solid' | 'ring'>('solid');
  const [pinSizeToolbarOpen, setPinSizeToolbarOpen] = useState<boolean>(false);
  const [pinSaveError, setPinSaveError] = useState<string | null>(null);
  const [diagramBaseSize, setDiagramBaseSize] = useState<{ width: number; height: number } | null>(
    null
  );
  const diagramBaseSizeRef = useRef<{ width: number; height: number } | null>(null);
  diagramBaseSizeRef.current = diagramBaseSize;
  const diagramBaseWidth = diagramBaseSize?.width ?? 0;
  const diagramImgRef = useRef<HTMLImageElement | null>(null);
  const [addedFeedbackId, setAddedFeedbackId] = useState<string | null>(null);

  // Assembly Modal State
  const [assemblyModalOpen, setAssemblyModalOpen] = useState(false);
  const [editingAssembly, setEditingAssembly] = useState<PartAssembly | null>(null);
  const [asmSubgroup, setAsmSubgroup] = useState('');
  const [asmTitle, setAsmTitle] = useState('');
  const [asmCaption, setAsmCaption] = useState('');
  const [asmDiagramUrl, setAsmDiagramUrl] = useState(IMG_ENGINE_EXPLODED);
  const [asmVehicleIds, setAsmVehicleIds] = useState<string[]>([]);
  const [asmIncludeVins, setAsmIncludeVins] = useState('');
  const [asmExcludeVins, setAsmExcludeVins] = useState('');
  const [uploadingImg, setUploadingImg] = useState(false);

  // BOM Row & PDF Extractor Modal State
  const [bomModalOpen, setBomModalOpen] = useState(false);
  const [bomImportOpen, setBomImportOpen] = useState(false);
  const [pdfExtractOpen, setPdfExtractOpen] = useState(false);
  const [pdfFocusMode, setPdfFocusMode] = useState<'full' | 'bom_only'>('full');
  const [editingBom, setEditingBom] = useState<PartBomItem | null>(null);
  const [bomPos, setBomPos] = useState('');
  const [bomPartNo, setBomPartNo] = useState('');
  const [bomDesc, setBomDesc] = useState('');
  const [bomQty, setBomQty] = useState('1');
  const [bomSup, setBomSup] = useState('-');
  const [bomNote, setBomNote] = useState('');
  const [bomIncludeVins, setBomIncludeVins] = useState('');
  const [bomExcludeVins, setBomExcludeVins] = useState('');

  // Group Title Edit State
  const [editingGroupTitle, setEditingGroupTitle] = useState(false);
  const [groupTitleDraft, setGroupTitleDraft] = useState('');

  const [saving, setSaving] = useState(false);
  const [asmSaveError, setAsmSaveError] = useState<string | null>(null);
  const [bomSaveError, setBomSaveError] = useState<string | null>(null);
  const [showEmptyBomRows, setShowEmptyBomRows] = useState(false);
  const [printPreviewDoc, setPrintPreviewDoc] = useState<PrintableDocumentSpec | null>(null);

  const activeMainGroups = useMemo(
    () => (mainGroups && mainGroups.length > 0 ? mainGroups : SCANIA_MAIN_GROUPS),
    [mainGroups]
  );

  const currentGroupDef =
    activeMainGroups.find((g) => g.code === selectedGroupCode) ||
    activeMainGroups[0] ||
    SCANIA_MAIN_GROUPS[1];
  const currentSection = sectionsMap[`parts_${selectedGroupCode}`];
  const currentGroupTitle = currentSection?.groupTitle || currentGroupDef.title;

  const countsByGroup = useMemo(() => {
    const map: Record<string, number> = {};
    for (const grp of activeMainGroups) {
      const items = sectionsMap[`parts_${grp.code}`]?.items || [];
      map[grp.code] = items.filter((asm) =>
        matchesVehicleAndVin({
          vehicleIds: asm.vehicleIds,
          includeVins: asm.includeVins,
          excludeVins: asm.excludeVins,
          selectedVehicleId,
          activeVin,
        })
      ).length;
    }
    return map;
  }, [activeMainGroups, sectionsMap, selectedVehicleId, activeVin]);

  const groupTitlesOverride = useMemo(() => {
    const map: Record<string, string> = {};
    for (const grp of activeMainGroups) {
      const sec = sectionsMap[`parts_${grp.code}`];
      const defaultTitle = SCANIA_MAIN_GROUPS.find((d) => d.code === grp.code)?.title;
      // Only use legacy per-section groupTitle when mainGroups still has its default label
      if (sec?.groupTitle && (!defaultTitle || grp.title === defaultTitle)) {
        map[grp.code] = sec.groupTitle;
      }
    }
    return map;
  }, [activeMainGroups, sectionsMap]);

  const assemblies = useMemo(() => {
    const raw = currentSection?.items || [];
    const q = globalQuery.trim().toLowerCase();
    return raw.filter((asm) => {
      const matchesVehicle = matchesVehicleAndVin({
        vehicleIds: asm.vehicleIds,
        includeVins: asm.includeVins,
        excludeVins: asm.excludeVins,
        selectedVehicleId,
        activeVin,
      });
      if (!matchesVehicle) return false;
      if (!q) return true;
      return (
        asm.title.toLowerCase().includes(q) ||
        asm.subgroupCode.toLowerCase().includes(q) ||
        asm.bom.some(
          (b) =>
            matchesVinFilter({
              includeVins: b.includeVins,
              excludeVins: b.excludeVins,
              activeVin,
            }) &&
            (b.partNumber.toLowerCase().includes(q) ||
              b.description.toLowerCase().includes(q) ||
              b.note.toLowerCase().includes(q))
        )
      );
    });
  }, [currentSection, selectedVehicleId, activeVin, globalQuery]);

  const activeAssembly = useMemo(() => {
    if (assemblies.length === 0) return null;
    return assemblies.find((a) => a.id === selectedAssemblyId) || assemblies[0];
  }, [assemblies, selectedAssemblyId]);

  const resolvedActiveDiagramUrl = useResolvedMediaUrl(
    activeAssembly?.diagramUrl || IMG_ENGINE_EXPLODED
  );

  const {
    scrollContainerRef: diagramScrollRef,
    zoom,
    isPinching,
    zoomIn,
    zoomOut,
    resetZoom,
    wasRecentlyPinching,
  } = usePinchZoom({
    minZoom: 0.75,
    maxZoom: 10,
    resetKey: activeAssembly?.id || null,
  });
  const zoomRef = useRef<number>(1);
  zoomRef.current = zoom;

  useEffect(() => {
    if (!partDeepLink) return;
    setSelectedAssemblyId(partDeepLink.assemblyId);
    setHighlightedPos(partDeepLink.pos);
    setHighlightedSpotIdx(null);
    resetZoom();
    setTreeOpen(false);
    setConfirmDeleteAsmId(null);
    setEditingTechInfo(false);

    const timer = window.setTimeout(() => {
      const targetRow = document.querySelector(
        `[data-bom-pos="${partDeepLink.pos.replace(/"/g, '\\"')}"]`
      );
      if (targetRow) {
        targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 90);

    return () => window.clearTimeout(timer);
  }, [partDeepLink, resetZoom]);

  // Measure unzoomed rendered diagram size so callout pins and pinch-zoom layout sizer stay exact
  useEffect(() => {
    setDiagramBaseSize(null);
    diagramBaseSizeRef.current = null;
    const imgEl = diagramImgRef.current;
    if (!imgEl || !activeAssembly) return;

    const updateBaseSize = () => {
      if (zoomRef.current !== 1 && diagramBaseSizeRef.current !== null) return;
      const w = imgEl.clientWidth;
      const h = imgEl.clientHeight;
      if (w > 0 && h > 0) {
        setDiagramBaseSize((prev) =>
          prev && Math.abs(prev.width - w) < 0.5 && Math.abs(prev.height - h) < 0.5
            ? prev
            : { width: w, height: h }
        );
      }
    };

    updateBaseSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateBaseSize());
    ro.observe(imgEl);
    return () => ro.disconnect();
  }, [activeAssembly?.id, activeAssembly?.diagramUrl]);

  // Sync pin size/style controls with active assembly
  useEffect(() => {
    if (!activeAssembly) return;
    setPinPlacementStyle(activeAssembly.pinStyle === 'ring' ? 'ring' : 'solid');
    const spots = activeAssembly.hotspots || [];
    if (spots.length > 0) {
      const targetSpot = placingPinPos ? spots.find((s) => s.pos === placingPinPos) : spots[0];
      const basePct = targetSpot?.sizePercent ?? spots[0]?.sizePercent ?? 1.8;
      setPinPlacementSizePct(Math.max(0.8, Math.min(5.0, basePct)));
    } else {
      setPinPlacementSizePct(1.8);
    }
    setPinSaveError(null);
  }, [activeAssembly?.id, placingPinPos]);

  useEffect(() => {
    setHighlightedSpotIdx(null);
    setShowEmptyBomRows(false);
  }, [activeAssembly?.id]);

  const { visibleBom, hiddenEmptyBomCount, totalEmptyBomCount } = useMemo(() => {
    if (!activeAssembly) {
      return { visibleBom: [] as PartBomItem[], hiddenEmptyBomCount: 0, totalEmptyBomCount: 0 };
    }
    const vinMatched = activeAssembly.bom.filter((row) =>
      matchesVinFilter({
        includeVins: row.includeVins,
        excludeVins: row.excludeVins,
        activeVin,
      })
    );
    const emptyCount = vinMatched.filter(isEmptyBomRow).length;
    const filtered = showEmptyBomRows ? vinMatched : vinMatched.filter((r) => !isEmptyBomRow(r));
    return {
      visibleBom: sortBomRowsByPos(filtered),
      hiddenEmptyBomCount: showEmptyBomRows ? 0 : emptyCount,
      totalEmptyBomCount: emptyCount,
    };
  }, [activeAssembly, activeVin, showEmptyBomRows]);

  const handlePrintDiagram = () => {
    if (!activeAssembly) return;
    const selectedVehicle = vehicles.find((v) => v.id === selectedVehicleId);
    const vehicleLabel = selectedVehicle
      ? `${selectedVehicle.modelSeries}${activeVin ? ` · VIN ${activeVin}` : ''}`
      : activeVin
      ? `VIN ${activeVin}`
      : 'Semua Model Truk';
    const doc: PrintableDocumentSpec = {
      kind: 'parts',
      title: `${activeAssembly.subgroupCode} — ${activeAssembly.title}`,
      subtitle: `Grup ${selectedGroupCode} (${currentGroupTitle}) · ${vehicleLabel}`,
      diagramUrl: resolvedActiveDiagramUrl || IMG_ENGINE_EXPLODED,
      diagramCaption: activeAssembly.diagramCaption || undefined,
      rows: visibleBom.map((row) => ({
        pos: row.pos,
        partNumber: row.partNumber,
        description: row.description,
        qty: row.qty,
        note: [
          row.supersession && row.supersession !== '-' ? `Repl: ${row.supersession}` : '',
          row.note || '',
        ]
          .filter(Boolean)
          .join(' · '),
      })),
    };
    triggerPortalPrint(doc, () => setPrintPreviewDoc(doc));
  };

  // Search results across ALL groups when globalQuery is non-empty
  const crossGroupMatches = useMemo(() => {
    const q = globalQuery.trim().toLowerCase();
    if (!q) return [];
    const matches: Array<{ groupCode: string; groupTitle: string; assembly: PartAssembly }> = [];
    for (const grp of activeMainGroups) {
      const sec = sectionsMap[`parts_${grp.code}`];
      if (!sec) continue;
      for (const asm of sec.items) {
        const matchesVehicle = matchesVehicleAndVin({
          vehicleIds: asm.vehicleIds,
          includeVins: asm.includeVins,
          excludeVins: asm.excludeVins,
          selectedVehicleId,
          activeVin,
        });
        if (!matchesVehicle) continue;
        if (
          asm.title.toLowerCase().includes(q) ||
          asm.subgroupCode.toLowerCase().includes(q) ||
          asm.bom.some(
            (b) =>
              matchesVinFilter({
                includeVins: b.includeVins,
                excludeVins: b.excludeVins,
                activeVin,
              }) &&
              (b.partNumber.toLowerCase().includes(q) ||
                b.description.toLowerCase().includes(q))
          )
        ) {
          matches.push({ groupCode: grp.code, groupTitle: sec.groupTitle || grp.title, assembly: asm });
        }
      }
    }
    return matches;
  }, [activeMainGroups, sectionsMap, selectedVehicleId, activeVin, globalQuery]);

  const openCreateAssembly = () => {
    setEditingAssembly(null);
    setAsmSaveError(null);
    setAsmSubgroup(`${selectedGroupCode}-${String((currentSection?.items?.length || 0) + 1).padStart(2, '0')}`);
    setAsmTitle('');
    setAsmCaption('');
    setAsmDiagramUrl(IMG_ENGINE_EXPLODED);
    setAsmVehicleIds(selectedVehicleId !== 'all' ? [selectedVehicleId] : []);
    setAsmIncludeVins('');
    setAsmExcludeVins('');
    setAssemblyModalOpen(true);
  };

  const openEditAssembly = (asm: PartAssembly) => {
    setEditingAssembly(asm);
    setAsmSaveError(null);
    setAsmSubgroup(asm.subgroupCode);
    setAsmTitle(asm.title);
    setAsmCaption(asm.diagramCaption);
    setAsmDiagramUrl(asm.diagramUrl || IMG_ENGINE_EXPLODED);
    setAsmVehicleIds(asm.vehicleIds || []);
    setAsmIncludeVins(formatVinListInput(asm.includeVins));
    setAsmExcludeVins(formatVinListInput(asm.excludeVins));
    setAssemblyModalOpen(true);
  };

  const handleUploadDiagramFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingImg(true);
    setAsmSaveError(null);
    try {
      const compressed = await compressImageFileToDataUrl(file, {
        maxSvgDataUrlLength: 60_000_000,
        targetWebpChars: 750_000,
      });
      setAsmDiagramUrl(compressed);
    } catch (err) {
      setAsmSaveError(
        err instanceof Error ? err.message : 'Gagal memproses gambar atau SVG.'
      );
    } finally {
      setUploadingImg(false);
      e.target.value = '';
    }
  };

  const handleSaveAssembly = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!asmTitle.trim()) return;
    setSaving(true);
    setAsmSaveError(null);
    try {
      const existing = currentSection?.items || [];
      const incVins = parseVinListInput(asmIncludeVins);
      const excVins = parseVinListInput(asmExcludeVins);
      let next: PartAssembly[];
      if (editingAssembly) {
        next = existing.map((a) =>
          a.id === editingAssembly.id
            ? {
                ...a,
                subgroupCode: asmSubgroup.trim() || `${selectedGroupCode}-01`,
                title: asmTitle.trim(),
                diagramCaption: asmCaption.trim(),
                diagramUrl: asmDiagramUrl.trim() || IMG_ENGINE_EXPLODED,
                vehicleIds: asmVehicleIds,
                includeVins: incVins,
                excludeVins: excVins,
                updatedAtIso: new Date().toISOString(),
              }
            : a
        );
      } else {
        const created: PartAssembly = {
          id: `asm_${selectedGroupCode}_${Date.now()}`,
          subgroupCode: asmSubgroup.trim() || `${selectedGroupCode}-01`,
          title: asmTitle.trim(),
          vehicleIds: asmVehicleIds,
          includeVins: incVins,
          excludeVins: excVins,
          diagramUrl: asmDiagramUrl.trim() || IMG_ENGINE_EXPLODED,
          diagramCaption: asmCaption.trim(),
          hotspots: [],
          bom: [],
          updatedAtIso: new Date().toISOString(),
        };
        next = [...existing, created];
        setSelectedAssemblyId(created.id);
      }
      await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, next);
      setAssemblyModalOpen(false);
    } catch (err) {
      setAsmSaveError(
        err instanceof Error ? err.message : 'Gagal menyimpan rakitan. Periksa ukuran data.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAssembly = async (asmId: string) => {
    setSaving(true);
    try {
      const next = (currentSection?.items || []).filter((a) => a.id !== asmId);
      await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, next);
      setSelectedAssemblyId(null);
      setConfirmDeleteAsmId(null);
    } finally {
      setSaving(false);
    }
  };

  const openAddBom = () => {
    if (!activeAssembly) return;
    setEditingBom(null);
    setBomSaveError(null);
    setBomPos(String(activeAssembly.bom.length + 1));
    setBomPartNo('');
    setBomDesc('');
    setBomQty('1');
    setBomSup('-');
    setBomNote('');
    setBomIncludeVins('');
    setBomExcludeVins('');
    setBomModalOpen(true);
  };

  const openEditBom = (row: PartBomItem) => {
    setEditingBom(row);
    setBomSaveError(null);
    setBomPos(row.pos);
    setBomPartNo(row.partNumber);
    setBomDesc(row.description);
    setBomQty(row.qty);
    setBomSup(row.supersession || '-');
    setBomNote(row.note || '');
    setBomIncludeVins(formatVinListInput(row.includeVins));
    setBomExcludeVins(formatVinListInput(row.excludeVins));
    setBomModalOpen(true);
  };

  const handleSaveBom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAssembly || !bomPartNo.trim() || !bomDesc.trim()) return;
    setSaving(true);
    setBomSaveError(null);
    try {
      const incVins = parseVinListInput(bomIncludeVins);
      const excVins = parseVinListInput(bomExcludeVins);
      const nextBom: PartBomItem[] = sortBomRowsByPos(
        editingBom
          ? activeAssembly.bom.map((b) =>
              b.id === editingBom.id
                ? {
                    ...b,
                    pos: bomPos.trim() || '1',
                    partNumber: bomPartNo.trim(),
                    description: bomDesc.trim(),
                    qty: bomQty.trim() || '1',
                    supersession: bomSup.trim() || '-',
                    note: bomNote.trim(),
                    includeVins: incVins,
                    excludeVins: excVins,
                  }
                : b
            )
          : [
              ...activeAssembly.bom,
              {
                id: `bom_${Date.now()}`,
                pos: bomPos.trim() || String(activeAssembly.bom.length + 1),
                partNumber: bomPartNo.trim(),
                description: bomDesc.trim(),
                qty: bomQty.trim() || '1',
                supersession: bomSup.trim() || '-',
                note: bomNote.trim(),
                includeVins: incVins,
                excludeVins: excVins,
              },
            ]
      );

      const nextAssemblies = (currentSection?.items || []).map((a) =>
        a.id === activeAssembly.id
          ? { ...a, bom: nextBom, updatedAtIso: new Date().toISOString() }
          : a
      );
      await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, nextAssemblies);
      setBomModalOpen(false);
    } catch (err) {
      setBomSaveError(
        err instanceof Error ? err.message : 'Gagal menyimpan baris suku cadang.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteBom = async (bomId: string) => {
    if (!activeAssembly) return;
    setSaving(true);
    setPinSaveError(null);
    try {
      const nextBom = sortBomRowsByPos(activeAssembly.bom.filter((b) => b.id !== bomId));
      const nextAssemblies = (currentSection?.items || []).map((a) =>
        a.id === activeAssembly.id
          ? { ...a, bom: nextBom, updatedAtIso: new Date().toISOString() }
          : a
      );
      await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, nextAssemblies);
    } catch (err) {
      setPinSaveError(
        err instanceof Error ? err.message : 'Gagal menghapus baris suku cadang.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDiagramClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (wasRecentlyPinching()) return;
    if (!canEdit || !placingPinPos || !activeAssembly) return;
    const targetEl = diagramImgRef.current || e.currentTarget;
    const rect = targetEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const rawX = ((e.clientX - rect.left) / rect.width) * 100;
    const rawY = ((e.clientY - rect.top) / rect.height) * 100;
    const xPercent = Math.round(Math.max(0, Math.min(100, rawX)) * 10) / 10;
    const yPercent = Math.round(Math.max(0, Math.min(100, rawY)) * 10) / 10;

    const existingHotspots =
      pinPlacementMode === 'add_duplicate'
        ? activeAssembly.hotspots || []
        : (activeAssembly.hotspots || []).filter((h) => h.pos !== placingPinPos);
    const updatedHotspots: PartCalloutHotspot[] = [
      ...existingHotspots,
      {
        pos: placingPinPos,
        xPercent,
        yPercent,
        sizePercent: Math.round(pinPlacementSizePct * 100) / 100,
      },
    ];

    const nextAssemblies = (currentSection?.items || []).map((a) =>
      a.id === activeAssembly.id
        ? {
            ...a,
            pinStyle: pinPlacementStyle,
            hotspots: updatedHotspots,
            updatedAtIso: new Date().toISOString(),
          }
        : a
    );
    setPlacingPinPos(null);
    setPinSaveError(null);
    try {
      await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, nextAssemblies);
    } catch (err) {
      setPinSaveError(
        err instanceof Error ? err.message : 'Gagal menyimpan posisi pin callout.'
      );
    }
  };

  const handleApplyPinSettings = async (nextSizePct: number, nextStyle: 'solid' | 'ring') => {
    if (!canEdit || !activeAssembly) return;
    setSaving(true);
    setPinSaveError(null);
    try {
      const roundedPct = Math.round(Math.max(0.8, Math.min(5.0, nextSizePct)) * 100) / 100;
      const updatedHotspots = (activeAssembly.hotspots || []).map((h) => ({
        ...h,
        sizePercent: roundedPct,
      }));
      const nextAssemblies = (currentSection?.items || []).map((a) =>
        a.id === activeAssembly.id
          ? {
              ...a,
              pinStyle: nextStyle,
              hotspots: updatedHotspots,
              updatedAtIso: new Date().toISOString(),
            }
          : a
      );
      await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, nextAssemblies);
      setPinSizeToolbarOpen(false);
    } catch (err) {
      setPinSaveError(
        err instanceof Error ? err.message : 'Gagal memperbarui ukuran pin callout.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveHotspot = async (pos: string, spotIdx?: number | null) => {
    if (!canEdit || !activeAssembly) return;
    setSaving(true);
    setPinSaveError(null);
    try {
      const currentHotspots = activeAssembly.hotspots || [];
      const updatedHotspots =
        typeof spotIdx === 'number' && spotIdx >= 0
          ? currentHotspots.filter((_, idx) => idx !== spotIdx)
          : currentHotspots.filter((h) => h.pos !== pos);
      const nextAssemblies = (currentSection?.items || []).map((a) =>
        a.id === activeAssembly.id
          ? { ...a, hotspots: updatedHotspots, updatedAtIso: new Date().toISOString() }
          : a
      );
      await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, nextAssemblies);
      if (highlightedPos === pos) {
        const remainingForPos = updatedHotspots.some((h) => h.pos === pos);
        setHighlightedSpotIdx(null);
        if (!remainingForPos) {
          setHighlightedPos(null);
        }
      }
    } catch (err) {
      setPinSaveError(
        err instanceof Error ? err.message : 'Gagal menghapus pin callout.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveGroupTitle = async () => {
    const cleanTitle = groupTitleDraft.trim().slice(0, 80);
    if (!cleanTitle) return;
    setSaving(true);
    setPinSaveError(null);
    try {
      await onSaveGroupAssemblies(
        selectedGroupCode,
        cleanTitle,
        currentSection?.items || []
      );
      if (onSaveMainGroups) {
        const nextGroups = activeMainGroups.map((g) =>
          g.code === selectedGroupCode ? { ...g, title: cleanTitle } : g
        );
        await onSaveMainGroups(nextGroups);
      }
      setEditingGroupTitle(false);
    } catch (err) {
      setPinSaveError(
        err instanceof Error ? err.message : 'Gagal menyimpan nama grup.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTechInfo = async () => {
    if (!activeAssembly) return;
    setSaving(true);
    setPinSaveError(null);
    try {
      const nextAssemblies = (currentSection?.items || []).map((a) =>
        a.id === activeAssembly.id
          ? {
              ...a,
              diagramCaption: techInfoDraft.trim(),
              updatedAtIso: new Date().toISOString(),
            }
          : a
      );
      await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, nextAssemblies);
      setEditingTechInfo(false);
    } catch (err) {
      setPinSaveError(
        err instanceof Error ? err.message : 'Gagal menyimpan catatan teknis.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <ScaniaMultiShell
        selectedGroupCode={selectedGroupCode}
        onSelectGroupCode={(code) => {
          onSelectGroupCode(code);
          setSelectedAssemblyId(null);
          setHighlightedPos(null);
          setPlacingPinPos(null);
          setConfirmDeleteAsmId(null);
          setEditingTechInfo(false);
        }}
        mainGroups={activeMainGroups}
        onSaveMainGroups={onSaveMainGroups}
        treeOpen={treeOpen}
        onToggleTree={setTreeOpen}
        countsByGroup={countsByGroup}
        groupTitlesOverride={groupTitlesOverride}
        subgroups={assemblies.map((a) => ({
          id: a.id,
          code: a.subgroupCode,
          title: a.title,
        }))}
        activeSubgroupId={activeAssembly?.id || null}
        onSelectSubgroup={(id) => {
          setSelectedAssemblyId(id);
          setHighlightedPos(null);
          setPlacingPinPos(null);
          setConfirmDeleteAsmId(null);
          setEditingTechInfo(false);
        }}
        canEdit={canEdit}
        onAddSubgroup={openCreateAssembly}
        addButtonLabel={`Tambah Sub-Menu Grup ${selectedGroupCode}`}
        extraHeaderActions={
          <button
            type="button"
            onClick={() => {
              setPdfFocusMode('full');
              setPdfExtractOpen(true);
            }}
            title="Ekstrak & crop gambar diagram + tabel BOM dari file PDF Partbook"
            className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-[#041E42] text-[11px] font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileText className="w-3 h-3" />
            <span>Ekstrak PDF</span>
          </button>
        }
        breadcrumb={
          <>
            <span className="text-slate-600 font-medium">Spare parts</span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />

            {editingGroupTitle ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={groupTitleDraft}
                  onChange={(e) => setGroupTitleDraft(e.target.value)}
                  className="border border-slate-300 rounded px-2 py-0.5 text-xs font-semibold text-slate-900 focus:outline-none focus:border-[#041E42]"
                />
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveGroupTitle}
                  className="px-2 py-0.5 bg-[#041E42] text-white text-[11px] font-semibold rounded cursor-pointer"
                >
                  Simpan
                </button>
                <button
                  type="button"
                  onClick={() => setEditingGroupTitle(false)}
                  className="px-2 py-0.5 border border-slate-300 text-[11px] rounded cursor-pointer"
                >
                  Batal
                </button>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setTreeOpen(true)}
                  className="font-semibold text-[#0070D2] hover:underline cursor-pointer"
                >
                  {selectedGroupCode} {currentGroupTitle}
                </button>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      setGroupTitleDraft(currentGroupTitle);
                      setEditingGroupTitle(true);
                    }}
                    title="Ubah Nama Grup"
                    className="p-0.5 text-slate-400 hover:text-[#041E42] rounded cursor-pointer"
                  >
                    <Edit3 className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}

            {activeAssembly && (
              <>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <button
                  type="button"
                  onClick={() => setTreeOpen(true)}
                  className="font-mono text-[#0070D2] hover:underline font-medium cursor-pointer"
                >
                  {activeAssembly.subgroupCode}
                </button>
                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                <span className="text-slate-500 truncate max-w-[280px]">
                  {activeAssembly.title}
                </span>
              </>
            )}
          </>
        }
        topBanner={
          globalQuery.trim() && crossGroupMatches.length > 0 ? (
            <div>
              <p className="text-xs font-semibold text-slate-700 mb-2">
                Hasil Pencarian Katalog Lintas Grup ({crossGroupMatches.length} rakitan ditemukan)
              </p>
              <div className="flex flex-wrap gap-2">
                {crossGroupMatches.slice(0, 8).map((m) => (
                  <button
                    key={`${m.groupCode}_${m.assembly.id}`}
                    type="button"
                    onClick={() => {
                      onSelectGroupCode(m.groupCode);
                      setSelectedAssemblyId(m.assembly.id);
                      setTreeOpen(false);
                    }}
                    className="text-left px-3 py-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-xs transition-colors cursor-pointer"
                  >
                    <span className="font-mono font-semibold text-[#D6001C] mr-1.5">
                      [{m.groupCode}]
                    </span>
                    <span className="font-medium text-slate-800">{m.assembly.title}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : undefined
        }
      >

        {/* Empty State for Group */}
        {!activeAssembly ? (
          <div className="p-10 text-center flex-1 flex flex-col items-center justify-center">
            <Layers className="w-10 h-10 text-slate-300 mx-auto" />
            <h3 className="mt-3 text-base font-bold text-slate-900">
              Belum Ada Data Rakitan pada Grup {selectedGroupCode}
            </h3>
            <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
              {canEdit
                ? 'Tambahkan diagram exploded view dan tabel nomor suku cadang (BOM) untuk grup ini agar langsung tersedia bagi seluruh Viewer.'
                : 'Editor belum mengisi daftar rakitan untuk grup ini atau tidak ada item yang cocok dengan filter pencarian.'}
            </p>
            {canEdit && (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setPdfFocusMode('full');
                    setPdfExtractOpen(true);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-[#041E42] text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  <FileText className="w-4 h-4" />
                  Ekstrak dari PDF Partbook
                </button>
                <button
                  type="button"
                  onClick={openCreateAssembly}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-[#041E42] hover:bg-[#0A2D5E] text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Buat Rakitan Pertama di Grup {selectedGroupCode}
                </button>
              </div>
            )}
          </div>
        ) : (
          /* Compact Scania Multi Edge-to-Edge Split View (Independent Diagram + Independent Scrollable BOM) */
          <div className="flex-1 min-h-0 grid grid-cols-1 grid-rows-[minmax(180px,38%)_minmax(0,1fr)] md:landscape:grid-cols-12 md:landscape:grid-rows-none lg:grid-cols-12 lg:grid-rows-none overflow-hidden bg-white print-stack print-expand">
            {/* Exploded Diagram Pane (Left) */}
            <div className="md:landscape:col-span-6 lg:col-span-6 xl:col-span-5 h-full border-b md:landscape:border-b-0 md:landscape:border-r lg:border-b-0 lg:border-r border-slate-200 flex flex-col min-h-0 overflow-hidden bg-white print-expand">
              <div className="px-3 py-1.5 border-b border-slate-100 flex items-center justify-between gap-2 shrink-0 no-print">
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={zoomIn}
                    title="Perbesar (+)"
                    className="p-1 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    <ZoomIn className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={zoomOut}
                    title="Perkecil (-)"
                    className="p-1 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    <ZoomOut className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={resetZoom}
                    title="Reset Zoom"
                    className="p-1 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono text-[11px] text-slate-500 px-1 tabular-nums">
                    {Math.round(zoom * 100)}%
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0 no-print">
                  <button
                    type="button"
                    onClick={handlePrintDiagram}
                    title="Cetak Diagram & Daftar Part"
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-white border border-slate-300 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Cetak</span>
                  </button>

                  {canEdit && (
                    <>
                      {(activeAssembly.hotspots || []).length > 0 && (
                        <button
                          type="button"
                          onClick={() => setPinSizeToolbarOpen((v) => !v)}
                          title="Sesuaikan ukuran & tampilan pin callout pada gambar"
                          className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border rounded cursor-pointer ${
                            pinSizeToolbarOpen
                              ? 'bg-[#041E42] border-[#041E42] text-white'
                              : 'bg-white border-slate-300 hover:bg-slate-100 text-slate-700'
                          }`}
                        >
                          <Crosshair className="w-3 h-3" />
                          <span>Ukuran Pin</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditAssembly(activeAssembly)}
                        title="Edit Rakitan & Gambar Diagram"
                        className="ml-1 inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-white border border-slate-300 rounded hover:bg-slate-100 text-slate-700 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Edit</span>
                      </button>
                      {confirmDeleteAsmId === activeAssembly.id ? (
                        <div className="flex items-center gap-1 text-[11px]">
                          <button
                            type="button"
                            onClick={() => handleDeleteAssembly(activeAssembly.id)}
                            className="px-2 py-0.5 bg-red-600 text-white rounded font-semibold cursor-pointer"
                          >
                            Hapus
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteAsmId(null)}
                            className="px-2 py-0.5 border border-slate-300 bg-white rounded font-semibold cursor-pointer"
                          >
                            Batal
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteAsmId(activeAssembly.id)}
                          title="Hapus Rakitan"
                          className="p-1 rounded text-red-600 hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {pinSaveError && (
                <div className="px-3 py-1.5 bg-red-50 border-b border-red-200 text-xs text-red-700 shrink-0">
                  {pinSaveError}
                </div>
              )}

              {pinSizeToolbarOpen && canEdit && !placingPinPos && (
                <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-[11px] flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-700">Ukuran Pin:</span>
                    <input
                      type="range"
                      min={0.8}
                      max={5.0}
                      step={0.1}
                      value={pinPlacementSizePct}
                      onChange={(e) => setPinPlacementSizePct(Number(e.target.value))}
                      className="w-24 accent-[#041E42] cursor-pointer"
                    />
                    <span className="font-mono tabular-nums text-slate-800 font-semibold">
                      {pinPlacementSizePct.toFixed(1)}%
                      {diagramBaseWidth > 0
                        ? ` (~${Math.max(6, Math.round((diagramBaseWidth * pinPlacementSizePct) / 100))}px)`
                        : ''}
                    </span>
                    <div className="flex items-center gap-0.5 bg-white p-0.5 rounded border border-slate-300">
                      <button
                        type="button"
                        onClick={() => setPinPlacementStyle('solid')}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                          pinPlacementStyle === 'solid'
                            ? 'bg-[#041E42] text-white'
                            : 'text-slate-600'
                        }`}
                      >
                        Padat
                      </button>
                      <button
                        type="button"
                        onClick={() => setPinPlacementStyle('ring')}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                          pinPlacementStyle === 'ring'
                            ? 'bg-[#041E42] text-white'
                            : 'text-slate-600'
                        }`}
                      >
                        Transparan
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {highlightedPos &&
                      (() => {
                        const matchingForPos = (activeAssembly.hotspots || []).filter(
                          (h) => h.pos === highlightedPos
                        );
                        if (matchingForPos.length === 0) return null;
                        return (
                          <>
                            {highlightedSpotIdx !== null && matchingForPos.length > 1 && (
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => handleRemoveHotspot(highlightedPos, highlightedSpotIdx)}
                                className="px-2 py-0.5 border border-red-200 bg-white text-red-600 hover:bg-red-50 rounded font-semibold cursor-pointer"
                              >
                                Hapus Pin Terpilih
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => handleRemoveHotspot(highlightedPos)}
                              className="px-2 py-0.5 border border-red-200 bg-white text-red-600 hover:bg-red-50 rounded font-semibold cursor-pointer"
                            >
                              {matchingForPos.length > 1
                                ? `Hapus Semua Pin ${highlightedPos}`
                                : `Hapus Pin ${highlightedPos}`}
                            </button>
                          </>
                        );
                      })()}
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleApplyPinSettings(pinPlacementSizePct, pinPlacementStyle)}
                      className="px-2.5 py-0.5 bg-[#041E42] hover:bg-[#0A2D5E] text-white rounded font-semibold cursor-pointer"
                    >
                      {saving ? 'Menyimpan...' : 'Terapkan ke Semua Pin'}
                    </button>
                  </div>
                </div>
              )}

              {placingPinPos && (() => {
                const existingCount = (activeAssembly.hotspots || []).filter(
                  (h) => h.pos === placingPinPos
                ).length;
                return (
                <div className="px-3 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 space-y-1.5 shrink-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Klik angka pada gambar untuk pasang pin <strong className="font-mono">Po. {placingPinPos}</strong>
                      {existingCount > 0 && (
                        <span className="ml-1.5 text-[11px] text-amber-800">
                          (sudah ada {existingCount} pin)
                        </span>
                      )}
                      .
                    </span>
                    <div className="flex items-center gap-2">
                      {existingCount > 0 && (
                        <div className="flex items-center gap-0.5 bg-white p-0.5 rounded border border-amber-300 text-[10px]">
                          <button
                            type="button"
                            onClick={() => setPinPlacementMode('add_duplicate')}
                            className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${
                              pinPlacementMode === 'add_duplicate'
                                ? 'bg-[#041E42] text-white'
                                : 'text-slate-600'
                            }`}
                          >
                            Tambah Pin Kembar
                          </button>
                          <button
                            type="button"
                            onClick={() => setPinPlacementMode('replace')}
                            className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${
                              pinPlacementMode === 'replace'
                                ? 'bg-[#041E42] text-white'
                                : 'text-slate-600'
                            }`}
                          >
                            Ganti Pin Lama
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => setPlacingPinPos(null)}
                        className="underline font-semibold cursor-pointer"
                      >
                        Batal
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">Ukuran Pin:</span>
                      <input
                        type="range"
                        min={0.8}
                        max={5.0}
                        step={0.1}
                        value={pinPlacementSizePct}
                        onChange={(e) => setPinPlacementSizePct(Number(e.target.value))}
                        className="w-24 accent-[#041E42] cursor-pointer"
                      />
                      <span className="font-mono tabular-nums font-semibold">
                        {diagramBaseWidth > 0
                          ? `~${Math.max(6, Math.round((diagramBaseWidth * pinPlacementSizePct) / 100))}px`
                          : `${pinPlacementSizePct.toFixed(1)}%`}
                      </span>
                      {(() => {
                        const previewPx =
                          diagramBaseWidth > 0
                            ? Math.max(6, (diagramBaseWidth * pinPlacementSizePct) / 100)
                            : 10;
                        return (
                          <span
                            style={{
                              height: `${previewPx}px`,
                              minWidth: `${previewPx}px`,
                              paddingLeft: placingPinPos.length > 1 ? `${Math.max(1.5, previewPx * 0.2)}px` : '0px',
                              paddingRight: placingPinPos.length > 1 ? `${Math.max(1.5, previewPx * 0.2)}px` : '0px',
                              fontSize: `${Math.max(5, previewPx * 0.72)}px`,
                              lineHeight: 1,
                              borderWidth: `${Math.max(0.75, Math.min(1.5, previewPx * 0.08))}px`,
                            }}
                            title="Contoh ukuran pin 1:1 pada gambar"
                            className={`inline-flex items-center justify-center rounded-full font-mono font-bold ${
                              pinPlacementStyle === 'ring'
                                ? 'bg-[#0070D2]/15 text-[#041E42] border-[#0070D2]'
                                : 'bg-[#041E42] text-white border-white shadow-sm'
                            }`}
                          >
                            {placingPinPos}
                          </span>
                        );
                      })()}
                    </div>
                    <div className="flex items-center gap-0.5 bg-white p-0.5 rounded border border-amber-300">
                      <button
                        type="button"
                        onClick={() => setPinPlacementStyle('solid')}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                          pinPlacementStyle === 'solid'
                            ? 'bg-[#041E42] text-white'
                            : 'text-slate-600'
                        }`}
                      >
                        Padat
                      </button>
                      <button
                        type="button"
                        onClick={() => setPinPlacementStyle('ring')}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer ${
                          pinPlacementStyle === 'ring'
                            ? 'bg-[#041E42] text-white'
                            : 'text-slate-600'
                        }`}
                      >
                        Transparan
                      </button>
                    </div>
                  </div>
                </div>
                );
              })()}

              <div
                ref={diagramScrollRef}
                style={{ touchAction: 'pan-x pan-y' }}
                className="flex-1 min-h-0 overflow-auto overscroll-contain [-webkit-overflow-scrolling:touch] p-2 bg-white select-none print-expand"
              >
                <div
                  style={
                    zoom !== 1 && diagramBaseSize
                      ? {
                          width: `${diagramBaseSize.width * zoom}px`,
                          height: `${diagramBaseSize.height * zoom}px`,
                        }
                      : undefined
                  }
                  className={`relative mx-auto ${
                    zoom !== 1 && diagramBaseSize ? '' : 'w-fit max-w-full'
                  }`}
                >
                  <div
                    onClick={handleDiagramClick}
                    style={
                      zoom !== 1 && diagramBaseSize
                        ? isPinching
                          ? {
                              width: `${diagramBaseSize.width}px`,
                              height: `${diagramBaseSize.height}px`,
                              transform: `scale(${zoom})`,
                              transformOrigin: '0 0',
                            }
                          : {
                              width: `${diagramBaseSize.width * zoom}px`,
                              height: `${diagramBaseSize.height * zoom}px`,
                            }
                        : undefined
                    }
                    className={`relative ${
                      zoom !== 1 && diagramBaseSize ? '' : 'inline-block max-w-full'
                    } ${placingPinPos ? 'cursor-crosshair' : ''}`}
                  >
                    <img
                      ref={diagramImgRef}
                      src={resolvedActiveDiagramUrl || IMG_ENGINE_EXPLODED}
                      alt={activeAssembly.title}
                      referrerPolicy="no-referrer"
                      draggable={false}
                      onLoad={(e) => {
                        if (zoomRef.current !== 1 && diagramBaseSizeRef.current !== null) return;
                        const w = e.currentTarget.clientWidth;
                        const h = e.currentTarget.clientHeight;
                        if (w > 0 && h > 0) {
                          setDiagramBaseSize({ width: w, height: h });
                        }
                      }}
                      className={
                        zoom !== 1 && diagramBaseSize
                          ? 'w-full h-full block border border-slate-100 bg-white object-contain select-none print-diagram-img'
                          : 'max-h-[55vh] md:landscape:max-h-[calc(100dvh-185px)] lg:max-h-[calc(100dvh-195px)] w-auto max-w-full block border border-slate-100 bg-white object-contain select-none print-diagram-img'
                      }
                    />

                    {(activeAssembly.hotspots || []).map((spot, idx) => {
                      const posMatched =
                        highlightedPos !== null &&
                        normalizeBomPosKey(highlightedPos) === normalizeBomPosKey(spot.pos);
                      const isActive =
                        posMatched &&
                        (highlightedSpotIdx === null || highlightedSpotIdx === idx);
                      const isExactSpotActive = posMatched && highlightedSpotIdx === idx;
                      const activePinStyle = pinSizeToolbarOpen
                        ? pinPlacementStyle
                        : activeAssembly.pinStyle === 'ring'
                        ? 'ring'
                        : 'solid';
                      const effectiveSizePct = pinSizeToolbarOpen
                        ? pinPlacementSizePct
                        : spot.sizePercent ?? 1.8;
                      const pinRefWidth =
                        !isPinching && zoom !== 1 && diagramBaseSize
                          ? diagramBaseSize.width * zoom
                          : diagramBaseWidth;
                      const pinPx =
                        pinRefWidth > 0
                          ? Math.max(6, (pinRefWidth * effectiveSizePct) / 100)
                          : 10;
                      const fontPx = Math.max(5, pinPx * 0.72);
                      const isRing = activePinStyle === 'ring';

                      return (
                        <button
                          key={`${spot.pos}_${idx}_${spot.xPercent}_${spot.yPercent}`}
                          type="button"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            if (wasRecentlyPinching()) return;
                            if (isExactSpotActive) {
                              setHighlightedPos(null);
                              setHighlightedSpotIdx(null);
                            } else {
                              setHighlightedPos(spot.pos);
                              setHighlightedSpotIdx(idx);
                            }
                          }}
                          title={`Po. ${spot.pos}`}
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
                          className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full font-mono font-bold flex items-center justify-center transition-transform cursor-pointer ${
                            isActive
                              ? 'bg-[#0070D2] text-white border-white scale-125 z-10 shadow-sm'
                              : isRing
                              ? 'bg-[#0070D2]/10 text-transparent border-[#0070D2] hover:bg-[#0070D2] hover:text-white hover:scale-110'
                              : 'bg-[#041E42]/90 text-white border-white shadow-sm hover:scale-110'
                          }`}
                        >
                          {spot.pos}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>

            {/* Compact Right BOM Table Pane (Part Number List) */}
            <div className="md:landscape:col-span-6 lg:col-span-6 xl:col-span-7 h-full flex flex-col min-h-0 overflow-hidden bg-white print-expand">
              <div className="px-3.5 py-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <h2 className="text-sm font-bold text-[#041E42] truncate">
                    <span className="font-mono mr-1.5">{activeAssembly.subgroupCode}</span>
                    <span>{activeAssembly.title}</span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => setTechInfoOpen((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#FACC15] hover:bg-[#EAB308] text-slate-950 rounded text-[11px] font-bold shrink-0 cursor-pointer no-print"
                  >
                    {techInfoOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                    <span>Technical information</span>
                  </button>
                </div>

                {canEdit && (
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0 no-print">
                    <button
                      type="button"
                      onClick={() => {
                        setPdfFocusMode('bom_only');
                        setPdfExtractOpen(true);
                      }}
                      title="Ekstrak tulisan & tabel Part Number langsung dari file PDF Partbook"
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-sky-50 border border-sky-200 hover:bg-sky-100 text-[#041E42] text-[11px] font-semibold rounded transition-colors cursor-pointer"
                    >
                      <FileText className="w-3 h-3" />
                      <span>Ekstrak PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBomImportOpen(true)}
                      title="Impor banyak baris Part Number dari file CSV / Excel"
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-[11px] font-semibold rounded transition-colors cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3 h-3" />
                      <span>Impor CSV</span>
                    </button>
                    <button
                      type="button"
                      onClick={openAddBom}
                      className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#041E42] hover:bg-[#0A2D5E] text-white text-[11px] font-semibold rounded transition-colors cursor-pointer"
                    >
                      <PackagePlus className="w-3 h-3" />
                      <span>Tambah Part</span>
                    </button>
                  </div>
                )}
              </div>

              {techInfoOpen && (
                <div className="px-3.5 py-2.5 border-b border-amber-200 bg-amber-50/70 text-xs text-slate-800 shrink-0">
                  {editingTechInfo && canEdit ? (
                    <div className="space-y-2">
                      <textarea
                        rows={3}
                        value={techInfoDraft}
                        onChange={(e) => setTechInfoDraft(e.target.value)}
                        placeholder="Masukkan Technical Information (torsi pengencangan, catatan penggantian, celah/toleransi, nomor seri berlaku, dll.)..."
                        className="w-full border border-amber-300 bg-white rounded-md px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[#041E42]"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingTechInfo(false)}
                          className="px-2.5 py-1 border border-slate-300 bg-white rounded text-[11px] font-semibold text-slate-700 cursor-pointer"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={handleSaveTechInfo}
                          className="px-3 py-1 bg-[#041E42] hover:bg-[#0A2D5E] text-white rounded text-[11px] font-semibold cursor-pointer"
                        >
                          {saving ? 'Menyimpan...' : 'Simpan Technical Info'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-3">
                      <p className="whitespace-pre-line leading-relaxed text-slate-800">
                        {activeAssembly.diagramCaption ||
                          'Belum ada catatan Technical Information untuk sub-rakitan ini.'}
                      </p>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => {
                            setTechInfoDraft(activeAssembly.diagramCaption || '');
                            setEditingTechInfo(true);
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-white border border-amber-300 hover:bg-amber-100 rounded text-[11px] font-semibold text-slate-800 shrink-0 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>
                            {activeAssembly.diagramCaption ? 'Edit Info' : 'Tambah Info'}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {totalEmptyBomCount > 0 && canEdit && (
                <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 no-print">
                  <span>
                    {hiddenEmptyBomCount > 0
                      ? `${hiddenEmptyBomCount} baris part kosong disembunyikan.`
                      : `Menampilkan ${totalEmptyBomCount} baris part kosong.`}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowEmptyBomRows((v) => !v)}
                      className="text-[#0070D2] hover:underline font-semibold cursor-pointer"
                    >
                      {showEmptyBomRows ? 'Sembunyikan' : 'Tampilkan'}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={async () => {
                        if (!activeAssembly) return;
                        setSaving(true);
                        try {
                          const nextBom = sortBomRowsByPos(
                            activeAssembly.bom.filter((b) => !isEmptyBomRow(b))
                          );
                          const nextAssemblies = (currentSection?.items || []).map((a) =>
                            a.id === activeAssembly.id
                              ? { ...a, bom: nextBom, updatedAtIso: new Date().toISOString() }
                              : a
                          );
                          await onSaveGroupAssemblies(
                            selectedGroupCode,
                            currentGroupTitle,
                            nextAssemblies
                          );
                          setShowEmptyBomRows(false);
                        } finally {
                          setSaving(false);
                        }
                      }}
                      className="text-red-600 hover:underline font-semibold cursor-pointer"
                    >
                      Hapus Kosong
                    </button>
                  </div>
                </div>
              )}

              <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto overscroll-contain [-webkit-overflow-scrolling:touch] print-expand">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-100">
                    <tr className="border-b border-slate-200 text-slate-700 font-bold">
                      <th className="py-1.5 px-2.5 w-14 whitespace-nowrap">Po.</th>
                      <th className="py-1.5 px-2.5">Part nu.</th>
                      <th className="py-1.5 px-2.5">Designation</th>
                      <th className="py-1.5 px-2.5 text-right w-12 whitespace-nowrap">A</th>
                      <th className="py-1.5 px-2.5">Additional infor. / Repl.</th>
                      {(canUsePickList || canEdit) && <th className="py-1.5 px-2.5 text-right no-print">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleBom.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                          {activeAssembly.bom.length === 0
                            ? 'Belum ada baris suku cadang di rakitan ini.'
                            : `Tidak ada baris suku cadang yang berlaku untuk VIN ${activeVin}.`}
                        </td>
                      </tr>
                    ) : (
                      visibleBom.map((row) => {
                        const isHighlighted =
                          highlightedPos !== null &&
                          normalizeBomPosKey(highlightedPos) === normalizeBomPosKey(row.pos);
                        const justAdded = addedFeedbackId === row.id;
                        return (
                          <tr
                            key={row.id}
                            data-bom-pos={row.pos}
                            onClick={() => {
                              setHighlightedPos(row.pos);
                              setHighlightedSpotIdx(null);
                            }}
                            className={`transition-colors cursor-pointer ${
                              isHighlighted
                                ? 'bg-sky-50 ring-1 ring-inset ring-[#0070D2]'
                                : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="py-1.5 px-2.5 font-mono font-semibold text-[#041E42] tabular-nums">
                              {row.pos}
                            </td>
                            <td className="py-1.5 px-2.5 font-mono font-semibold text-slate-900 whitespace-nowrap tabular-nums">
                              {row.partNumber.trim() ? (
                                row.partNumber
                              ) : (
                                <span className="text-slate-400 font-normal italic">-</span>
                              )}
                            </td>
                            <td className="py-1.5 px-2.5 text-slate-800 font-medium">
                              {row.description.trim() ? (
                                row.description
                              ) : (
                                <span className="text-slate-400 italic font-normal text-[11px]">
                                  (Menunggu impor BOM)
                                </span>
                              )}
                            </td>
                            <td className="py-1.5 px-2.5 text-right font-mono text-slate-700 tabular-nums">
                              {row.qty}
                            </td>
                            <td className="py-1.5 px-2.5 text-slate-500 max-w-[180px]">
                              {row.supersession && row.supersession !== '-' && (() => {
                                const cleanRepl = row.supersession
                                  .replace(/^(?:repl\.?:?|->)\s*/i, '')
                                  .trim();
                                const searchToken = cleanRepl.split(/[\s,;]+/)[0] || cleanRepl;
                                return (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const localMatch = visibleBom.find(
                                        (b) =>
                                          b.partNumber.trim().toLowerCase() ===
                                          searchToken.toLowerCase()
                                      );
                                      if (localMatch) {
                                        setHighlightedPos(localMatch.pos);
                                        setHighlightedSpotIdx(null);
                                        const rowEl = document.querySelector(
                                          `[data-bom-pos="${localMatch.pos.replace(/"/g, '\\"')}"]`
                                        );
                                        rowEl?.scrollIntoView({
                                          behavior: 'smooth',
                                          block: 'center',
                                        });
                                      }
                                      onSearchPartNumber?.(searchToken);
                                    }}
                                    title={`Cari part pengganti ${searchToken} di katalog`}
                                    className="font-mono text-[11px] text-[#D6001C] hover:underline font-semibold text-left cursor-pointer"
                                  >
                                    Repl: {row.supersession}
                                  </button>
                                );
                              })()}
                              {row.note && <div className="truncate" title={row.note}>{row.note}</div>}
                              {row.includeVins && row.includeVins.length > 0 && (
                                <div className="font-mono text-[10px] text-[#0070D2] truncate">
                                  Khusus VIN: {row.includeVins.join(', ')}
                                </div>
                              )}
                              {row.excludeVins && row.excludeVins.length > 0 && (
                                <div className="font-mono text-[10px] text-amber-700 truncate">
                                  Kecuali VIN: {row.excludeVins.join(', ')}
                                </div>
                              )}
                            </td>
                            {(canUsePickList || canEdit) && (
                              <td
                                className="py-1.5 px-2.5 text-right whitespace-nowrap no-print"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <div className="inline-flex items-center gap-1">
                                  {canUsePickList && (row.partNumber.trim() || row.description.trim()) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onAddToPickList(row, selectedGroupCode, activeAssembly.title);
                                        setAddedFeedbackId(row.id);
                                        setTimeout(() => setAddedFeedbackId(null), 1200);
                                      }}
                                      title="Tambah ke Pick List"
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                                        justAdded
                                          ? 'bg-emerald-600 text-white'
                                          : 'bg-slate-100 hover:bg-[#041E42] hover:text-white text-slate-700'
                                      }`}
                                    >
                                      {justAdded ? (
                                        <Check className="w-3 h-3" />
                                      ) : (
                                        <ShoppingCart className="w-3 h-3" />
                                      )}
                                      <span>{justAdded ? 'Masuk' : 'Pick'}</span>
                                    </button>
                                  )}

                                  {canEdit && (
                                    <>
                                      {(() => {
                                        const pinCount = (activeAssembly.hotspots || []).filter(
                                          (h) => h.pos === row.pos
                                        ).length;
                                        return (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setPinPlacementMode(
                                                pinCount > 0 ? 'add_duplicate' : 'replace'
                                              );
                                              setPlacingPinPos(row.pos);
                                            }}
                                            title={
                                              pinCount > 0
                                                ? `Tambah Pin Kembar atau ganti pin Po. ${row.pos} (${pinCount} pin terpasang)`
                                                : 'Pasang Pin Callout di Diagram'
                                            }
                                            className={`p-1 rounded hover:text-[#041E42] hover:bg-slate-100 cursor-pointer ${
                                              pinCount > 0 ? 'text-[#0070D2]' : 'text-slate-500'
                                            }`}
                                          >
                                            <Crosshair className="w-3.5 h-3.5" />
                                          </button>
                                        );
                                      })()}
                                      <button
                                        type="button"
                                        onClick={() => openEditBom(row)}
                                        title="Edit Part"
                                        className="p-1 rounded text-slate-500 hover:text-[#041E42] hover:bg-slate-100 cursor-pointer"
                                      >
                                        <Edit3 className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteBom(row.id)}
                                        title="Hapus Part"
                                        className="p-1 rounded text-red-500 hover:bg-red-50 cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </ScaniaMultiShell>

      {/* Modal: Create/Edit Assembly */}
      {assemblyModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto shadow-lg">
            <h3 className="text-base font-bold text-slate-900">
              {editingAssembly ? 'Edit Rakitan & Diagram' : `Tambah Rakitan di Grup ${selectedGroupCode}`}
            </h3>
            <form onSubmit={handleSaveAssembly} className="mt-4 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Kode Subgrup</label>
                  <input
                    type="text"
                    required
                    value={asmSubgroup}
                    onChange={(e) => setAsmSubgroup(e.target.value)}
                    placeholder="01-10"
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Nama Rakitan</label>
                  <input
                    type="text"
                    required
                    value={asmTitle}
                    onChange={(e) => setAsmTitle(e.target.value)}
                    placeholder="Contoh: Cylinder Head & Valve Mechanism"
                    className="w-full border border-slate-300 rounded-md px-3 py-2"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Gambar Diagram Exploded View
                </label>
                <div className="flex flex-wrap gap-2 mb-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-md font-semibold text-slate-700 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>{uploadingImg ? 'Memproses...' : 'Unggah Gambar / SVG'}</span>
                    <input
                      type="file"
                      accept="image/*,.svg"
                      onChange={handleUploadDiagramFile}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setAssemblyModalOpen(false);
                      setPdfFocusMode('full');
                      setPdfExtractOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-sky-50 border border-sky-200 hover:bg-sky-100 rounded-md font-semibold text-[#041E42] cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Ekstrak &amp; Crop dari PDF</span>
                  </button>
                  <select
                    onChange={(e) => {
                      if (e.target.value) setAsmDiagramUrl(e.target.value);
                    }}
                    value=""
                    className="border border-slate-300 rounded-md px-2.5 py-1.5 bg-white text-slate-700"
                  >
                    <option value="">Pilih Preset Diagram CAD...</option>
                    {BUILTIN_DIAGRAM_PRESETS.map((p) => (
                      <option key={p.url} value={p.url}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={asmDiagramUrl}
                    onChange={(e) => setAsmDiagramUrl(e.target.value)}
                    placeholder="URL gambar eksternal (disarankan untuk gambar banyak) atau hasil unggahan"
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono text-[11px]"
                  />
                </div>
                {(() => {
                  const usedBytes = estimateSectionPayloadBytes(currentSection?.items || []);
                  const usedKb = Math.round(usedBytes / 1024);
                  const limitMb = Math.round(LOCAL_SECTION_SAFE_BYTE_LIMIT / (1024 * 1024));
                  const pct = Math.min(100, Math.round((usedBytes / LOCAL_SECTION_SAFE_BYTE_LIMIT) * 100));
                  return (
                    <div className="mt-2 p-2 rounded bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                      <div className="flex items-center justify-between font-medium">
                        <span>Penyimpanan Lokal Grup {selectedGroupCode} (Maks {limitMb} MB):</span>
                        <span className={`font-mono font-semibold tabular-nums ${pct >= 80 ? 'text-red-600' : 'text-slate-800'}`}>
                          {usedKb >= 1024 ? `${(usedKb / 1024).toFixed(2)} MB` : `${usedKb} KB`} / {limitMb} MB ({pct}%)
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all ${pct >= 80 ? 'bg-red-600' : 'bg-[#041E42]'}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <p className="mt-1 text-[10px] text-slate-500">
                        Data &amp; gambar disimpan offline langsung di memori iPad (IndexedDB). Semua gambar unggahan otomatis dikonversi ke Vektor SVG dan dimuat hemat RAM per halaman.
                      </p>
                    </div>
                  );
                })()}
              </div>

              {asmSaveError && (
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {asmSaveError}
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Technical Information (Catatan Teknis Sub-Rakitan)
                </label>
                <textarea
                  rows={3}
                  value={asmCaption}
                  onChange={(e) => setAsmCaption(e.target.value)}
                  placeholder="Catatan teknis, torsi, atau instruksi khusus untuk tombol Technical information..."
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Berlaku untuk Model Kendaraan (kosongkan = Semua Model)
                </label>
                <div className="flex flex-wrap gap-2">
                  {vehicles.map((v) => {
                    const checked = asmVehicleIds.includes(v.id);
                    return (
                      <label
                        key={v.id}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border cursor-pointer ${
                          checked
                            ? 'bg-[#041E42] text-white border-[#041E42]'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setAsmVehicleIds((prev) =>
                              prev.includes(v.id)
                                ? prev.filter((id) => id !== v.id)
                                : [...prev, v.id]
                            )
                          }
                          className="hidden"
                        />
                        <span>{v.modelSeries}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <VinScopeInputs
                vehicles={vehicles}
                selectedVehicleIds={asmVehicleIds}
                includeVinsText={asmIncludeVins}
                excludeVinsText={asmExcludeVins}
                onChangeIncludeVinsText={setAsmIncludeVins}
                onChangeExcludeVinsText={setAsmExcludeVins}
              />

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAssemblyModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold text-slate-700 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-[#041E42] hover:bg-[#0A2D5E] text-white rounded-md font-semibold cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Rakitan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Create/Edit BOM Item */}
      {bomModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 shadow-lg">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-slate-900">
                {editingBom ? 'Edit Baris Suku Cadang' : 'Tambah Baris Suku Cadang'}
              </h3>
              {!editingBom && (
                <button
                  type="button"
                  onClick={() => {
                    setBomModalOpen(false);
                    setPdfFocusMode('bom_only');
                    setPdfExtractOpen(true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-sky-50 border border-sky-200 hover:bg-sky-100 rounded-md text-[11px] font-semibold text-[#041E42] cursor-pointer whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Ekstrak dari PDF</span>
                </button>
              )}
            </div>
            <form onSubmit={handleSaveBom} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Pos</label>
                  <input
                    type="text"
                    required
                    value={bomPos}
                    onChange={(e) => setBomPos(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Part Number</label>
                  <input
                    type="text"
                    required
                    value={bomPartNo}
                    onChange={(e) => setBomPartNo(e.target.value)}
                    placeholder="Contoh: 2418932"
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Deskripsi Komponen</label>
                <input
                  type="text"
                  required
                  value={bomDesc}
                  onChange={(e) => setBomDesc(e.target.value)}
                  placeholder="Contoh: Turbocharger Assembly VGT"
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Qty</label>
                  <input
                    type="text"
                    required
                    value={bomQty}
                    onChange={(e) => setBomQty(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Supersession / Pengganti</label>
                  <input
                    type="text"
                    value={bomSup}
                    onChange={(e) => setBomSup(e.target.value)}
                    className="w-full border border-slate-300 rounded-md px-3 py-2 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Catatan Teknis</label>
                <input
                  type="text"
                  value={bomNote}
                  onChange={(e) => setBomNote(e.target.value)}
                  placeholder="Contoh: Wajib ganti gasket baru"
                  className="w-full border border-slate-300 rounded-md px-3 py-2"
                />
              </div>

              <VinScopeInputs
                vehicles={vehicles}
                selectedVehicleIds={activeAssembly?.vehicleIds || (selectedVehicleId !== 'all' ? [selectedVehicleId] : [])}
                includeVinsText={bomIncludeVins}
                excludeVinsText={bomExcludeVins}
                onChangeIncludeVinsText={setBomIncludeVins}
                onChangeExcludeVinsText={setBomExcludeVins}
              />

              {bomSaveError && (
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
                  {bomSaveError}
                </div>
              )}

              <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setBomModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md font-semibold text-slate-700 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-[#041E42] hover:bg-[#0A2D5E] text-white rounded-md font-semibold cursor-pointer"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Part'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <CsvImportModal
        open={bomImportOpen}
        title={`Impor CSV BOM — ${activeAssembly?.subgroupCode || ''} ${activeAssembly?.title || ''}`}
        description="Masukkan banyak baris suku cadang sekaligus dari file CSV atau hasil copy-paste Excel."
        columnsHint="Pos, Part Number, Nama Part, Qty, Replacement, Catatan"
        headerTokens={['part', 'pos', 'designation', 'nama']}
        sampleFilename={`template-bom-${activeAssembly?.subgroupCode || 'parts'}.csv`}
        sampleCsv={
          'Pos,Part Number,Nama Part,Qty,Replacement,Catatan\n' +
          '1,2418932,Cylinder Head Gasket Set,1,-,Ganti setiap overhaul\n' +
          '2,1849394,Flange Screw M14x46,8,1805517,Torsi 90 Nm + 90 deg'
        }
        existingCount={activeAssembly?.bom.length || 0}
        onClose={() => setBomImportOpen(false)}
        onImport={async (rows, mode) => {
          if (!activeAssembly) return;
          const baseIdx = mode === 'append' ? activeAssembly.bom.length : 0;
          const imported: PartBomItem[] = rows
            .map((cols, idx) => {
              const partNumber = (cols[1] || '').trim();
              const description = (cols[2] || '').trim();
              if (!partNumber && !description) return null;
              return {
                id: `bom_${Date.now()}_${idx}`,
                pos: (cols[0] || String(baseIdx + idx + 1)).trim(),
                partNumber: partNumber || '-',
                description: description || '-',
                qty: (cols[3] || '1').trim(),
                supersession: (cols[4] || '-').trim() || '-',
                note: (cols[5] || '').trim(),
              };
            })
            .filter((x): x is PartBomItem => x !== null);

          if (imported.length === 0) {
            throw new Error('Pastikan kolom ke-2 (Part Number) atau ke-3 (Nama Part) terisi.');
          }

          const nextBom = mergeBomRowsSmart(activeAssembly.bom, imported, mode);
          const nextAssemblies = (currentSection?.items || []).map((a) =>
            a.id === activeAssembly.id
              ? { ...a, bom: nextBom, updatedAtIso: new Date().toISOString() }
              : a
          );
          await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, nextAssemblies);
        }}
      />

      <PdfPartbookExtractorModal
        open={pdfExtractOpen}
        initialFocusMode={pdfFocusMode}
        selectedGroupCode={selectedGroupCode}
        selectedGroupTitle={currentGroupTitle}
        existingAssemblies={currentSection?.items || []}
        activeAssembly={activeAssembly}
        vehicles={vehicles}
        selectedVehicleId={selectedVehicleId}
        onClose={() => setPdfExtractOpen(false)}
        onSaveExtracted={async ({
          targetMode,
          bomMergeMode,
          preserveDiagram,
          subgroupCode,
          title,
          diagramCaption,
          diagramUrl,
          vehicleIds: targetVehicleIds,
          bomItems,
          hotspots,
          pinStyle,
        }) => {
          const existing = currentSection?.items || [];
          let nextAssemblies: PartAssembly[];

          if (targetMode === 'update_active' && activeAssembly) {
            nextAssemblies = existing.map((a) => {
              if (a.id !== activeAssembly.id) return a;
              const nextBom =
                bomMergeMode === 'diagram_only'
                  ? a.bom
                  : mergeBomRowsSmart(a.bom, bomItems, bomMergeMode === 'append' ? 'append' : 'replace');

              if (preserveDiagram) {
                return {
                  ...a,
                  bom: nextBom,
                  updatedAtIso: new Date().toISOString(),
                };
              }

              let nextHotspots = a.hotspots || [];
              if (hotspots.length > 0) {
                nextHotspots =
                  bomMergeMode === 'append'
                    ? mergeHotspotsPreserveTwins(a.hotspots || [], hotspots)
                    : hotspots;
              }

              return {
                ...a,
                subgroupCode,
                title,
                diagramCaption: diagramCaption || a.diagramCaption,
                diagramUrl,
                vehicleIds: targetVehicleIds,
                pinStyle: hotspots.length > 0 ? pinStyle : a.pinStyle,
                hotspots: nextHotspots,
                bom: nextBom,
                updatedAtIso: new Date().toISOString(),
              };
            });
            setSelectedAssemblyId(activeAssembly.id);
          } else {
            const created: PartAssembly = {
              id: `asm_${selectedGroupCode}_${Date.now()}`,
              subgroupCode,
              title,
              vehicleIds: targetVehicleIds,
              diagramUrl,
              diagramCaption,
              pinStyle,
              hotspots,
              bom: sortBomRowsByPos(bomItems),
              updatedAtIso: new Date().toISOString(),
            };
            nextAssemblies = [...existing, created];
            setSelectedAssemblyId(created.id);
          }

          await onSaveGroupAssemblies(selectedGroupCode, currentGroupTitle, nextAssemblies);
        }}
      />

      <PrintPreviewModal doc={printPreviewDoc} onClose={() => setPrintPreviewDoc(null)} />
    </>
  );
};

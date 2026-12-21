import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Edit3,
  FileText,
  FolderTree,
  Minus,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { SCANIA_MAIN_GROUPS } from '../data/scaniaStructure';
import { MainGroupDef } from '../types';

export interface SubgroupNavItem {
  id: string;
  code: string;
  title: string;
  /** Optional parent sub-group code (e.g. "18-75") for nested tree display. */
  parentCode?: string;
  /** Optional parent sub-group title (e.g. "Air conditioning"). */
  parentTitle?: string;
}

type SubgroupTreeNode =
  | {
      kind: 'leaf';
      key: string;
      item: SubgroupNavItem;
    }
  | {
      kind: 'group';
      key: string;
      code: string;
      title: string;
      items: SubgroupNavItem[];
    };

function deriveAutoParentCode(code: string): string | null {
  const clean = (code || '').trim();
  if (!clean) return null;
  // Match 4-segment codes like "WM-18-75-01" -> "WM-18-75"
  const fourSeg = clean.match(/^([A-Za-z]+[-_][0-9]+[-_][0-9]+)[-_./\s]+[A-Za-z0-9]+$/);
  if (fourSeg) return fourSeg[1];
  // Match numeric subgroup children like "18-75-01" -> "18-75", "18-75.1" -> "18-75", "18-75 A" -> "18-75"
  const numericSub = clean.match(/^([0-9]+[-_][0-9]+)[-_./\s]+[A-Za-z0-9]+$/);
  if (numericSub) return numericSub[1];
  return null;
}

function buildSubgroupTree(items: SubgroupNavItem[]): SubgroupTreeNode[] {
  if (items.length === 0) return [];

  // Count occurrences of exact codes and auto-derived parent prefixes
  const exactCodeCounts = new Map<string, number>();
  const autoParentCounts = new Map<string, number>();
  for (const item of items) {
    const codeKey = item.code.trim().toUpperCase();
    if (codeKey) {
      exactCodeCounts.set(codeKey, (exactCodeCounts.get(codeKey) || 0) + 1);
    }
    if (!item.parentCode && !item.parentTitle) {
      const autoParent = deriveAutoParentCode(item.code);
      if (autoParent) {
        const key = autoParent.toUpperCase();
        autoParentCounts.set(key, (autoParentCounts.get(key) || 0) + 1);
      }
    }
  }

  const nodes: SubgroupTreeNode[] = [];
  const groupMap = new Map<string, Extract<SubgroupTreeNode, { kind: 'group' }>>();

  for (const item of items) {
    const explicitCode = (item.parentCode || '').trim();
    const explicitTitle = (item.parentTitle || '').trim();

    let groupKey: string | null = null;
    let groupCode = '';
    let groupTitle = '';

    if (explicitCode || explicitTitle) {
      groupCode = explicitCode;
      groupTitle = explicitTitle;
      groupKey = `explicit:${(explicitCode || explicitTitle).toUpperCase()}`;
    } else {
      const autoParent = deriveAutoParentCode(item.code);
      if (autoParent && (autoParentCounts.get(autoParent.toUpperCase()) || 0) >= 2) {
        groupCode = autoParent;
        groupKey = `auto:${autoParent.toUpperCase()}`;
      } else {
        const exactUpper = item.code.trim().toUpperCase();
        if (exactUpper && (exactCodeCounts.get(exactUpper) || 0) >= 2) {
          groupCode = item.code.trim();
          groupKey = `exact:${exactUpper}`;
        }
      }
    }

    if (groupKey) {
      let existing = groupMap.get(groupKey);
      if (!existing) {
        existing = {
          kind: 'group',
          key: groupKey,
          code: groupCode,
          title: groupTitle,
          items: [],
        };
        groupMap.set(groupKey, existing);
        nodes.push(existing);
      } else if (!existing.title && groupTitle) {
        existing.title = groupTitle;
      }
      existing.items.push(item);
    } else {
      nodes.push({
        kind: 'leaf',
        key: `leaf:${item.id}`,
        item,
      });
    }
  }

  return nodes;
}

interface ScaniaMultiShellProps {
  selectedGroupCode: string;
  onSelectGroupCode: (code: string) => void;
  mainGroups?: MainGroupDef[];
  onSaveMainGroups?: (nextGroups: MainGroupDef[]) => Promise<void>;
  treeOpen: boolean;
  onToggleTree: (open: boolean) => void;
  countsByGroup: Record<string, number>;
  groupTitlesOverride?: Record<string, string>;
  subgroups: SubgroupNavItem[];
  activeSubgroupId: string | null;
  onSelectSubgroup: (id: string) => void;
  canEdit: boolean;
  onAddSubgroup?: () => void;
  addButtonLabel?: string;
  extraHeaderActions?: React.ReactNode;
  breadcrumb: React.ReactNode;
  topBanner?: React.ReactNode;
  children: React.ReactNode;
}

function suggestNextGroupCode(groups: MainGroupDef[]): string {
  const existing = new Set(groups.map((g) => g.code.trim().toUpperCase()));
  for (let n = 21; n <= 99; n += 1) {
    const candidate = String(n).padStart(2, '0');
    if (!existing.has(candidate)) return candidate;
  }
  for (let n = 1; n <= 99; n += 1) {
    const candidate = String(n).padStart(2, '0');
    if (!existing.has(candidate)) return candidate;
  }
  return `G${groups.length + 1}`;
}

export const ScaniaMultiShell: React.FC<ScaniaMultiShellProps> = ({
  selectedGroupCode,
  onSelectGroupCode,
  mainGroups,
  onSaveMainGroups,
  treeOpen,
  onToggleTree,
  countsByGroup,
  groupTitlesOverride,
  subgroups,
  activeSubgroupId,
  onSelectSubgroup,
  canEdit,
  onAddSubgroup,
  addButtonLabel = 'Tambah',
  extraHeaderActions,
  breadcrumb,
  topBanner,
  children,
}) => {
  const groups = useMemo(
    () => (mainGroups && mainGroups.length > 0 ? mainGroups : SCANIA_MAIN_GROUPS),
    [mainGroups]
  );

  const currentGroupDef =
    groups.find((g) => g.code === selectedGroupCode) || groups[0] || SCANIA_MAIN_GROUPS[1];
  const currentTitle = groupTitlesOverride?.[selectedGroupCode] || currentGroupDef.title;

  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupModalMode, setGroupModalMode] = useState<'add' | 'remove'>('add');
  const [newCode, setNewCode] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newSubtitle, setNewSubtitle] = useState('');
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editTitleDraft, setEditTitleDraft] = useState('');
  const [editSubtitleDraft, setEditSubtitleDraft] = useState('');
  const [confirmRemoveCode, setConfirmRemoveCode] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [savingGroups, setSavingGroups] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);

  const canManageGroups = Boolean(canEdit && onSaveMainGroups);

  const [treePinned, setTreePinned] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('portal_ss9_subgroup_pinned') === '1';
    } catch {
      return false;
    }
  });
  const activeSubgroupBtnRef = useRef<HTMLButtonElement | null>(null);
  const [treeQuery, setTreeQuery] = useState('');
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<string[]>([]);

  const effectiveActiveId = useMemo(() => {
    if (activeSubgroupId && subgroups.some((s) => s.id === activeSubgroupId)) {
      return activeSubgroupId;
    }
    return subgroups[0]?.id || null;
  }, [subgroups, activeSubgroupId]);

  const filteredSubgroupsForTree = useMemo(() => {
    const q = treeQuery.trim().toLowerCase();
    if (!q) return subgroups;
    return subgroups.filter(
      (s) =>
        s.code.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        (s.parentCode || '').toLowerCase().includes(q) ||
        (s.parentTitle || '').toLowerCase().includes(q)
    );
  }, [subgroups, treeQuery]);

  const treeNodes = useMemo(
    () => buildSubgroupTree(filteredSubgroupsForTree),
    [filteredSubgroupsForTree]
  );

  // Clear tree filter when switching main group
  useEffect(() => {
    setTreeQuery('');
  }, [selectedGroupCode]);

  // Auto-expand the parent folder containing the currently active item
  useEffect(() => {
    if (!effectiveActiveId) return;
    const owner = treeNodes.find(
      (n) => n.kind === 'group' && n.items.some((it) => it.id === effectiveActiveId)
    );
    if (owner) {
      setExpandedGroupKeys((prev) => (prev.includes(owner.key) ? prev : [...prev, owner.key]));
    }
  }, [effectiveActiveId, treeNodes]);

  const toggleGroupExpand = (key: string) => {
    setExpandedGroupKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const activeSubgroupIdx = useMemo(() => {
    if (!effectiveActiveId) return -1;
    return subgroups.findIndex((s) => s.id === effectiveActiveId);
  }, [subgroups, effectiveActiveId]);

  const prevSubgroup = activeSubgroupIdx > 0 ? subgroups[activeSubgroupIdx - 1] : null;
  const nextSubgroup =
    activeSubgroupIdx >= 0 && activeSubgroupIdx < subgroups.length - 1
      ? subgroups[activeSubgroupIdx + 1]
      : null;

  const togglePinTree = () => {
    setTreePinned((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('portal_ss9_subgroup_pinned', next ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
      if (next && !treeOpen) {
        onToggleTree(true);
      }
      return next;
    });
  };

  useEffect(() => {
    if ((treeOpen || treePinned) && activeSubgroupBtnRef.current) {
      activeSubgroupBtnRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [effectiveActiveId, treeOpen, treePinned]);

  const renderTreeNodes = (closeOnSelect: boolean) => {
    if (subgroups.length === 0) {
      return (
        <p className="py-8 px-3 text-xs text-slate-500 text-center">
          Belum ada sub-menu pada grup {selectedGroupCode}.
        </p>
      );
    }

    if (treeNodes.length === 0) {
      return (
        <p className="py-6 px-3 text-xs text-slate-500 text-center">
          Tidak ada sub-menu yang cocok dengan &ldquo;{treeQuery.trim()}&rdquo;.
        </p>
      );
    }

    const isSearching = Boolean(treeQuery.trim());

    return (
      <div className="relative pl-3 space-y-1">
        {/* Outer vertical tree trunk line */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 bottom-3 w-[1.5px] bg-slate-400/80"
        />

        {treeNodes.map((node) => {
          if (node.kind === 'leaf') {
            const sg = node.item;
            const isActive = sg.id === effectiveActiveId;
            return (
              <div key={node.key} className="relative">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute -left-3 top-1/2 -translate-y-px w-3 h-[1.5px] bg-slate-400/80"
                />
                <button
                  ref={isActive ? activeSubgroupBtnRef : undefined}
                  type="button"
                  onClick={() => {
                    onSelectSubgroup(sg.id);
                    if (closeOnSelect) {
                      onToggleTree(false);
                    }
                  }}
                  className={`w-full text-left px-2.5 py-2 rounded-[2px] border flex items-start gap-2.5 text-[12px] leading-snug transition-colors duration-150 cursor-pointer ${
                    isActive
                      ? 'bg-[#AEB9C8] border-[#96A4B6] text-[#041E42] font-bold'
                      : 'bg-white border-slate-200 text-[#005EA8] hover:bg-[#F3F7FB] hover:border-[#BFD4E8]'
                  }`}
                >
                  <span className="font-mono shrink-0 tabular-nums text-[11.5px] pt-px">
                    {sg.code}
                  </span>
                  <span className="min-w-0 break-words">{sg.title}</span>
                </button>
              </div>
            );
          }

          const hasActiveChild = node.items.some((it) => it.id === effectiveActiveId);
          const isExpanded = isSearching || expandedGroupKeys.includes(node.key);
          const fallbackTitle = node.title || `${node.items.length} dokumen`;

          return (
            <div key={node.key} className="relative">
              {/* Outer horizontal connector tick into Level-1 group row */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -left-3 top-[17px] w-3 h-[1.5px] bg-slate-400/80"
              />
              <button
                type="button"
                aria-expanded={isExpanded}
                onClick={() => toggleGroupExpand(node.key)}
                className={`w-full text-left px-2.5 py-2 rounded-[2px] border flex items-start justify-between gap-2 text-[12px] leading-snug transition-colors duration-150 cursor-pointer ${
                  isExpanded || hasActiveChild
                    ? 'bg-[#AEB9C8] border-[#96A4B6] text-[#041E42] font-bold'
                    : 'bg-white border-slate-200 text-[#005EA8] hover:bg-[#F3F7FB] hover:border-[#BFD4E8]'
                }`}
              >
                <span className="flex items-start gap-2.5 min-w-0">
                  {node.code && (
                    <span className="font-mono shrink-0 tabular-nums text-[11.5px] pt-px">
                      {node.code}
                    </span>
                  )}
                  <span className="min-w-0 break-words">{fallbackTitle}</span>
                </span>
                <span className="flex items-center gap-1 shrink-0 pt-0.5">
                  <span
                    className={`text-[10.5px] tabular-nums font-medium ${
                      isExpanded || hasActiveChild ? 'text-[#041E42]/80' : 'text-slate-400'
                    }`}
                  >
                    {node.items.length}
                  </span>
                  {isExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  )}
                </span>
              </button>

              {/* Nested Level-2 child document branch */}
              {isExpanded && (
                <div className="relative ml-2.5 pl-3 pt-1 pb-0.5 space-y-1">
                  {/* Inner vertical connector trunk line */}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute left-0 top-0 bottom-3.5 w-[1.5px] bg-slate-400/80"
                  />
                  {node.items.map((child) => {
                    const isChildActive = child.id === effectiveActiveId;
                    return (
                      <div key={child.id} className="relative">
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute -left-3 top-1/2 -translate-y-px w-3 h-[1.5px] bg-slate-400/80"
                        />
                        <button
                          ref={isChildActive ? activeSubgroupBtnRef : undefined}
                          type="button"
                          onClick={() => {
                            onSelectSubgroup(child.id);
                            if (closeOnSelect) {
                              onToggleTree(false);
                            }
                          }}
                          className={`w-full text-left px-2.5 py-2 rounded-[2px] border flex items-start gap-2 text-[12px] leading-snug transition-colors duration-150 cursor-pointer ${
                            isChildActive
                              ? 'bg-[#EAF2FA] border-[#6FA3D2] text-[#041E42] font-semibold'
                              : 'bg-white border-slate-200 text-[#005EA8] hover:bg-[#F3F7FB] hover:border-[#BFD4E8]'
                          }`}
                        >
                          <FileText
                            className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                              isChildActive ? 'text-[#041E42]' : 'text-[#0070D2]'
                            }`}
                          />
                          <span className="min-w-0 break-words">{child.title}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  useEffect(() => {
    if (subgroups.length <= 1 || groupModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName || '';
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable ||
        document.querySelector('.fixed.inset-0')
      ) {
        return;
      }
      if (e.key === 'ArrowLeft' && prevSubgroup) {
        e.preventDefault();
        onSelectSubgroup(prevSubgroup.id);
      } else if (e.key === 'ArrowRight' && nextSubgroup) {
        e.preventDefault();
        onSelectSubgroup(nextSubgroup.id);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [subgroups.length, groupModalOpen, prevSubgroup, nextSubgroup, onSelectSubgroup]);

  const openGroupManager = (mode: 'add' | 'remove') => {
    setGroupModalMode(mode);
    setNewCode(suggestNextGroupCode(groups));
    setNewTitle('');
    setNewSubtitle('');
    setEditingCode(null);
    setConfirmRemoveCode(mode === 'remove' ? currentGroupDef.code : null);
    setConfirmReset(false);
    setGroupError(null);
    setGroupModalOpen(true);
  };

  const persistGroups = async (nextGroups: MainGroupDef[]) => {
    if (!onSaveMainGroups) return;
    setSavingGroups(true);
    setGroupError(null);
    try {
      await onSaveMainGroups(nextGroups);
      if (!nextGroups.some((g) => g.code === selectedGroupCode) && nextGroups[0]) {
        onSelectGroupCode(nextGroups[0].code);
      }
    } catch (err) {
      setGroupError(
        err instanceof Error ? err.message : 'Gagal menyimpan perubahan daftar sub-menu.'
      );
    } finally {
      setSavingGroups(false);
    }
  };

  const handleAddMainGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = newCode
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 8);
    const cleanTitle = newTitle.trim().slice(0, 80);
    const cleanSub = newSubtitle.trim().slice(0, 140);
    if (!cleanCode) {
      setGroupError('Kode sub-menu wajib diisi (huruf/angka, mis. 21).');
      return;
    }
    if (!cleanTitle) {
      setGroupError('Nama sub-menu wajib diisi (mis. Hydraulic System).');
      return;
    }
    if (groups.some((g) => g.code.toUpperCase() === cleanCode)) {
      setGroupError(`Kode "${cleanCode}" sudah ada pada daftar sub-menu.`);
      return;
    }
    if (groups.length >= 60) {
      setGroupError('Maksimal 60 sub-menu grup utama tercapai.');
      return;
    }

    const nextGroups: MainGroupDef[] = [
      ...groups,
      {
        code: cleanCode,
        title: cleanTitle,
        subtitle: cleanSub || `Komponen & dokumentasi ${cleanTitle}`,
      },
    ];
    await persistGroups(nextGroups);
    onSelectGroupCode(cleanCode);
    setNewCode(suggestNextGroupCode(nextGroups));
    setNewTitle('');
    setNewSubtitle('');
  };

  const handleRemoveMainGroup = async (codeToRemove: string) => {
    if (groups.length <= 1) {
      setGroupError('Minimal harus tersisa 1 sub-menu grup utama.');
      return;
    }
    const nextGroups = groups.filter((g) => g.code !== codeToRemove);
    await persistGroups(nextGroups);
    setConfirmRemoveCode(null);
  };

  const handleMoveMainGroup = async (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= groups.length) return;
    const copy = [...groups];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    await persistGroups(copy);
  };

  const handleSaveRenameGroup = async (code: string) => {
    const cleanTitle = editTitleDraft.trim().slice(0, 80);
    if (!cleanTitle) {
      setGroupError('Nama sub-menu tidak boleh kosong.');
      return;
    }
    const cleanSub = editSubtitleDraft.trim().slice(0, 140);
    const nextGroups = groups.map((g) =>
      g.code === code ? { ...g, title: cleanTitle, subtitle: cleanSub || g.subtitle } : g
    );
    await persistGroups(nextGroups);
    setEditingCode(null);
  };

  const handleResetDefaultGroups = async () => {
    await persistGroups([...SCANIA_MAIN_GROUPS]);
    setConfirmReset(false);
    setConfirmRemoveCode(null);
  };

  return (
    <div className="flex flex-col lg:flex-row flex-1 min-w-0 min-h-0 h-full bg-white overflow-hidden print-expand">
      {/* Mobile Compact Group Strip + Collapsible Tree */}
      <div className="lg:hidden border-b border-slate-200 no-print">
        <div className="px-3 py-2 bg-[#041E42] text-white flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onToggleTree(!treeOpen)}
            className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer min-w-0"
          >
            <FolderTree className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              Grup {selectedGroupCode}: {currentTitle}
            </span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            {subgroups.length > 1 && (
              <div className="inline-flex items-center rounded bg-white/10 border border-white/20 overflow-hidden">
                <button
                  type="button"
                  disabled={!prevSubgroup}
                  onClick={() => prevSubgroup && onSelectSubgroup(prevSubgroup.id)}
                  title="Gambar / Sub-Menu Sebelumnya"
                  aria-label="Sub-Menu Sebelumnya"
                  className="px-1.5 py-1 hover:bg-white/15 disabled:opacity-35 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="px-1.5 font-mono text-[10px] font-bold tabular-nums">
                  {activeSubgroupIdx + 1}/{subgroups.length}
                </span>
                <button
                  type="button"
                  disabled={!nextSubgroup}
                  onClick={() => nextSubgroup && onSelectSubgroup(nextSubgroup.id)}
                  title="Gambar / Sub-Menu Berikutnya"
                  aria-label="Sub-Menu Berikutnya"
                  className="px-1.5 py-1 hover:bg-white/15 disabled:opacity-35 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {canEdit && extraHeaderActions}
            {canEdit && onAddSubgroup && (
              <button
                type="button"
                onClick={onAddSubgroup}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#D6001C] text-white rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3 h-3" />
                <span>{addButtonLabel}</span>
              </button>
            )}
          </div>
        </div>

        {subgroups.length > 1 && (
          <div className="px-2 py-1 bg-white border-b border-slate-200 flex items-center gap-1.5">
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide shrink-0">
              Sub:
            </span>
            <select
              aria-label="Pilih cepat sub-menu atau gambar"
              value={effectiveActiveId || ''}
              onChange={(e) => onSelectSubgroup(e.target.value)}
              className="flex-1 min-w-0 border border-slate-300 rounded px-2 py-1 text-xs font-medium text-[#041E42] bg-slate-50"
            >
              {subgroups.map((sg, idx) => (
                <option key={sg.id} value={sg.id}>
                  {idx + 1}. {sg.code} — {sg.title}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex items-center gap-1 px-2 py-1.5 border-b border-slate-200 bg-slate-50">
          <div className="flex-1 min-w-0 flex overflow-x-auto gap-1">
            {groups.map((grp) => {
              const isSelected = grp.code === selectedGroupCode;
              const count = countsByGroup[grp.code] || 0;
              return (
                <button
                  key={grp.code}
                  type="button"
                  title={`${grp.code} - ${groupTitlesOverride?.[grp.code] || grp.title} (${count})`}
                  onClick={() => {
                    onSelectGroupCode(grp.code);
                    onToggleTree(true);
                  }}
                  className={`px-2 py-1 rounded text-xs font-mono shrink-0 cursor-pointer tabular-nums ${
                    isSelected
                      ? 'bg-[#041E42] text-white font-bold'
                      : 'bg-white border border-slate-200 text-slate-700'
                  }`}
                >
                  {grp.code}
                </button>
              );
            })}
          </div>
          {canManageGroups && (
            <div className="flex items-center gap-1 shrink-0 pl-1 border-l border-slate-200">
              <button
                type="button"
                onClick={() => openGroupManager('add')}
                title="Tambah Sub-Menu Grup (Engine, Transmisi, dll)"
                className="p-1.5 rounded bg-white border border-slate-300 text-[#041E42] hover:bg-slate-100 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => openGroupManager('remove')}
                disabled={groups.length <= 1}
                title="Kurangi / Hapus Sub-Menu Grup"
                className="p-1.5 rounded bg-white border border-slate-300 text-red-600 hover:bg-red-50 disabled:opacity-40 cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {treeOpen && (
          <div className="bg-white">
            <div className="px-3 py-2 bg-[#F8FAFC] border-b border-slate-200 flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#041E42] truncate">
                {selectedGroupCode} {currentTitle}
              </span>
              {canManageGroups && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => openGroupManager('add')}
                    title="Tambah Sub-Menu Grup"
                    className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-[#041E42] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openGroupManager('remove')}
                    disabled={groups.length <= 1}
                    title="Kurangi / Hapus Sub-Menu Grup"
                    className="p-1 rounded border border-slate-200 bg-white hover:bg-red-50 text-red-600 disabled:opacity-40 cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
            {subgroups.length >= 5 && (
              <div className="px-2.5 py-2 border-b border-slate-200 bg-white">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={treeQuery}
                    onChange={(e) => setTreeQuery(e.target.value)}
                    placeholder="Cari sub-menu atau dokumen..."
                    className="w-full pl-8 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded focus:outline-none focus:border-[#0070D2] focus:bg-white"
                  />
                  {treeQuery && (
                    <button
                      type="button"
                      onClick={() => setTreeQuery('')}
                      aria-label="Hapus filter"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="px-2.5 py-2 max-h-64 overflow-y-auto bg-[#F8FAFC]/60">
              {renderTreeNodes(true)}
            </div>
            <button
              type="button"
              onClick={() => onToggleTree(false)}
              className="w-full px-3.5 py-2.5 border-t border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-900 flex items-center gap-2 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Hide</span>
            </button>
          </div>
        )}
      </div>

      {/* Desktop Compact Scania Multi Group Strip */}
      <aside
        aria-label="Main Groups"
        className="hidden lg:flex w-[42px] shrink-0 bg-white border-r border-slate-200 flex-col justify-between h-full select-none no-print"
      >
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70">
          {groups.map((grp) => {
            const isSelected = grp.code === selectedGroupCode;
            const count = countsByGroup[grp.code] || 0;
            const grpTitle = groupTitlesOverride?.[grp.code] || grp.title;
            return (
              <button
                key={grp.code}
                type="button"
                title={`${grp.code} - ${grpTitle} (${count} item)`}
                onClick={() => {
                  if (isSelected) {
                    onToggleTree(!treeOpen);
                  } else {
                    onSelectGroupCode(grp.code);
                    onToggleTree(true);
                  }
                }}
                className={`w-full h-8 flex items-center justify-center relative text-[11.5px] font-sans tabular-nums transition-colors duration-150 cursor-pointer ${
                  isSelected
                    ? 'bg-[#AEB9C8] text-[#041E42] font-bold'
                    : 'bg-white text-slate-800 hover:bg-slate-100'
                }`}
              >
                <span className="truncate px-0.5">{grp.code}</span>
              </button>
            );
          })}
        </div>

        {canManageGroups && (
          <div className="border-t border-slate-200 divide-y divide-slate-200 shrink-0 bg-slate-50/70">
            <button
              type="button"
              onClick={() => openGroupManager('add')}
              title="Tambah Sub-Menu Grup (Engine, Transmisi, dll)"
              aria-label="Tambah Sub-Menu Grup"
              className="w-full h-8 flex items-center justify-center text-[#041E42] hover:bg-slate-200/70 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => openGroupManager('remove')}
              disabled={groups.length <= 1}
              title="Kurangi / Hapus Sub-Menu Grup"
              aria-label="Kurangi Sub-Menu Grup"
              className="w-full h-8 flex items-center justify-center text-red-600 hover:bg-red-50 disabled:opacity-35 cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => onToggleTree(!treeOpen)}
          title={treeOpen ? 'Sembunyikan Sub-Menu' : 'Tampilkan Sub-Menu'}
          className="h-9 border-t border-slate-200 flex items-center justify-center text-slate-800 hover:bg-slate-100 hover:text-[#041E42] shrink-0 cursor-pointer"
        >
          {treeOpen ? <ArrowLeft className="w-3.5 h-3.5" /> : <ArrowRight className="w-3.5 h-3.5" />}
        </button>
      </aside>

      {/* Right Column: Slim Breadcrumb + Relative Body (with Floating Overlay Subgroup Tree) */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col h-full overflow-hidden print-expand">
        {/* Compact Breadcrumb Bar + Quick Subgroup Prev/Next Switcher */}
        <div className="px-3.5 py-1.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0 no-print">
          <div className="min-w-0 flex items-center flex-wrap gap-1.5 text-xs">{breadcrumb}</div>
          <div className="flex items-center flex-wrap gap-1.5 shrink-0">
            {subgroups.length > 1 && (
              <div className="inline-flex items-center rounded border border-slate-300 bg-slate-50 overflow-hidden">
                <button
                  type="button"
                  disabled={!prevSubgroup}
                  onClick={() => prevSubgroup && onSelectSubgroup(prevSubgroup.id)}
                  title={
                    prevSubgroup
                      ? `Sebelumnya: ${prevSubgroup.code} ${prevSubgroup.title} (Alt + ←)`
                      : 'Sudah di item pertama'
                  }
                  aria-label="Sub-Menu Sebelumnya"
                  className="px-2 py-1 text-[#041E42] hover:bg-slate-200/75 disabled:opacity-35 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <select
                  aria-label="Pilih cepat sub-menu atau gambar"
                  value={effectiveActiveId || ''}
                  onChange={(e) => onSelectSubgroup(e.target.value)}
                  title="Lompat cepat ke gambar / sub-menu lain"
                  className="bg-white border-x border-slate-300 px-2 py-0.5 text-[11px] font-semibold text-[#041E42] max-w-[160px] sm:max-w-[230px] truncate cursor-pointer focus:outline-none"
                >
                  {subgroups.map((sg, idx) => (
                    <option key={sg.id} value={sg.id}>
                      ({idx + 1}/{subgroups.length}) {sg.code} — {sg.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!nextSubgroup}
                  onClick={() => nextSubgroup && onSelectSubgroup(nextSubgroup.id)}
                  title={
                    nextSubgroup
                      ? `Berikutnya: ${nextSubgroup.code} ${nextSubgroup.title} (Alt + →)`
                      : 'Sudah di item terakhir'
                  }
                  aria-label="Sub-Menu Berikutnya"
                  className="px-2 py-1 text-[#041E42] hover:bg-slate-200/75 disabled:opacity-35 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {(canEdit || canManageGroups) && (
              <>
                {canManageGroups && (
                  <div className="hidden sm:inline-flex items-center rounded border border-slate-200 bg-slate-50 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => openGroupManager('add')}
                      title="Tambah Sub-Menu Grup (Engine, Transmisi, dll)"
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#041E42] hover:bg-slate-200/70 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Grup</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openGroupManager('remove')}
                      disabled={groups.length <= 1}
                      title="Kurangi / Hapus Sub-Menu Grup"
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-red-600 border-l border-slate-200 hover:bg-red-50 disabled:opacity-40 cursor-pointer"
                    >
                      <Minus className="w-3 h-3" />
                      <span>Grup</span>
                    </button>
                  </div>
                )}
                {canEdit && extraHeaderActions}
                {canEdit && onAddSubgroup && (
                  <button
                    type="button"
                    onClick={onAddSubgroup}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#041E42] hover:bg-[#0A2D5E] text-white text-[11px] font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{addButtonLabel}</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {topBanner && (
          <div className="px-3.5 py-2 border-b border-slate-200 bg-slate-50 shrink-0">{topBanner}</div>
        )}

        {/* Content Viewport with Floating or Pinned Subgroup Tree Drawer */}
        <div className="relative flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden print-expand">
          {(treeOpen || treePinned) && (
            <aside
              aria-label={`Sub-menu ${currentTitle}`}
              className={`hidden lg:flex w-[280px] xl:w-[300px] border-r border-slate-200 bg-white flex-col justify-between no-print ${
                treePinned
                  ? 'lg:static lg:shrink-0'
                  : 'lg:absolute lg:left-0 lg:top-0 lg:bottom-0 lg:z-20 shadow-[4px_0_16px_rgba(15,23,42,0.08)]'
              }`}
            >
              <div className="flex-1 flex flex-col min-h-0">
                <div className="px-3 py-2 bg-[#F8FAFC] border-b border-slate-200 flex items-center justify-between gap-1.5 shrink-0">
                  <span className="text-xs font-bold text-[#041E42] truncate">
                    {selectedGroupCode} {currentTitle}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={togglePinTree}
                      title={
                        treePinned
                          ? 'Lepas sematan (panel otomatis tertutup setelah memilih)'
                          : 'Sematkan panel agar tetap terbuka saat berpindah dokumen'
                      }
                      aria-label={treePinned ? 'Lepas sematan panel' : 'Sematkan panel sub-menu'}
                      className={`p-1 rounded border cursor-pointer transition-colors ${
                        treePinned
                          ? 'bg-[#041E42] border-[#041E42] text-white'
                          : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-700'
                      }`}
                    >
                      {treePinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                    </button>
                    {canEdit && onAddSubgroup && (
                      <button
                        type="button"
                        onClick={onAddSubgroup}
                        title={addButtonLabel}
                        className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-[#041E42] cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {subgroups.length >= 5 && (
                  <div className="px-2.5 py-2 border-b border-slate-200 bg-white shrink-0">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={treeQuery}
                        onChange={(e) => setTreeQuery(e.target.value)}
                        placeholder="Cari sub-menu atau dokumen..."
                        className="w-full pl-8 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded focus:outline-none focus:border-[#0070D2] focus:bg-white"
                      />
                      {treeQuery && (
                        <button
                          type="button"
                          onClick={() => setTreeQuery('')}
                          aria-label="Hapus filter"
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="px-2.5 py-2 flex-1 overflow-y-auto bg-[#F8FAFC]/50">
                  {renderTreeNodes(!treePinned)}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (treePinned) {
                    setTreePinned(false);
                    try {
                      window.localStorage.setItem('portal_ss9_subgroup_pinned', '0');
                    } catch {
                      // ignore
                    }
                  }
                  onToggleTree(false);
                }}
                className="w-full px-3.5 py-2.5 border-t border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-900 flex items-center gap-2.5 shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Hide</span>
              </button>
            </aside>
          )}

          {/* Active Workspace Content */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-white print-expand">
            {children}
          </div>
        </div>
      </div>

      {/* Main Group Sub-Menu Add/Remove Manager Modal */}
      {groupModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-3 sm:p-4 no-print">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 bg-[#041E42] text-white flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold">
                  Kelola Sub-Menu Grup Utama (Engine, Transmisi, dll.)
                </h3>
                <p className="text-[11px] text-slate-300">
                  Tambah, ubah nama, urutkan, atau kurangi daftar sub-menu di sisi kiri portal.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setGroupModalOpen(false)}
                aria-label="Tutup pengelola sub-menu"
                className="p-1.5 rounded text-slate-200 hover:bg-white/10 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 text-xs flex-1 min-h-0">
              {groupError && (
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-red-700 font-medium">
                  {groupError}
                </div>
              )}

              {/* Add Sub-Menu Form */}
              <form
                onSubmit={handleAddMainGroup}
                className={`p-3.5 rounded-lg border space-y-2.5 ${
                  groupModalMode === 'add'
                    ? 'border-[#041E42]/30 bg-slate-50'
                    : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="font-bold text-slate-800 flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5 text-[#041E42]" />
                  <span>Tambah Sub-Menu Baru</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Kode
                    </label>
                    <input
                      type="text"
                      maxLength={8}
                      value={newCode}
                      onChange={(e) => setNewCode(e.target.value)}
                      placeholder="21"
                      className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5 font-mono uppercase"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Nama Sub-Menu
                    </label>
                    <input
                      type="text"
                      maxLength={80}
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="Mis. Hydraulic / PTO"
                      className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Keterangan (Opsional)
                    </label>
                    <input
                      type="text"
                      maxLength={140}
                      value={newSubtitle}
                      onChange={(e) => setNewSubtitle(e.target.value)}
                      placeholder="Ringkasan komponen grup"
                      className="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingGroups}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-50 text-white rounded font-semibold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{savingGroups ? 'Menyimpan...' : 'Tambah Sub-Menu'}</span>
                  </button>
                </div>
              </form>

              {/* Active Main Groups List (with Edit, Move, Remove) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">
                    Daftar Sub-Menu Aktif ({groups.length})
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Menghapus dari menu tidak menghapus data suku cadang/manual yang pernah disimpan.
                  </span>
                </div>

                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                  {groups.map((grp, idx) => {
                    const count = countsByGroup[grp.code] || 0;
                    const displayTitle = groupTitlesOverride?.[grp.code] || grp.title;
                    const isEditingRow = editingCode === grp.code;
                    const isConfirmDelete = confirmRemoveCode === grp.code;
                    const isCurrent = grp.code === selectedGroupCode;

                    return (
                      <div
                        key={grp.code}
                        className={`p-2.5 flex flex-wrap items-center justify-between gap-2 ${
                          isConfirmDelete
                            ? 'bg-red-50/70'
                            : isCurrent
                            ? 'bg-slate-50'
                            : 'bg-white'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-[#041E42] text-white shrink-0 tabular-nums">
                            {grp.code}
                          </span>
                          {isEditingRow ? (
                            <div className="flex-1 min-w-0 space-y-1.5">
                              <input
                                type="text"
                                value={editTitleDraft}
                                onChange={(e) => setEditTitleDraft(e.target.value)}
                                className="w-full border border-slate-300 rounded px-2 py-1 text-xs font-semibold"
                                placeholder="Nama sub-menu"
                              />
                              <input
                                type="text"
                                value={editSubtitleDraft}
                                onChange={(e) => setEditSubtitleDraft(e.target.value)}
                                className="w-full border border-slate-300 rounded px-2 py-1 text-[11px]"
                                placeholder="Keterangan singkat"
                              />
                            </div>
                          ) : (
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-semibold text-slate-900">{displayTitle}</span>
                                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                                  ({count} item)
                                </span>
                                {isCurrent && (
                                  <span className="text-[10px] font-semibold text-[#0284C7]">
                                    • Aktif
                                  </span>
                                )}
                              </div>
                              {grp.subtitle && (
                                <p className="text-[11px] text-slate-500 truncate">{grp.subtitle}</p>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {isEditingRow ? (
                            <>
                              <button
                                type="button"
                                disabled={savingGroups}
                                onClick={() => void handleSaveRenameGroup(grp.code)}
                                className="inline-flex items-center gap-1 px-2 py-1 bg-[#041E42] text-white rounded text-[11px] font-semibold cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                <span>Simpan</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingCode(null)}
                                className="px-2 py-1 border border-slate-300 bg-white rounded text-[11px] font-semibold cursor-pointer"
                              >
                                Batal
                              </button>
                            </>
                          ) : isConfirmDelete ? (
                            <>
                              <button
                                type="button"
                                disabled={savingGroups || groups.length <= 1}
                                onClick={() => void handleRemoveMainGroup(grp.code)}
                                className="px-2.5 py-1 bg-red-600 hover:bg-red-700 text-white rounded text-[11px] font-semibold cursor-pointer"
                              >
                                {count > 0 ? `Yakin Hapus (${count} data)` : 'Yakin Hapus'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRemoveCode(null)}
                                className="px-2 py-1 border border-slate-300 bg-white rounded text-[11px] font-semibold cursor-pointer"
                              >
                                Batal
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={idx === 0 || savingGroups}
                                onClick={() => void handleMoveMainGroup(idx, -1)}
                                title="Geser naik"
                                className="p-1 rounded border border-slate-200 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === groups.length - 1 || savingGroups}
                                onClick={() => void handleMoveMainGroup(idx, 1)}
                                title="Geser turun"
                                className="p-1 rounded border border-slate-200 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCode(grp.code);
                                  setEditTitleDraft(displayTitle);
                                  setEditSubtitleDraft(grp.subtitle || '');
                                  setConfirmRemoveCode(null);
                                }}
                                title="Ubah nama sub-menu"
                                className="p-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={groups.length <= 1 || savingGroups}
                                onClick={() => {
                                  if (count === 0) {
                                    void handleRemoveMainGroup(grp.code);
                                  } else {
                                    setConfirmRemoveCode(grp.code);
                                  }
                                }}
                                title={
                                  groups.length <= 1
                                    ? 'Minimal 1 sub-menu harus tersedia'
                                    : 'Kurangi / hapus sub-menu ini'
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-35 cursor-pointer text-[11px] font-semibold"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span className="hidden sm:inline">Hapus</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
              <div>
                {confirmReset ? (
                  <div className="flex items-center gap-2">
                    <span className="text-slate-700 font-medium">
                      Kembalikan daftar grup standar 00–20?
                    </span>
                    <button
                      type="button"
                      disabled={savingGroups}
                      onClick={() => void handleResetDefaultGroups()}
                      className="px-2.5 py-1 bg-[#041E42] text-white rounded font-semibold cursor-pointer"
                    >
                      Ya, Reset Standar
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmReset(false)}
                      className="px-2.5 py-1 border border-slate-300 bg-white rounded font-semibold cursor-pointer"
                    >
                      Batal
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-100 rounded font-semibold text-slate-700 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Standar (00–20)</span>
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setGroupModalOpen(false)}
                className="px-4 py-1.5 bg-[#041E42] text-white rounded font-semibold cursor-pointer"
              >
                Selesai
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

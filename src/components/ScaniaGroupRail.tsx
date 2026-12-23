import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Edit3,
  FolderTree,
  Minus,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { SCANIA_MAIN_GROUPS } from '../data/scaniaStructure';
import { MainGroupDef } from '../types';

export interface SubgroupNavItem {
  id: string;
  code: string;
  title: string;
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
  const [panelView, setPanelView] = useState<'groups' | 'subgroups'>('groups');
  const isPanelVisible = treeOpen || treePinned;

  const effectiveActiveId = useMemo(() => {
    if (activeSubgroupId && subgroups.some((s) => s.id === activeSubgroupId)) {
      return activeSubgroupId;
    }
    return subgroups[0]?.id || null;
  }, [subgroups, activeSubgroupId]);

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
    if (isPanelVisible && panelView === 'subgroups' && activeSubgroupBtnRef.current) {
      activeSubgroupBtnRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [effectiveActiveId, isPanelVisible, panelView]);

  const unpinAndClose = () => {
    if (treePinned) {
      setTreePinned(false);
      try {
        window.localStorage.setItem('portal_ss9_subgroup_pinned', '0');
      } catch {
        // ignore
      }
    }
    setPanelView('groups');
    onToggleTree(false);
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
            onClick={() => {
              if (!treeOpen) {
                setPanelView('groups');
                onToggleTree(true);
              } else {
                onToggleTree(false);
              }
            }}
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
                    setPanelView('subgroups');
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
            {panelView === 'groups' ? (
              <>
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-slate-800 text-xs font-bold flex items-center justify-between gap-2">
                  <span className="truncate">Pilih Grup Utama</span>
                  {canManageGroups && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openGroupManager('add')}
                        title="Tambah Sub-Menu Grup"
                        className="p-0.5 rounded bg-white border border-slate-200 hover:bg-slate-100 text-[#041E42] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openGroupManager('remove')}
                        disabled={groups.length <= 1}
                        title="Kurangi / Hapus Sub-Menu Grup"
                        className="p-0.5 rounded bg-white border border-slate-200 hover:bg-red-50 text-red-600 disabled:opacity-40 cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-slate-200/80">
                  {groups.map((grp) => {
                    const isSelected = grp.code === selectedGroupCode;
                    const grpTitle = groupTitlesOverride?.[grp.code] || grp.title;
                    return (
                      <button
                        key={grp.code}
                        type="button"
                        onClick={() => {
                          onSelectGroupCode(grp.code);
                          setPanelView('subgroups');
                        }}
                        className={`w-full flex items-center text-left text-xs cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-slate-100 font-semibold text-[#041E42]'
                            : 'bg-white text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        <span className="w-11 h-9 shrink-0 flex items-center justify-center border-r border-slate-200/80 font-sans tabular-nums text-[11.5px]">
                          {grp.code}
                        </span>
                        <span className="flex-1 px-3 py-2 truncate">{grpTitle}</span>
                        <ChevronRight className="w-3.5 h-3.5 mr-2.5 text-slate-400 shrink-0" />
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => onToggleTree(false)}
                  className="w-full px-3.5 py-2 border-t border-slate-200 bg-white text-xs font-bold text-slate-900 flex items-center gap-2 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Hide</span>
                </button>
              </>
            ) : (
              <>
                <div className="px-3.5 py-2 bg-[#9FAAB8] text-slate-900 text-xs font-bold flex items-center justify-between gap-2">
                  <span className="truncate">{currentTitle}</span>
                  {canManageGroups && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openGroupManager('add')}
                        title="Tambah Sub-Menu Grup"
                        className="p-0.5 rounded bg-white/80 hover:bg-white text-[#041E42] cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openGroupManager('remove')}
                        disabled={groups.length <= 1}
                        title="Kurangi / Hapus Sub-Menu Grup"
                        className="p-0.5 rounded bg-white/80 hover:bg-white text-red-600 disabled:opacity-40 cursor-pointer"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
                <div className="px-3 py-1.5 max-h-56 overflow-y-auto">
                  {subgroups.length === 0 ? (
                    <p className="text-xs text-slate-500 py-3 text-center">
                      Belum ada sub-menu pada grup {selectedGroupCode}.
                    </p>
                  ) : (
                    <div className="relative ml-2 pl-3.5 border-l border-slate-400/75">
                      {subgroups.map((sg) => {
                        const isActive = sg.id === activeSubgroupId;
                        return (
                          <button
                            key={sg.id}
                            type="button"
                            onClick={() => {
                              onSelectSubgroup(sg.id);
                              setPanelView('groups');
                              onToggleTree(false);
                            }}
                            className={`relative w-full text-left py-2 px-2 border-b border-slate-100 last:border-b-0 flex items-baseline gap-2.5 text-xs cursor-pointer ${
                              isActive
                                ? 'bg-slate-100 font-bold text-[#041E42]'
                                : 'text-[#0070D2] hover:bg-slate-50'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className="absolute -left-3.5 top-1/2 w-3 h-px bg-slate-400/75"
                            />
                            <span className="font-mono shrink-0 tabular-nums">{sg.code}</span>
                            <span className="leading-snug">{sg.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPanelView('groups')}
                  title="Kembali ke daftar judul grup utama"
                  className="w-full px-3.5 py-2 border-t border-slate-200 bg-white text-xs font-bold text-slate-900 flex items-center gap-2 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Kembali</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Desktop Stage 1: Full Main Group List (Codes + Titles Aligned) OR Stage 2/Collapsed Narrow Rail */}
      {isPanelVisible && panelView === 'groups' ? (
        <aside
          aria-label="Daftar Grup Utama"
          className="hidden lg:flex w-[280px] shrink-0 bg-white border-r border-slate-200 flex-col justify-between h-full select-none no-print"
        >
          <div className="px-3 py-2 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-semibold text-slate-700 truncate">Daftar Grup</span>
            <div className="flex items-center gap-1 shrink-0">
              {canManageGroups && (
                <>
                  <button
                    type="button"
                    onClick={() => openGroupManager('add')}
                    title="Tambah Sub-Menu Grup (Engine, Transmisi, dll)"
                    aria-label="Tambah Sub-Menu Grup"
                    className="p-1 rounded bg-white border border-slate-200 text-[#041E42] hover:bg-slate-100 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openGroupManager('remove')}
                    disabled={groups.length <= 1}
                    title="Kurangi / Hapus Sub-Menu Grup"
                    aria-label="Kurangi Sub-Menu Grup"
                    className="p-1 rounded bg-white border border-slate-200 text-red-600 hover:bg-red-50 disabled:opacity-35 cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={togglePinTree}
                title={
                  treePinned
                    ? 'Lepas sematan (panel otomatis tertutup setelah memilih item)'
                    : 'Sematkan panel agar tetap terbuka saat berpindah item'
                }
                aria-label={treePinned ? 'Lepas sematan panel' : 'Sematkan panel sub-menu'}
                className={`p-1 rounded border cursor-pointer transition-colors ${
                  treePinned
                    ? 'bg-[#041E42] border-[#041E42] text-white'
                    : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-600'
                }`}
              >
                {treePinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80">
            {groups.map((grp) => {
              const isSelected = grp.code === selectedGroupCode;
              const grpTitle = groupTitlesOverride?.[grp.code] || grp.title;
              const count = countsByGroup[grp.code] || 0;
              return (
                <button
                  key={grp.code}
                  type="button"
                  title={`${grp.code} - ${grpTitle} (${count} item)`}
                  onClick={() => {
                    onSelectGroupCode(grp.code);
                    setPanelView('subgroups');
                  }}
                  className={`w-full h-9 flex items-center text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-slate-100/90 text-[#041E42] font-semibold'
                      : 'bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <span className="w-[42px] h-full shrink-0 flex items-center justify-center border-r border-slate-200/80 text-[11.5px] font-sans tabular-nums">
                    {grp.code}
                  </span>
                  <span className="flex-1 min-w-0 px-3 text-xs truncate">{grpTitle}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={unpinAndClose}
            className="w-full h-9 px-3.5 border-t border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-900 flex items-center gap-2.5 shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Hide</span>
          </button>
        </aside>
      ) : (
        <>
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
                      if (isSelected && isPanelVisible && panelView === 'subgroups') {
                        setPanelView('groups');
                      } else {
                        onSelectGroupCode(grp.code);
                        setPanelView('subgroups');
                        onToggleTree(true);
                      }
                    }}
                    className={`w-full h-8 flex items-center justify-center relative text-[11px] font-sans tabular-nums transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#C8D0DC] text-[#041E42] font-bold'
                        : 'bg-white text-slate-800 hover:bg-slate-100'
                    }`}
                  >
                    {isSelected && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#041E42]"
                      />
                    )}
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
              onClick={() => {
                if (isPanelVisible) {
                  setPanelView('groups');
                } else {
                  setPanelView('groups');
                  onToggleTree(true);
                }
              }}
              title={isPanelVisible ? 'Kembali ke Daftar Grup' : 'Tampilkan Daftar Grup'}
              className="h-9 border-t border-slate-200 flex items-center justify-center text-slate-800 hover:bg-slate-100 hover:text-[#041E42] shrink-0 cursor-pointer"
            >
              {isPanelVisible ? (
                <ArrowLeft className="w-3.5 h-3.5" />
              ) : (
                <ArrowRight className="w-3.5 h-3.5" />
              )}
            </button>
          </aside>

          {/* Desktop Stage 2: Selected Group Sub-Menu Tree (Shown immediately beside 00-20 rail) */}
          {isPanelVisible && panelView === 'subgroups' && (
            <aside
              aria-label={`Sub-menu ${currentTitle}`}
              className="hidden lg:flex w-[248px] shrink-0 border-r border-slate-200 bg-white flex-col justify-between h-full no-print"
            >
              <div className="flex-1 flex flex-col min-h-0">
                <div className="px-3 py-2 bg-[#9FAAB8] text-slate-900 flex items-center justify-between gap-1.5 shrink-0">
                  <span className="text-xs font-bold truncate">{currentTitle}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {canManageGroups && (
                      <button
                        type="button"
                        onClick={() => {
                          openGroupManager('add');
                          setEditingCode(selectedGroupCode);
                          setEditTitleDraft(currentTitle);
                          setEditSubtitleDraft(currentGroupDef.subtitle || '');
                        }}
                        title={`Ubah Nama Grup ${selectedGroupCode}`}
                        aria-label={`Ubah Nama Grup ${selectedGroupCode}`}
                        className="p-1 rounded bg-white/80 hover:bg-white text-[#041E42] cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={togglePinTree}
                      title={
                        treePinned
                          ? 'Lepas sematan (panel otomatis tertutup setelah memilih item)'
                          : 'Sematkan panel agar tetap terbuka saat berpindah item'
                      }
                      aria-label={treePinned ? 'Lepas sematan panel' : 'Sematkan panel sub-menu'}
                      className={`p-1 rounded cursor-pointer transition-colors ${
                        treePinned
                          ? 'bg-[#041E42] text-white'
                          : 'bg-white/80 hover:bg-white text-slate-700'
                      }`}
                    >
                      {treePinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                    </button>
                    {canEdit && onAddSubgroup && (
                      <button
                        type="button"
                        onClick={onAddSubgroup}
                        title={addButtonLabel}
                        className="p-1 rounded bg-white/80 hover:bg-white text-[#041E42] cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="px-3 py-1.5 flex-1 overflow-y-auto">
                  {subgroups.length === 0 ? (
                    <p className="py-8 px-3 text-xs text-slate-500 text-center">
                      Belum ada sub-menu pada grup {selectedGroupCode}.
                    </p>
                  ) : (
                    <div className="relative ml-2 pl-3.5 border-l border-slate-400/75">
                      {subgroups.map((sg) => {
                        const isActive = sg.id === effectiveActiveId;
                        return (
                          <button
                            key={sg.id}
                            ref={isActive ? activeSubgroupBtnRef : undefined}
                            type="button"
                            onClick={() => {
                              onSelectSubgroup(sg.id);
                              if (!treePinned) {
                                setPanelView('groups');
                                onToggleTree(false);
                              }
                            }}
                            className={`relative w-full text-left py-2 px-2 border-b border-slate-100 last:border-b-0 flex items-baseline gap-2.5 text-xs transition-colors cursor-pointer ${
                              isActive
                                ? 'bg-slate-100 font-bold text-[#041E42]'
                                : 'bg-white hover:bg-slate-50 text-[#0070D2]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className="absolute -left-3.5 top-1/2 w-3 h-px bg-slate-400/75"
                            />
                            <span className="font-mono shrink-0 tabular-nums">{sg.code}</span>
                            <span className="leading-snug">{sg.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setPanelView('groups')}
                title="Kembali ke daftar judul grup utama"
                className="w-full h-9 px-3.5 border-t border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-900 flex items-center gap-2.5 shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Kembali</span>
              </button>
            </aside>
          )}
        </>
      )}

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

        {/* Content Viewport */}
        <div className="relative flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden print-expand">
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

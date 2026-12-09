import React from 'react';
import { ArrowLeft, ArrowRight, FolderTree, Plus } from 'lucide-react';
import { SCANIA_MAIN_GROUPS } from '../data/scaniaStructure';

export interface SubgroupNavItem {
  id: string;
  code: string;
  title: string;
}

interface ScaniaMultiShellProps {
  selectedGroupCode: string;
  onSelectGroupCode: (code: string) => void;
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

export const ScaniaMultiShell: React.FC<ScaniaMultiShellProps> = ({
  selectedGroupCode,
  onSelectGroupCode,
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
  const currentGroupDef =
    SCANIA_MAIN_GROUPS.find((g) => g.code === selectedGroupCode) || SCANIA_MAIN_GROUPS[1];
  const currentTitle = groupTitlesOverride?.[selectedGroupCode] || currentGroupDef.title;

  return (
    <div className="flex flex-col lg:flex-row flex-1 min-w-0 min-h-0 h-full bg-white overflow-hidden print-expand">
      {/* Mobile Compact Group Strip + Collapsible Tree */}
      <div className="lg:hidden border-b border-slate-200">
        <div className="px-3 py-2 bg-[#041E42] text-white flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onToggleTree(!treeOpen)}
            className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer"
          >
            <FolderTree className="w-3.5 h-3.5" />
            <span>
              Grup {selectedGroupCode}: {currentTitle}
            </span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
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

        <div className="flex overflow-x-auto gap-1 px-2 py-1.5 border-b border-slate-200 bg-slate-50">
          {SCANIA_MAIN_GROUPS.map((grp) => {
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

        {treeOpen && (
          <div className="bg-white">
            <div className="px-3.5 py-2 bg-[#9FAAB8] text-slate-900 text-xs font-bold">
              {currentTitle}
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
              onClick={() => onToggleTree(false)}
              className="w-full px-3.5 py-2 border-t border-slate-200 bg-white text-xs font-bold text-slate-900 flex items-center gap-2 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Hide</span>
            </button>
          </div>
        )}
      </div>

      {/* Desktop Compact Scania Multi 00-20 Strip (fits neatly in 100vh) */}
      <aside
        aria-label="Main Groups 00 sampai 20"
        className="hidden lg:flex w-[42px] shrink-0 bg-white border-r border-slate-200 flex-col justify-between h-full select-none no-print"
      >
        <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70">
          {SCANIA_MAIN_GROUPS.map((grp) => {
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
                <span>{grp.code}</span>
              </button>
            );
          })}
        </div>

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
        {/* Compact Breadcrumb Bar (matching IMG_0066 & IMG_0063) */}
        <div className="px-3.5 py-1.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 shrink-0 no-print">
          <div className="min-w-0 flex items-center flex-wrap gap-1.5 text-xs">{breadcrumb}</div>
          {canEdit && (extraHeaderActions || onAddSubgroup) && (
            <div className="flex items-center gap-1.5 shrink-0">
              {extraHeaderActions}
              {onAddSubgroup && (
                <button
                  type="button"
                  onClick={onAddSubgroup}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#041E42] hover:bg-[#0A2D5E] text-white text-[11px] font-semibold rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>{addButtonLabel}</span>
                </button>
              )}
            </div>
          )}
        </div>

        {topBanner && <div className="px-3.5 py-2 border-b border-slate-200 bg-slate-50 shrink-0">{topBanner}</div>}

        {/* Content Viewport with Floating Subgroup Tree Drawer (IMG_0063) */}
        <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden print-expand">
          {treeOpen && (
            <aside
              aria-label={`Sub-menu ${currentTitle}`}
              className="hidden lg:flex lg:absolute lg:left-0 lg:top-0 lg:bottom-0 lg:z-20 w-[265px] border-r border-slate-200 bg-white shadow-[4px_0_16px_rgba(15,23,42,0.08)] flex-col justify-between no-print"
            >
              <div className="flex-1 flex flex-col min-h-0">
                <div className="px-3.5 py-2 bg-[#9FAAB8] text-slate-900 flex items-center justify-between gap-2 shrink-0">
                  <span className="text-xs font-bold truncate">{currentTitle}</span>
                  {canEdit && onAddSubgroup && (
                    <button
                      type="button"
                      onClick={onAddSubgroup}
                      title={addButtonLabel}
                      className="p-0.5 rounded bg-white/80 hover:bg-white text-[#041E42] cursor-pointer shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="px-3 py-1.5 flex-1 overflow-y-auto">
                  {subgroups.length === 0 ? (
                    <p className="py-8 px-3 text-xs text-slate-500 text-center">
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
                              onToggleTree(false);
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
                onClick={() => onToggleTree(false)}
                className="w-full px-3.5 py-2 border-t border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-900 flex items-center gap-2.5 shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Hide</span>
              </button>
            </aside>
          )}

          {/* Active Workspace Content */}
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-white print-expand">{children}</div>
        </div>
      </div>
    </div>
  );
};

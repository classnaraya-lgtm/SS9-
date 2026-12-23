import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Cpu,
  FileText,
  Layers,
  MessageSquarePlus,
  Settings,
  ShieldAlert,
  Timer,
  Wrench,
  Zap,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginGate } from './components/LoginGate';
import { UnitVinGate } from './components/UnitVinGate';
import { TopHeader, formatRoleLabel } from './components/TopHeader';
import { PartsExplorer } from './components/PartsExplorer';
import {
  BulletinsView,
  FaultCodesView,
  FieldContributionsView,
  FlatRatesView,
  MaintenanceView,
  ManualsView,
  PickListView,
  WiringView,
} from './components/ModuleViews';
import { EditorControlCenter } from './components/EditorControlCenter';
import { OfflineIndicator, PWAUpdateBanner } from './components/PWAControls';
import { PortalPrintSheetMount } from './components/PrintPreviewModal';
import {
  BUILTIN_DIAGRAM_PRESETS,
  createInitialPortalMeta,
  resolvePortalMainGroups,
} from './data/scaniaStructure';
import {
  PartCatalogMatch,
  buildPartCatalogIndex,
  findPartMatch,
} from './utils/partCatalogLookup';
import {
  ROOT_ADMIN_EMAIL,
  clearDriveAccessToken,
  getDriveAccessToken,
  provisionViewerEmailPasswordAccount,
  reloadCurrentUser,
  resendCurrentVerificationEmail,
  sendPortalPasswordReset,
  signInWithEmailPassword,
  signInWithGoogleOAuth,
  signOutPortal,
  subscribeAuth,
  testFirestoreConnection,
} from './firebase';
import {
  DriveAuthExpiredError,
  buildLocalBackupFile,
  downloadLocalJsonBackup,
  formatBackupByteSize,
  importPortalBackupFromServerUrl,
  readBackupFileToSnapshot,
  restoreLatestPortalBackupFromDrive,
  triggerBrowserBlobDownload,
  triggerNativeFileShare,
  uploadPortalBackupToDrive,
} from './services/driveBackup';
import {
  WifiHostSessionState,
  WifiReceiverState,
  receiveBackupViaWifiCode,
  startWifiShareHostSession,
} from './services/wifiShareService';
import {
  SECTION_SAFE_BYTE_LIMIT,
  buildInitialLocalSeedData,
  createViewerContribution,
  deleteViewerContribution,
  estimateSectionPayloadBytes,
  fetchLatestPortalMetaOnce,
  normalizePermissions,
  precacheAppShellResources,
  pullPortalSnapshotFromLocalCache,
  pullPortalSnapshotFromServer,
  removeAccessGrant,
  savePickListItems,
  savePortalSectionItems,
  subscribeAllAccessGrants,
  subscribeMyAccessGrant,
  updatePortalConfig,
  updateViewerContribution,
  upsertAccessGrant,
} from './services/portalService';
import {
  CachedOfflineSession,
  LOCAL_SECTION_SAFE_BYTE_LIMIT,
  SectionSummaryRecord,
  checkHasUnvectorizedMediaInIdb,
  clearLocalMediaRamCache,
  exportLocalSnapshotPayload,
  loadLocalPortalBootSummary,
  loadLocalSectionById,
  migrateAllStoredImagesToVector,
  restoreLocalSnapshotBatch,
  saveLocalContributions,
  saveLocalPickList,
  saveLocalPortalMeta,
  saveLocalPortalSection,
  saveLocalSeedBatch,
  saveLocalSession,
} from './services/localPortalStore';
import { terminateOcrWorker } from './utils/canvasOcrExtractor';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  AccessGrant,
  AccountStatus,
  BackupRecord,
  ContentModuleKey,
  FaultCodeEntry,
  FlatRateEntry,
  MainGroupDef,
  MaintenanceSchedule,
  ManualEntry,
  ModuleKey,
  PartAssembly,
  PartBomItem,
  PickListItem,
  PortalMeta,
  PortalSection,
  RolePermissions,
  SectionType,
  ServiceBulletin,
  UserRole,
  VehicleModel,
  ViewerContribution,
  WiringDiagram,
} from './types';

interface PersistedTabNav {
  unitGatePassed: boolean;
  selectedVehicleId: string;
  activeVinFilter: string;
  activeModule: ModuleKey;
  selectedGroupCode: string;
  selectedAssemblyId: string | null;
}

const TAB_NAV_STORAGE_KEY = 'portal_ss9_tab_nav_v1';

function readPersistedTabNav(): Partial<PersistedTabNav> {
  if (typeof window === 'undefined') return {};
  try {
    const raw =
      window.sessionStorage.getItem(TAB_NAV_STORAGE_KEY) ||
      window.localStorage.getItem(TAB_NAV_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<PersistedTabNav>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const DEFAULT_LOCAL_IPAD_EMAIL = 'ipad-lokal@offline';
const DEFAULT_LOCAL_IPAD_UID = 'local_ipad';

function MainPortal() {
  const initialTabNav = useMemo(() => readPersistedTabNav(), []);
  const [hasDriveToken, setHasDriveToken] = useState(false);

  const [portalMeta, setPortalMeta] = useState<PortalMeta | null>(null);
  const [sectionSummaries, setSectionSummaries] = useState<Record<string, SectionSummaryRecord>>({});
  const [partsCatalogSections, setPartsCatalogSections] = useState<
    Record<string, PortalSection<PartAssembly>>
  >({});
  const [activeSection, setActiveSection] = useState<PortalSection<unknown> | null>(null);
  const [pickList, setPickList] = useState<PickListItem[]>([]);
  const [contributions, setContributions] = useState<ViewerContribution[]>([]);

  const [activeModule, setActiveModule] = useState<ModuleKey>(
    initialTabNav.activeModule || 'parts'
  );
  const [selectedGroupCode, setSelectedGroupCode] = useState<string>(
    initialTabNav.selectedGroupCode || '01'
  );
  const [selectedAssemblyId, setSelectedAssemblyId] = useState<string | null>(
    initialTabNav.selectedAssemblyId || null
  );
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>(
    initialTabNav.selectedVehicleId || 'all'
  );
  const [activeVinFilter, setActiveVinFilter] = useState<string>(
    initialTabNav.activeVinFilter || ''
  );
  const [unitGatePassed, setUnitGatePassed] = useState<boolean>(
    Boolean(initialTabNav.unitGatePassed)
  );
  const [globalQuery, setGlobalQuery] = useState<string>('');
  const [isEditMode, setIsEditMode] = useState<boolean>(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [menuExpanded, setMenuExpanded] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true
  );
  const [openTreeSignal, setOpenTreeSignal] = useState<number>(0);
  const [partDeepLink, setPartDeepLink] = useState<{
    groupCode: string;
    assemblyId: string;
    pos: string;
    partNumber: string;
    nonce: number;
  } | null>(null);

  const [backingUp, setBackingUp] = useState(false);
  const [importingFromServer, setImportingFromServer] = useState(false);
  const [restoringBackupFile, setRestoringBackupFile] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [pendingShareFile, setPendingShareFile] = useState<File | null>(null);
  const [wifiShareState, setWifiShareState] = useState<WifiHostSessionState | null>(null);
  const [wifiReceiveState, setWifiReceiveState] = useState<WifiReceiverState | null>(null);
  const wifiHostControllerRef = useRef<{ sessionCode: string; stop: () => Promise<void> } | null>(null);

  // Online-first RBAC + Offline Cached Session State
  const isOnline = useOnlineStatus();
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [signingIn, setSigningIn] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [cachedSession, setCachedSession] = useState<CachedOfflineSession | null>(null);
  const [explicitSignOut, setExplicitSignOut] = useState<boolean>(false);
  const [offlineSessionUnlocked, setOfflineSessionUnlocked] = useState<boolean>(false);
  const [myGrant, setMyGrant] = useState<AccessGrant | null>(null);
  const [grantChecked, setGrantChecked] = useState<boolean>(false);
  const [grantRecheckNonce, setGrantRecheckNonce] = useState<number>(0);
  const [allGrants, setAllGrants] = useState<AccessGrant[]>([]);

  const [localHydrated, setLocalHydrated] = useState<boolean>(false);
  const [isPlaceholderLocalData, setIsPlaceholderLocalData] = useState<boolean>(false);
  const [placeholderBannerDismissed, setPlaceholderBannerDismissed] = useState<boolean>(false);
  const [localDbLoadError, setLocalDbLoadError] = useState<boolean>(false);
  const [syncStatusMessage, setSyncStatusMessage] = useState<string | null>(null);
  const appShellWarmedRef = useRef<boolean>(false);
  const autoVectorMigratedRef = useRef<boolean>(false);
  const autoServerRecoveredRef = useRef<boolean>(false);
  const metaConfigSyncedRef = useRef<boolean>(false);
  const connectionTestedRef = useRef<boolean>(false);

  const activeSectionRef = useRef<PortalSection<unknown> | null>(null);
  const portalMetaRef = useRef<PortalMeta | null>(null);
  const contributionsRef = useRef<ViewerContribution[]>([]);
  const cachedSessionRef = useRef<CachedOfflineSession | null>(null);

  useEffect(() => {
    activeSectionRef.current = activeSection;
  }, [activeSection]);
  useEffect(() => {
    portalMetaRef.current = portalMeta;
  }, [portalMeta]);
  useEffect(() => {
    contributionsRef.current = contributions;
  }, [contributions]);
  useEffect(() => {
    cachedSessionRef.current = cachedSession;
  }, [cachedSession]);

  const activeSectionId = useMemo<string | null>(() => {
    if (!unitGatePassed) return null;
    if (activeModule === 'parts') return `parts_${selectedGroupCode}`;
    if (
      activeModule === 'manuals' ||
      activeModule === 'maintenance' ||
      activeModule === 'wiring' ||
      activeModule === 'fault_codes' ||
      activeModule === 'bulletins' ||
      activeModule === 'flat_rates'
    ) {
      return activeModule;
    }
    if (activeModule === 'editor_control') return 'backup_history';
    return null;
  }, [unitGatePassed, activeModule, selectedGroupCode]);

  const activeSectionIdRef = useRef<string | null>(null);
  activeSectionIdRef.current = activeSectionId;

  const hydrateFromLocalStore = useCallback(async () => {
    let summary = await loadLocalPortalBootSummary();

    if (summary.loadFailed) {
      setLocalDbLoadError(true);
      setLocalHydrated(true);
      return summary;
    }

    // Attempt silent zero-quota recovery from Firestore's offline persistentLocalCache if local store is fresh/placeholder
    const isFreshOrPlaceholder =
      summary.isPlaceholderSeedOnly ||
      (!summary.seededDefaultsApplied &&
        !summary.portalMeta &&
        Object.keys(summary.sectionSummaries).length === 0);

    if (isFreshOrPlaceholder && !summary.hasServerSyncedOnce) {
      const cached = await pullPortalSnapshotFromLocalCache().catch(() => null);
      if (
        cached &&
        (cached.meta || Object.keys(cached.sections).length > 0 || cached.contributions.length > 0)
      ) {
        const fallbackMeta = cached.meta || createInitialPortalMeta(DEFAULT_LOCAL_IPAD_EMAIL);
        await restoreLocalSnapshotBatch({
          meta: cached.meta,
          sections: cached.sections,
          contributions: cached.contributions.length > 0 ? cached.contributions : undefined,
          fallbackMeta,
        }).catch(() => undefined);
        summary = await loadLocalPortalBootSummary();
      }
    }

    // Seed initial default data into local IndexedDB STRICTLY ONCE on brand-new install (and never if load failed)
    if (
      !summary.loadFailed &&
      !summary.seededDefaultsApplied &&
      !summary.portalMeta &&
      Object.keys(summary.sectionSummaries).length === 0
    ) {
      const seed = buildInitialLocalSeedData(DEFAULT_LOCAL_IPAD_EMAIL);
      await saveLocalSeedBatch(seed).catch(() => undefined);
      summary = await loadLocalPortalBootSummary();
    }

    setLocalDbLoadError(Boolean(summary.loadFailed));
    setIsPlaceholderLocalData(Boolean(summary.isPlaceholderSeedOnly));
    setCachedSession(summary.cachedSession);
    setExplicitSignOut(Boolean(summary.explicitSignOut));
    if (summary.cachedSession && !summary.explicitSignOut) {
      setOfflineSessionUnlocked(true);
    }

    if (summary.portalMeta) {
      setPortalMeta(summary.portalMeta);
    }
    setSectionSummaries(summary.sectionSummaries);
    setPartsCatalogSections(summary.partsCatalogSections);
    if (summary.cachedPickList.length > 0) {
      setPickList(summary.cachedPickList);
    }
    if (summary.contributions.length > 0) {
      setContributions(summary.contributions);
    }

    setLocalHydrated(true);
    return summary;
  }, []);

  const handleConvertAllImagesToVector = useCallback(
    async (includePresets: boolean) => {
      try {
        const rep = await migrateAllStoredImagesToVector({
          includeAssetPresets: includePresets,
        });
        await hydrateFromLocalStore();
        const currId = activeSectionIdRef.current;
        if (currId) {
          const reloaded = await loadLocalSectionById(currId);
          setActiveSection(reloaded);
        }
        if (rep.convertedImages > 0) {
          const statusMsg = `Selesai: ${rep.convertedImages} gambar dikonversi ke Vektor SVG & tersimpan di penyimpanan internal iPad.`;
          setSyncStatusMessage(statusMsg);
          window.setTimeout(() => setSyncStatusMessage(null), 4000);
        }
      } catch {
        // Silent fallback on automatic background check
      }
    },
    [hydrateFromLocalStore]
  );

  useEffect(() => {
    void hydrateFromLocalStore().then(async (summary) => {
      if (summary.loadFailed) return;
      if (summary.needsVectorMigration && !autoVectorMigratedRef.current) {
        autoVectorMigratedRef.current = true;
        void handleConvertAllImagesToVector(false);
        return;
      }
      if (!autoVectorMigratedRef.current) {
        const hasMedRaster = await checkHasUnvectorizedMediaInIdb().catch(() => false);
        if (hasMedRaster && !autoVectorMigratedRef.current) {
          autoVectorMigratedRef.current = true;
          void handleConvertAllImagesToVector(false);
        }
      }
    });
  }, [hydrateFromLocalStore, handleConvertAllImagesToVector]);

  // Test Firestore connection once when online & subscribe to Firebase Auth state
  useEffect(() => {
    if (isOnline && !connectionTestedRef.current) {
      connectionTestedRef.current = true;
      void testFirestoreConnection();
    }
  }, [isOnline]);

  useEffect(() => {
    const unsub = subscribeAuth((user, driveTok) => {
      setAuthUser(user);
      setHasDriveToken(driveTok);
      setAuthLoading(false);
    });
    return () => unsub();
  }, []);

  const normalizedAuthEmail = (authUser?.email || '').trim().toLowerCase();
  const isRootAdminOnline = Boolean(
    authUser && authUser.emailVerified && normalizedAuthEmail === ROOT_ADMIN_EMAIL
  );
  const needsEmailVerification = Boolean(
    authUser && !authUser.emailVerified && normalizedAuthEmail !== ROOT_ADMIN_EMAIL
  );

  // Subscribe to caller's RBAC grant document when online & verified
  useEffect(() => {
    if (!authUser) {
      setMyGrant(null);
      setGrantChecked(false);
      return;
    }
    if (isRootAdminOnline) {
      setMyGrant(null);
      setGrantChecked(true);
      return;
    }
    if (!isOnline || !authUser.emailVerified || !normalizedAuthEmail) {
      return;
    }
    setGrantChecked(false);
    const unsub = subscribeMyAccessGrant(normalizedAuthEmail, (grant) => {
      setMyGrant(grant);
      setGrantChecked(true);
    });
    return () => unsub();
  }, [
    isOnline,
    authUser,
    authUser?.emailVerified,
    isRootAdminOnline,
    normalizedAuthEmail,
    grantRecheckNonce,
  ]);

  const accessDeniedReason: 'unregistered' | 'suspended' | null = useMemo(() => {
    if (!isOnline || !authUser || !authUser.emailVerified || isRootAdminOnline || !grantChecked) {
      return null;
    }
    if (!myGrant) return 'unregistered';
    if (myGrant.status === 'suspended') return 'suspended';
    return null;
  }, [isOnline, authUser, isRootAdminOnline, grantChecked, myGrant]);

  const matchesCachedOfflineAuth = Boolean(
    !isOnline &&
      authUser &&
      cachedSession &&
      cachedSession.email.toLowerCase() === normalizedAuthEmail
  );

  const isAuthorizedOnlineUser = Boolean(
    authUser &&
      authUser.emailVerified &&
      !accessDeniedReason &&
      (isRootAdminOnline || myGrant?.status === 'active' || matchesCachedOfflineAuth)
  );

  const canContinueOffline = Boolean(
    !isOnline && localHydrated && cachedSession && !explicitSignOut
  );
  const isAuthorizedOfflineFallback = Boolean(
    !isOnline && !authUser && canContinueOffline && offlineSessionUnlocked
  );
  const isAuthorized = isAuthorizedOnlineUser || isAuthorizedOfflineFallback;

  const effectiveRole: UserRole = useMemo(() => {
    if (isRootAdminOnline) return 'editor';
    if (authUser && myGrant?.status === 'active') return myGrant.role;
    if (cachedSession && (!authUser || matchesCachedOfflineAuth)) return cachedSession.role;
    return 'viewer_read_only';
  }, [isRootAdminOnline, authUser, myGrant, cachedSession, matchesCachedOfflineAuth]);

  const effectivePermissions: RolePermissions = useMemo(() => {
    const rawPerms = isRootAdminOnline
      ? null
      : authUser && myGrant?.status === 'active'
      ? myGrant.permissions
      : cachedSession?.grant?.permissions || null;
    return normalizePermissions(effectiveRole, rawPerms);
  }, [isRootAdminOnline, authUser, myGrant, cachedSession, effectiveRole]);

  const userEmail =
    normalizedAuthEmail || cachedSession?.email || DEFAULT_LOCAL_IPAD_EMAIL;
  const activeUid =
    authUser?.uid || cachedSession?.uid || DEFAULT_LOCAL_IPAD_UID;
  const activeDisplayName =
    myGrant?.displayName || authUser?.displayName || cachedSession?.displayName || userEmail;

  // Persist verified Auth + RBAC role locally so future offline sessions work without internet
  useEffect(() => {
    if (!localHydrated || !authUser || !authUser.emailVerified) return;
    if (accessDeniedReason) {
      if (cachedSessionRef.current) {
        setCachedSession(null);
        setOfflineSessionUnlocked(false);
        void saveLocalSession(null, false);
      }
      return;
    }
    if (!isRootAdminOnline && myGrant?.status !== 'active') return;

    const role: UserRole = isRootAdminOnline ? 'editor' : myGrant!.role;
    const nextSession: CachedOfflineSession = {
      uid: authUser.uid,
      email: normalizedAuthEmail,
      displayName: myGrant?.displayName || authUser.displayName || normalizedAuthEmail,
      role,
      grant: isRootAdminOnline ? null : myGrant,
      savedAtIso: new Date().toISOString(),
    };
    const prev = cachedSessionRef.current;
    if (
      prev &&
      !explicitSignOut &&
      prev.uid === nextSession.uid &&
      prev.email === nextSession.email &&
      prev.role === nextSession.role &&
      prev.grant?.status === nextSession.grant?.status &&
      JSON.stringify(prev.grant?.permissions || null) ===
        JSON.stringify(nextSession.grant?.permissions || null)
    ) {
      return;
    }
    setCachedSession(nextSession);
    setExplicitSignOut(false);
    setOfflineSessionUnlocked(true);
    void saveLocalSession(nextSession, false);
  }, [
    localHydrated,
    authUser,
    isRootAdminOnline,
    myGrant,
    accessDeniedReason,
    normalizedAuthEmail,
    explicitSignOut,
  ]);

  // Keep Viewers strictly in read-only mode (cannot hold Edit Mode)
  useEffect(() => {
    if (effectiveRole !== 'editor' && isEditMode) {
      setIsEditMode(false);
    }
  }, [effectiveRole, isEditMode]);

  // Editor-only real-time list of registered Viewer/Editor grants when online
  useEffect(() => {
    if (
      !isOnline ||
      !isAuthorized ||
      effectiveRole !== 'editor' ||
      !authUser?.emailVerified
    ) {
      if (effectiveRole !== 'editor') {
        setAllGrants([]);
      }
      return;
    }
    const unsub = subscribeAllAccessGrants((grants) => {
      setAllGrants(grants);
    });
    return () => unsub();
  }, [isOnline, isAuthorized, effectiveRole, authUser?.emailVerified]);

  // Automatically recover snapshot once from Firestore when a verified Editor/Viewer signs in on an empty device
  useEffect(() => {
    if (
      !localHydrated ||
      localDbLoadError ||
      !isPlaceholderLocalData ||
      !isOnline ||
      !isAuthorized ||
      !authUser?.emailVerified
    ) {
      return;
    }
    if (autoServerRecoveredRef.current) return;
    autoServerRecoveredRef.current = true;

    void (async () => {
      try {
        const { meta, sections: fetchedSections, contributions: fetchedContribs } =
          await pullPortalSnapshotFromServer({ isEditor: effectiveRole === 'editor' });
        if (
          meta ||
          Object.keys(fetchedSections).length > 0 ||
          fetchedContribs.length > 0
        ) {
          const fallbackMeta =
            portalMetaRef.current || createInitialPortalMeta(userEmail);
          await restoreLocalSnapshotBatch({
            meta,
            sections: fetchedSections,
            contributions: fetchedContribs.length > 0 ? fetchedContribs : undefined,
            fallbackMeta,
          });
          await migrateAllStoredImagesToVector({ includeAssetPresets: false });
          await hydrateFromLocalStore();
          if (activeSectionIdRef.current) {
            setActiveSection(await loadLocalSectionById(activeSectionIdRef.current));
          }
          setSyncStatusMessage(
            `Data portal (${Object.keys(fetchedSections).length} grup) berhasil disinkronkan & siap dipakai offline.`
          );
          window.setTimeout(() => setSyncStatusMessage(null), 5000);
        }
      } catch {
        // Non-blocking: user can still load a .json.gz book file or trigger manual restore
      }
    })();
  }, [
    localHydrated,
    localDbLoadError,
    isPlaceholderLocalData,
    isOnline,
    isAuthorized,
    authUser?.emailVerified,
    effectiveRole,
    userEmail,
    hydrateFromLocalStore,
  ]);

  // Sync light portalMeta config (e.g., Mac mini server URL) once per online session for already-populated devices
  useEffect(() => {
    if (
      !localHydrated ||
      localDbLoadError ||
      isPlaceholderLocalData ||
      !isOnline ||
      !isAuthorized ||
      !authUser?.emailVerified ||
      metaConfigSyncedRef.current
    ) {
      return;
    }
    metaConfigSyncedRef.current = true;
    void fetchLatestPortalMetaOnce().then((remoteMeta) => {
      if (!remoteMeta) return;
      const prev = portalMetaRef.current || createInitialPortalMeta(userEmail);
      const nextMeta: PortalMeta = {
        ...prev,
        macMiniServerUrl: remoteMeta.macMiniServerUrl ?? prev.macMiniServerUrl,
        macMiniServerLabel: remoteMeta.macMiniServerLabel ?? prev.macMiniServerLabel,
        macMiniAccessToken: remoteMeta.macMiniAccessToken ?? prev.macMiniAccessToken,
        mainGroups:
          Array.isArray(remoteMeta.mainGroups) && remoteMeta.mainGroups.length > 0
            ? remoteMeta.mainGroups
            : prev.mainGroups,
      };
      if (
        nextMeta.macMiniServerUrl !== prev.macMiniServerUrl ||
        nextMeta.macMiniServerLabel !== prev.macMiniServerLabel ||
        nextMeta.macMiniAccessToken !== prev.macMiniAccessToken ||
        JSON.stringify(nextMeta.mainGroups || null) !== JSON.stringify(prev.mainGroups || null)
      ) {
        setPortalMeta(nextMeta);
        void saveLocalPortalMeta(nextMeta, false).catch(() => undefined);
      }
    });
  }, [
    localHydrated,
    localDbLoadError,
    isPlaceholderLocalData,
    isOnline,
    isAuthorized,
    authUser?.emailVerified,
    userEmail,
  ]);

  // Clean up any active Wi-Fi host signaling session on unmount
  useEffect(() => {
    return () => {
      void wifiHostControllerRef.current?.stop();
    };
  }, []);

  // Lazy-load ONLY the currently displayed section into RAM and release inactive sections immediately
  useEffect(() => {
    if (!localHydrated || !isAuthorized) return;
    if (!activeSectionId) {
      setActiveSection(null);
      return;
    }

    let cancelled = false;
    void loadLocalSectionById(activeSectionId).then((sec) => {
      if (!cancelled) {
        setActiveSection(sec);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [localHydrated, isAuthorized, activeSectionId]);

  // Free OCR worker & bounded media RAM cache immediately when switching apps on iPadOS
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') {
        void terminateOcrWorker();
        clearLocalMediaRamCache();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, []);

  // Silently warm-cache App Shell HTML/JS/CSS once when online so next offline boot works immediately
  useEffect(() => {
    if (!isOnline || !isAuthorized || appShellWarmedRef.current) return;
    appShellWarmedRef.current = true;
    void precacheAppShellResources();
  }, [isOnline, isAuthorized]);

  // Keep active workspace route (Unit, VIN, Module, Group, Assembly) across iPadOS tab memory evictions
  useEffect(() => {
    if (!isAuthorized || typeof window === 'undefined') return;
    try {
      const payload: PersistedTabNav = {
        unitGatePassed,
        selectedVehicleId,
        activeVinFilter,
        activeModule,
        selectedGroupCode,
        selectedAssemblyId,
      };
      const serialized = JSON.stringify(payload);
      window.sessionStorage.setItem(TAB_NAV_STORAGE_KEY, serialized);
      window.localStorage.setItem(TAB_NAV_STORAGE_KEY, serialized);
    } catch {
      // Ignore storage quota errors
    }
  }, [
    isAuthorized,
    unitGatePassed,
    selectedVehicleId,
    activeVinFilter,
    activeModule,
    selectedGroupCode,
    selectedAssemblyId,
  ]);

  const isModuleAllowed = useCallback(
    (mod: ModuleKey): boolean => {
      if (effectiveRole === 'editor') return true;
      if (mod === 'editor_control') return false;
      if (mod === 'picklist') return effectivePermissions.canUsePickList;
      if (mod === 'contributions') return effectivePermissions.canContributeNotes;
      return effectivePermissions.allowedModules.includes(mod as ContentModuleKey);
    },
    [effectiveRole, effectivePermissions]
  );

  // Keep activeModule aligned with real-time RBAC permission updates
  useEffect(() => {
    if (!isAuthorized) return;
    if (!isModuleAllowed(activeModule)) {
      const firstAllowed = effectivePermissions.allowedModules[0];
      if (firstAllowed) {
        setActiveModule(firstAllowed);
      } else if (effectivePermissions.canUsePickList) {
        setActiveModule('picklist');
      } else if (effectivePermissions.canContributeNotes) {
        setActiveModule('contributions');
      }
    }
  }, [isAuthorized, activeModule, isModuleAllowed, effectivePermissions]);

  useEffect(() => {
    if (
      selectedVehicleId !== 'all' &&
      portalMeta?.vehicles &&
      !portalMeta.vehicles.some((v) => v.id === selectedVehicleId)
    ) {
      setSelectedVehicleId('all');
      setActiveVinFilter('');
    }
  }, [selectedVehicleId, portalMeta?.vehicles]);

  const activeAdminEmails = useMemo(() => {
    const list = [
      ROOT_ADMIN_EMAIL,
      ...(effectiveRole === 'editor' && authUser?.emailVerified && normalizedAuthEmail
        ? [normalizedAuthEmail]
        : []),
      ...allGrants
        .filter((g) => g.status === 'active' && g.role === 'editor')
        .map((g) => g.email.trim().toLowerCase()),
    ].filter(Boolean);
    return Array.from(new Set(list)).slice(0, 10);
  }, [effectiveRole, authUser?.emailVerified, normalizedAuthEmail, allGrants]);

  const allPortalImageUrls = useMemo(() => {
    const urls: string[] = BUILTIN_DIAGRAM_PRESETS.map((p) => p.url);
    for (const v of portalMeta?.vehicles || []) {
      if (v.imageUrl && !v.imageUrl.startsWith('data:') && !v.imageUrl.startsWith('idbmed://')) {
        urls.push(v.imageUrl);
      }
    }
    return urls;
  }, [portalMeta?.vehicles]);

  const activeMainGroups = useMemo(
    () => resolvePortalMainGroups(portalMeta),
    [portalMeta]
  );

  useEffect(() => {
    if (
      activeMainGroups.length > 0 &&
      !activeMainGroups.some((g) => g.code === selectedGroupCode)
    ) {
      setSelectedGroupCode(activeMainGroups[0].code);
      setSelectedAssemblyId(null);
    }
  }, [activeMainGroups, selectedGroupCode]);

  // Merge lightweight text-only parts catalog with ONLY the active opened group section
  const partsSectionsMap = useMemo(() => {
    const map: Record<string, PortalSection<PartAssembly>> = {};
    const groupIds = new Set<string>([
      ...activeMainGroups.map((g) => `parts_${g.code}`),
      ...Object.keys(partsCatalogSections).filter((id) => id.startsWith('parts_')),
      ...(activeSection && activeSection.id.startsWith('parts_') ? [activeSection.id] : []),
    ]);
    for (const id of groupIds) {
      if (activeSection && activeSection.id === id) {
        map[id] = activeSection as PortalSection<PartAssembly>;
      } else if (partsCatalogSections[id]) {
        map[id] = partsCatalogSections[id];
      }
    }
    return map;
  }, [activeMainGroups, partsCatalogSections, activeSection]);

  const partCatalog = useMemo(
    () =>
      buildPartCatalogIndex({
        partsSectionsMap: partsCatalogSections,
        selectedVehicleId,
        activeVin: activeVinFilter,
      }),
    [partsCatalogSections, selectedVehicleId, activeVinFilter]
  );

  const handleNavigateToPart = useCallback(
    (partNumber: string, matched?: PartCatalogMatch) => {
      if (!isModuleAllowed('parts')) return;
      const resolved = matched || findPartMatch(partCatalog.index, partNumber);
      setActiveModule('parts');
      setMobileMenuOpen(false);
      if (resolved) {
        setGlobalQuery('');
        setSelectedGroupCode(resolved.groupCode);
        setPartDeepLink({
          groupCode: resolved.groupCode,
          assemblyId: resolved.assemblyId,
          pos: resolved.pos,
          partNumber: resolved.partNumber,
          nonce: Date.now(),
        });
      } else {
        setGlobalQuery(partNumber);
      }
    },
    [isModuleAllowed, partCatalog.index]
  );

  const appendLocalBackupRecord = useCallback(async (record: BackupRecord) => {
    const prevSec =
      activeSectionRef.current?.id === 'backup_history'
        ? activeSectionRef.current
        : await loadLocalSectionById('backup_history');
    const existing = ((prevSec?.items || []) as BackupRecord[]).slice(0, 99);
    const nextHistory = [record, ...existing];
    const nextSec: PortalSection<unknown> = {
      id: 'backup_history',
      sectionType: 'backup_history',
      groupCode: 'BKP',
      groupTitle: 'Local & Drive Backup Logs',
      items: nextHistory,
      updatedBy: DEFAULT_LOCAL_IPAD_EMAIL,
      adminEmails: [ROOT_ADMIN_EMAIL],
      createdAt: prevSec?.createdAt,
      updatedAt: new Date().toISOString(),
    };
    await saveLocalPortalSection('backup_history', nextSec, false);
    if (activeSectionIdRef.current === 'backup_history') {
      setActiveSection(nextSec);
    }

    const baseMeta =
      portalMetaRef.current || createInitialPortalMeta(DEFAULT_LOCAL_IPAD_EMAIL);
    const nextMeta: PortalMeta = {
      ...baseMeta,
      lastBackupAt: record.timestampIso,
      lastBackupDriveFileId: record.driveFileId || baseMeta.lastBackupDriveFileId,
      lastBackupFileName: record.fileName,
      lastBackupBy: DEFAULT_LOCAL_IPAD_EMAIL,
    };
    setPortalMeta(nextMeta);
    await saveLocalPortalMeta(nextMeta, false);
  }, []);

  const executeDriveBackup = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setBackupMessage('Perangkat sedang offline. Sambungkan ke internet untuk mengunggah backup ke Google Drive.');
      return;
    }

    setBackingUp(true);
    try {
      let token = getDriveAccessToken();
      if (!token) {
        const res = await signInWithGoogleOAuth();
        token = res.accessToken;
        setHasDriveToken(Boolean(token));
      }
      if (!token) {
        setBackupMessage(
          'Izin akses Google Drive belum diberikan. Klik "Hubungkan Google Drive" dan centang izin Drive saat login Google.'
        );
        return;
      }

      const snapshot = await exportLocalSnapshotPayload();
      const totalRecords =
        (snapshot.meta?.vehicles?.length || 0) +
        Object.values(snapshot.sections).reduce(
          (sum, sec) => sum + (Array.isArray(sec.items) ? sec.items.length : 0),
          0
        );

      const record = await uploadPortalBackupToDrive({
        accessToken: token,
        payload: snapshot,
        triggerType: 'manual',
        triggeredBy: userEmail,
        totalRecords,
      });

      await appendLocalBackupRecord(record);
      setBackupMessage(
        `Backup penuh berhasil diunggah ke Google Drive (${record.fileName}).`
      );
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) {
        clearDriveAccessToken();
        setHasDriveToken(false);
      }
      setBackupMessage(
        err instanceof Error ? err.message : 'Gagal mengunggah backup ke Google Drive.'
      );
    } finally {
      setBackingUp(false);
    }
  }, [appendLocalBackupRecord, userEmail]);

  const handleReconnectDriveOAuth = async () => {
    try {
      const res = await signInWithGoogleOAuth();
      setHasDriveToken(Boolean(res.accessToken));
      if (res.accessToken) {
        setBackupMessage('Token Google Drive OAuth 2.0 siap untuk upload manual.');
      }
    } catch (err) {
      setBackupMessage(
        err instanceof Error ? err.message : 'Otorisasi Google Drive dibatalkan.'
      );
    }
  };

  const handleDownloadLocalBackup = async () => {
    setBackingUp(true);
    setBackupMessage('Menyiapkan & mengompres file buku offline (.json.gz)...');
    try {
      const snapshot = await exportLocalSnapshotPayload();
      const rec = await downloadLocalJsonBackup(snapshot, userEmail);
      await appendLocalBackupRecord(rec);
      setBackupMessage(
        `File buku cadangan berhasil disimpan (${rec.fileName} · ${formatBackupByteSize(
          rec.sizeBytes
        )}). Simpan berkas ini di app Files perangkat sebagai buku cadangan.`
      );
    } catch (err) {
      setBackupMessage(
        err instanceof Error ? err.message : 'Gagal membuat file buku cadangan.'
      );
    } finally {
      setBackingUp(false);
    }
  };

  const handleShareLocalBackup = async () => {
    setBackingUp(true);
    setPendingShareFile(null);
    setBackupMessage('Menyiapkan berkas .json.gz untuk AirDrop / menu berbagi...');
    try {
      const snapshot = await exportLocalSnapshotPayload();
      const { file, blob, record } = await buildLocalBackupFile(snapshot, userEmail);
      const outcome = await triggerNativeFileShare(file);

      if (outcome === 'shared') {
        await appendLocalBackupRecord(record);
        setBackupMessage(
          `Berkas "${record.fileName}" (${formatBackupByteSize(
            record.sizeBytes
          )}) telah dibagikan lewat AirDrop / Share Sheet.`
        );
      } else if (outcome === 'needs_gesture') {
        setPendingShareFile(file);
        setBackupMessage(
          `Berkas "${record.fileName}" siap. Ketuk tombol hijau "Ketuk Sekali Lagi untuk Buka AirDrop" untuk membuka AirDrop.`
        );
      } else if (outcome === 'unsupported') {
        triggerBrowserBlobDownload(blob, record.fileName);
        await appendLocalBackupRecord(record);
        setBackupMessage(
          `Browser ini belum mendukung AirDrop / Share Sheet langsung. Berkas "${record.fileName}" otomatis diunduh agar dapat dikirim manual.`
        );
      } else {
        setBackupMessage('Berbagi via AirDrop / Share Sheet dibatalkan.');
      }
    } catch (err) {
      setBackupMessage(
        err instanceof Error ? err.message : 'Gagal menyiapkan berkas untuk AirDrop / Share.'
      );
    } finally {
      setBackingUp(false);
    }
  };

  const handleRetryPendingShare = async () => {
    if (!pendingShareFile) return;
    const target = pendingShareFile;
    setPendingShareFile(null);
    const outcome = await triggerNativeFileShare(target);
    if (outcome === 'shared') {
      setBackupMessage(`Berkas "${target.name}" berhasil dibagikan lewat AirDrop / Share.`);
    } else if (outcome === 'unsupported') {
      triggerBrowserBlobDownload(target, target.name);
      setBackupMessage(`Menu Share tidak didukung; berkas "${target.name}" disimpan ke perangkat.`);
    } else if (outcome === 'cancelled') {
      setBackupMessage('Berbagi via AirDrop / Share Sheet dibatalkan.');
    }
  };

  const handleStartWifiShare = async () => {
    if (!isOnline || !authUser?.emailVerified) {
      setBackupMessage('Sambungkan ke Wi-Fi / internet terlebih dahulu untuk membuat kode transfer Wi-Fi.');
      return;
    }
    setBackingUp(true);
    setBackupMessage('Menyiapkan file & membuka kode Wi-Fi 6-digit...');
    try {
      if (wifiHostControllerRef.current) {
        await wifiHostControllerRef.current.stop();
        wifiHostControllerRef.current = null;
      }
      const snapshot = await exportLocalSnapshotPayload();
      const { file, record } = await buildLocalBackupFile(snapshot, userEmail);
      const controller = await startWifiShareHostSession({
        file,
        hostUid: activeUid,
        hostEmail: userEmail,
        adminEmails: activeAdminEmails,
        onStateChange: (state) => {
          setWifiShareState(state);
        },
      });
      wifiHostControllerRef.current = controller;
      setBackupMessage(
        `Sesi Wi-Fi aktif (${record.fileName} · ${formatBackupByteSize(
          record.sizeBytes
        )}). Minta Viewer memasukkan kode ${controller.sessionCode} di halaman Pilih Jenis Unit.`
      );
    } catch (err) {
      setBackupMessage(
        err instanceof Error ? err.message : 'Gagal membuat sesi kirim lewat Wi-Fi.'
      );
    } finally {
      setBackingUp(false);
    }
  };

  const handleStopWifiShare = async () => {
    if (wifiHostControllerRef.current) {
      await wifiHostControllerRef.current.stop();
      wifiHostControllerRef.current = null;
    }
    setWifiShareState(null);
    setBackupMessage('Sesi kirim via Wi-Fi telah ditutup.');
  };

  const handleSaveMacMiniConfig = async (params: {
    macMiniServerUrl: string;
    macMiniServerLabel: string;
    macMiniAccessToken: string;
  }) => {
    const baseMeta = portalMetaRef.current || createInitialPortalMeta(userEmail);
    const nextMeta: PortalMeta = {
      ...baseMeta,
      macMiniServerUrl: params.macMiniServerUrl.trim(),
      macMiniServerLabel: params.macMiniServerLabel.trim() || 'Server Mac Mini Bengkel',
      macMiniAccessToken: params.macMiniAccessToken.trim(),
      updatedBy: userEmail,
    };
    setPortalMeta(nextMeta);
    await saveLocalPortalMeta(nextMeta, false);
    if (isOnline && effectiveRole === 'editor' && authUser?.emailVerified) {
      await updatePortalConfig({
        portalTitle: nextMeta.portalTitle,
        subtitle: nextMeta.subtitle,
        vehicles: nextMeta.vehicles,
        macMiniServerUrl: nextMeta.macMiniServerUrl,
        macMiniServerLabel: nextMeta.macMiniServerLabel,
        macMiniAccessToken: nextMeta.macMiniAccessToken,
        adminEmails: activeAdminEmails,
      });
    }
  };

  const handleRestoreFromJsonFile = async (file: File) => {
    setRestoringBackupFile(true);
    setBackupMessage(`Membaca file buku "${file.name}" ke memori iPad...`);
    try {
      const parsedBook = await readBackupFileToSnapshot(file);
      const fallbackMeta =
        portalMetaRef.current || createInitialPortalMeta(DEFAULT_LOCAL_IPAD_EMAIL);
      await restoreLocalSnapshotBatch({
        meta: parsedBook.meta as Partial<PortalMeta> | null | undefined,
        sections: parsedBook.sections as Record<string, PortalSection<unknown>>,
        contributions: parsedBook.contributions as ViewerContribution[] | undefined,
        fallbackMeta,
        replaceSections: true,
      });
      await migrateAllStoredImagesToVector({ includeAssetPresets: false });
      await hydrateFromLocalStore();
      if (activeSectionIdRef.current) {
        setActiveSection(await loadLocalSectionById(activeSectionIdRef.current));
      }
      setBackupMessage(
        `Buku "${file.name}" (${formatBackupByteSize(
          file.size
        )}) berhasil dimuat ke memori iPad & siap dibaca offline.`
      );
    } catch (err) {
      setBackupMessage(
        err instanceof Error ? err.message : 'Gagal membaca berkas buku cadangan.'
      );
    } finally {
      setRestoringBackupFile(false);
    }
  };

  const handleReceiveFromWifiCode = async (code: string) => {
    if (!isOnline || !authUser?.emailVerified) {
      setBackupMessage('Perangkat harus tersambung ke Wi-Fi & terautentikasi untuk memakai kode Wi-Fi.');
      return;
    }
    setImportingFromServer(true);
    setWifiReceiveState(null);
    setBackupMessage(`Menyambung ke sesi Wi-Fi kode ${code}...`);
    try {
      const receivedFile = await receiveBackupViaWifiCode({
        sessionCode: code,
        viewerUid: activeUid,
        viewerEmail: userEmail,
        onProgress: (state) => {
          setWifiReceiveState(state);
        },
      });
      await handleRestoreFromJsonFile(receivedFile);
    } catch (err) {
      setBackupMessage(
        err instanceof Error ? err.message : 'Gagal menerima berkas melalui Wi-Fi.'
      );
    } finally {
      setImportingFromServer(false);
    }
  };

  const handleRestoreFromMacMini = async (overrideUrl?: string, overrideToken?: string) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setBackupMessage('Perangkat sedang offline. Sambungkan ke jaringan untuk mengimpor dari Server Mac mini.');
      return;
    }
    const targetUrl = (overrideUrl ?? portalMetaRef.current?.macMiniServerUrl ?? '').trim();
    const targetToken = (overrideToken ?? portalMetaRef.current?.macMiniAccessToken ?? '').trim();
    if (!targetUrl) {
      setBackupMessage('URL Server Mac mini belum diatur. Minta Editor mengisi URL Server di menu Pengaturan.');
      return;
    }
    setImportingFromServer(true);
    setBackupMessage('Mengunduh file katalog dari Server Mac mini...');
    try {
      const { fileName, sizeBytes, snapshot } = await importPortalBackupFromServerUrl({
        url: targetUrl,
        accessToken: targetToken,
      });
      const fallbackMeta = portalMetaRef.current || createInitialPortalMeta(userEmail);
      await restoreLocalSnapshotBatch({
        meta: snapshot.meta as Partial<PortalMeta> | null | undefined,
        sections: snapshot.sections as Record<string, PortalSection<unknown>>,
        contributions: snapshot.contributions as ViewerContribution[] | undefined,
        fallbackMeta,
        replaceSections: true,
      });
      await migrateAllStoredImagesToVector({ includeAssetPresets: false });
      await hydrateFromLocalStore();
      if (activeSectionIdRef.current) {
        setActiveSection(await loadLocalSectionById(activeSectionIdRef.current));
      }
      const okMsg = `Impor dari Server Mac mini selesai ("${fileName}" · ${formatBackupByteSize(
        sizeBytes
      )} · ${Object.keys(snapshot.sections).length} grup tersimpan offline).`;
      setBackupMessage(okMsg);
      setSyncStatusMessage(okMsg);
    } catch (err) {
      setBackupMessage(
        err instanceof Error ? err.message : 'Gagal mengimpor buku dari Server Mac mini.'
      );
    } finally {
      setImportingFromServer(false);
    }
  };

  const handleRestoreFromDrive = async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setBackupMessage('Perangkat sedang offline. Sambungkan ke internet untuk memulihkan backup dari Google Drive.');
      return;
    }
    setImportingFromServer(true);
    setBackupMessage('Menghubungkan ke Google Drive untuk memulihkan backup terbaru...');
    try {
      let token = getDriveAccessToken();
      if (!token) {
        const res = await signInWithGoogleOAuth();
        token = res.accessToken;
        setHasDriveToken(Boolean(token));
      }
      if (!token) {
        setBackupMessage(
          'Izin akses Google Drive belum diberikan. Pilih akun Google Editor dan izinkan akses Google Drive.'
        );
        return;
      }

      const { file, snapshot } = await restoreLatestPortalBackupFromDrive(token);
      const fallbackMeta =
        portalMetaRef.current || createInitialPortalMeta(userEmail);
      await restoreLocalSnapshotBatch({
        meta: snapshot.meta as Partial<PortalMeta> | null | undefined,
        sections: snapshot.sections as Record<string, PortalSection<unknown>>,
        contributions: snapshot.contributions as ViewerContribution[] | undefined,
        fallbackMeta,
        replaceSections: true,
      });
      await migrateAllStoredImagesToVector({ includeAssetPresets: false });
      await hydrateFromLocalStore();
      if (activeSectionIdRef.current) {
        setActiveSection(await loadLocalSectionById(activeSectionIdRef.current));
      }
      setBackupMessage(
        `Pemulihan dari Google Drive selesai ("${file.name}" · ${Object.keys(snapshot.sections).length} grup tersimpan offline).`
      );
      setSyncStatusMessage(
        `Pemulihan dari Google Drive selesai (${Object.keys(snapshot.sections).length} grup tersimpan di perangkat).`
      );
    } catch (err) {
      if (err instanceof DriveAuthExpiredError) {
        clearDriveAccessToken();
        setHasDriveToken(false);
      }
      setBackupMessage(
        err instanceof Error ? err.message : 'Gagal memulihkan data dari Google Drive.'
      );
    } finally {
      setImportingFromServer(false);
    }
  };

  const handleAddToPickList = async (
    bomItem: PartBomItem,
    groupCode: string,
    assemblyTitle: string
  ) => {
    const existingIdx = pickList.findIndex(
      (p) => p.partNumber === bomItem.partNumber && p.groupCode === groupCode
    );
    let next: PickListItem[];
    if (existingIdx >= 0) {
      next = pickList.map((p, idx) =>
        idx === existingIdx ? { ...p, quantity: p.quantity + 1 } : p
      );
    } else {
      next = [
        ...pickList,
        {
          id: `pick_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          partNumber: bomItem.partNumber,
          description: bomItem.description,
          groupCode,
          assemblyTitle,
          quantity: Math.max(1, Number(bomItem.qty) || 1),
          note: bomItem.note || '',
        },
      ];
    }
    setPickList(next);
    await saveLocalPickList(next);
    if (isOnline && authUser?.emailVerified) {
      void savePickListItems(activeUid, next).catch(() => undefined);
    }
  };

  const handleSaveSectionLocal = useCallback(
    async <T,>(params: {
      sectionId: string;
      sectionType: SectionType;
      groupCode: string;
      groupTitle: string;
      items: T[];
    }) => {
      const boundedItems = params.items.slice(0, 1000);
      const payloadBytes = estimateSectionPayloadBytes(boundedItems);
      if (payloadBytes > LOCAL_SECTION_SAFE_BYTE_LIMIT) {
        const mb = (payloadBytes / (1024 * 1024)).toFixed(1);
        const limitMb = Math.round(LOCAL_SECTION_SAFE_BYTE_LIMIT / (1024 * 1024));
        throw new Error(
          `Ukuran data grup ini (${mb} MB) melebihi batas penyimpanan aman per grup (${limitMb} MB) di IndexedDB iPad.`
        );
      }

      const prevSec =
        activeSectionRef.current?.id === params.sectionId ? activeSectionRef.current : null;
      const nextSec: PortalSection<unknown> = {
        id: params.sectionId,
        sectionType: params.sectionType,
        groupCode: params.groupCode.slice(0, 16),
        groupTitle: params.groupTitle.trim().slice(0, 120),
        items: boundedItems as unknown[],
        updatedBy: userEmail,
        adminEmails: activeAdminEmails,
        createdAt: prevSec?.createdAt,
        updatedAt: new Date().toISOString(),
      };

      try {
        await saveLocalPortalSection(params.sectionId, nextSec, false);
        const storedSec = await loadLocalSectionById(params.sectionId);
        if (activeSectionIdRef.current === params.sectionId) {
          setActiveSection(storedSec || nextSec);
        }

        // Keep lightweight summary & parts text catalog synced without retaining full blobs
        const scopeItems = boundedItems.map((it) => {
          const rec = (it || {}) as {
            vehicleIds?: string[];
            includeVins?: string[];
            excludeVins?: string[];
          };
          return {
            vehicleIds: Array.isArray(rec.vehicleIds) ? rec.vehicleIds : undefined,
            includeVins: Array.isArray(rec.includeVins) ? rec.includeVins : undefined,
            excludeVins: Array.isArray(rec.excludeVins) ? rec.excludeVins : undefined,
          };
        });
        setSectionSummaries((prev) => ({
          ...prev,
          [params.sectionId]: {
            id: params.sectionId,
            sectionType: nextSec.sectionType,
            groupCode: nextSec.groupCode,
            groupTitle: nextSec.groupTitle,
            items: scopeItems,
            updatedBy: nextSec.updatedBy,
            adminEmails: nextSec.adminEmails,
            createdAt: nextSec.createdAt,
            updatedAt: nextSec.updatedAt,
          },
        }));

        if (params.sectionId.startsWith('parts_') && params.sectionType === 'parts') {
          const sourceItems = ((storedSec?.items as PartAssembly[] | undefined) ||
            (boundedItems as PartAssembly[]));
          setPartsCatalogSections((prev) => ({
            ...prev,
            [params.sectionId]: {
              id: params.sectionId,
              sectionType: 'parts',
              groupCode: nextSec.groupCode,
              groupTitle: nextSec.groupTitle,
              items: sourceItems.map((asm) => ({
                id: asm.id,
                subgroupCode: asm.subgroupCode,
                title: asm.title,
                vehicleIds: Array.isArray(asm.vehicleIds) ? asm.vehicleIds : [],
                includeVins: asm.includeVins,
                excludeVins: asm.excludeVins,
                diagramUrl:
                  typeof asm.diagramUrl === 'string' && asm.diagramUrl.length <= 512
                    ? asm.diagramUrl
                    : '',
                diagramCaption: '',
                hotspots: [],
                bom: Array.isArray(asm.bom) ? asm.bom : [],
                updatedAtIso: asm.updatedAtIso || '',
              })),
              updatedBy: nextSec.updatedBy,
              adminEmails: nextSec.adminEmails,
            },
          }));
        }

        // Best-effort cloud sync for small payloads when Editor is online
        if (
          isOnline &&
          effectiveRole === 'editor' &&
          authUser?.emailVerified &&
          payloadBytes <= SECTION_SAFE_BYTE_LIMIT
        ) {
          void savePortalSectionItems({
            sectionId: params.sectionId,
            sectionType: params.sectionType,
            groupCode: nextSec.groupCode,
            groupTitle: nextSec.groupTitle,
            items: boundedItems,
            adminEmails: activeAdminEmails,
          }).catch(() => undefined);
        }

        setSyncStatusMessage('Tersimpan offline di penyimpanan lokal iPad.');
        window.setTimeout(() => setSyncStatusMessage(null), 2500);
      } catch (localErr) {
        const msg =
          localErr instanceof Error ? localErr.message : 'Gagal menyimpan data ke memori iPad.';
        setSyncStatusMessage(`Peringatan penyimpanan lokal: ${msg}`);
        throw new Error(msg);
      }
    },
    [userEmail, isOnline, effectiveRole, authUser?.emailVerified, activeAdminEmails]
  );

  const handleSaveMetaLocal = useCallback(
    async (params: {
      portalTitle: string;
      subtitle: string;
      vehicles: VehicleModel[];
      mainGroups?: MainGroupDef[];
    }) => {
      const baseMeta =
        portalMetaRef.current || createInitialPortalMeta(userEmail);
      const nextMainGroups =
        Array.isArray(params.mainGroups) && params.mainGroups.length > 0
          ? params.mainGroups.slice(0, 60)
          : baseMeta.mainGroups;
      const nextMeta: PortalMeta = {
        ...baseMeta,
        portalTitle: params.portalTitle.trim().slice(0, 100),
        subtitle: params.subtitle.trim().slice(0, 120),
        vehicles: params.vehicles.slice(0, 200),
        ...(nextMainGroups ? { mainGroups: nextMainGroups } : {}),
        adminEmails: activeAdminEmails,
        updatedBy: userEmail,
      };

      setPortalMeta(nextMeta);
      try {
        await saveLocalPortalMeta(nextMeta, false);
        if (isOnline && effectiveRole === 'editor' && authUser?.emailVerified) {
          void updatePortalConfig({
            portalTitle: nextMeta.portalTitle,
            subtitle: nextMeta.subtitle,
            vehicles: nextMeta.vehicles,
            mainGroups: nextMeta.mainGroups,
            adminEmails: activeAdminEmails,
          }).catch(() => undefined);
        }
        setSyncStatusMessage('Perubahan portal & sub-menu tersimpan offline di iPad.');
        window.setTimeout(() => setSyncStatusMessage(null), 2500);
      } catch (localErr) {
        const msg =
          localErr instanceof Error ? localErr.message : 'Gagal menyimpan armada ke memori iPad.';
        setSyncStatusMessage(`Peringatan penyimpanan lokal: ${msg}`);
        throw new Error(msg);
      }
    },
    [userEmail, activeAdminEmails, isOnline, effectiveRole, authUser?.emailVerified]
  );

  const handleSaveMainGroups = useCallback(
    async (nextGroups: MainGroupDef[]) => {
      const base = portalMetaRef.current || createInitialPortalMeta(userEmail);
      await handleSaveMetaLocal({
        portalTitle: base.portalTitle,
        subtitle: base.subtitle,
        vehicles: base.vehicles,
        mainGroups: nextGroups,
      });
    },
    [userEmail, handleSaveMetaLocal]
  );

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const res = await signInWithGoogleOAuth();
      setHasDriveToken(Boolean(res.accessToken));
      setExplicitSignOut(false);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Login Google dibatalkan atau gagal.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleEmailPasswordSignIn = async (email: string, password: string) => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithEmailPassword(email, password);
      setExplicitSignOut(false);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Email atau kata sandi tidak valid.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    if (wifiHostControllerRef.current) {
      await wifiHostControllerRef.current.stop().catch(() => undefined);
      wifiHostControllerRef.current = null;
    }
    setWifiShareState(null);
    setWifiReceiveState(null);
    setPendingShareFile(null);
    setBackupMessage(null);
    setMyGrant(null);
    setAllGrants([]);
    setGrantChecked(false);
    setOfflineSessionUnlocked(false);
    setExplicitSignOut(true);
    setCachedSession(null);
    setAuthError(null);
    setUnitGatePassed(false);
    setSelectedVehicleId('all');
    setActiveVinFilter('');
    setSelectedAssemblyId(null);
    setActiveModule('parts');
    autoServerRecoveredRef.current = false;
    metaConfigSyncedRef.current = false;
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(TAB_NAV_STORAGE_KEY);
        window.localStorage.removeItem(TAB_NAV_STORAGE_KEY);
      } catch {
        // Ignore storage access errors
      }
    }
    await saveLocalSession(null, true).catch(() => undefined);
    await signOutPortal().catch(() => undefined);
  };

  const handleUpsertAccessGrant = async (params: {
    email: string;
    displayName: string;
    department: string;
    role: UserRole;
    status: AccountStatus;
    permissions: RolePermissions;
    notes: string;
    createEmailPassword?: string;
  }): Promise<string | void> => {
    let authProvisioned = false;
    let provisionMsg: string | undefined;
    if (params.createEmailPassword) {
      const res = await provisionViewerEmailPasswordAccount({
        email: params.email,
        password: params.createEmailPassword,
        displayName: params.displayName,
      });
      authProvisioned = res.provisioned;
      provisionMsg = res.message;
    }

    await upsertAccessGrant({
      email: params.email,
      displayName: params.displayName,
      department: params.department,
      role: params.role,
      status: params.status,
      permissions: params.permissions,
      authProvisioned,
      notes: params.notes,
      adminEmails: activeAdminEmails,
    });

    if (provisionMsg) {
      return `Izin RBAC tersimpan. Catatan Auth: ${provisionMsg}`;
    }
    if (params.createEmailPassword && authProvisioned) {
      return `Akun ${params.email} berhasil dibuat & email verifikasi telah dikirim.`;
    }
  };

  const rawMeta: PortalMeta =
    portalMeta || createInitialPortalMeta(userEmail);
  const effectiveMeta: PortalMeta =
    rawMeta.portalTitle === 'MultiWeb Fleet Portal'
      ? { ...rawMeta, portalTitle: 'Portal SS9' }
      : rawMeta;

  // Pintu 1: Autentikasi Online Pertama Kali (Editor vs Viewer RBAC) + Lanjut Offline Setelah Masuk
  if (!isAuthorized) {
    return (
      <>
        <LoginGate
          user={authUser}
          authLoading={!localHydrated || (authLoading && (isOnline || !canContinueOffline))}
          needsEmailVerification={needsEmailVerification}
          accessDeniedReason={accessDeniedReason}
          signingIn={signingIn}
          authError={authError}
          isOnline={isOnline}
          cachedOfflineEmail={cachedSession?.email || null}
          cachedOfflineRoleLabel={cachedSession ? formatRoleLabel(cachedSession.role) : null}
          canContinueOffline={canContinueOffline}
          onContinueOffline={() => setOfflineSessionUnlocked(true)}
          onGoogleSignIn={() => void handleGoogleSignIn()}
          onEmailPasswordSignIn={handleEmailPasswordSignIn}
          onSendPasswordReset={sendPortalPasswordReset}
          onResendVerification={resendCurrentVerificationEmail}
          onReloadUser={async () => {
            const refreshed = await reloadCurrentUser();
            if (refreshed) {
              setAuthUser({ ...refreshed } as User);
            }
          }}
          onSignOut={() => void handleSignOut()}
          onRetryCheck={() => setGrantRecheckNonce((n) => n + 1)}
        />
        <OfflineIndicator />
      </>
    );
  }

  // Pintu 2: Identifikasi Jenis Unit & VIN sebelum masuk ke isi konten aplikasi
  if (!unitGatePassed) {
    return (
      <>
        <UnitVinGate
          portalTitle={effectiveMeta.portalTitle}
          userEmail={userEmail}
          role={effectiveRole}
          isOnline={isOnline}
          dataLoading={!localHydrated && !portalMeta}
          vehicles={effectiveMeta.vehicles}
          sections={sectionSummaries as unknown as Record<string, PortalSection<unknown>>}
          initialVehicleId={selectedVehicleId !== 'all' ? selectedVehicleId : 'none'}
          initialVin={activeVinFilter}
          onEnterWithUnit={({ vehicle, vin }) => {
            setSelectedVehicleId(vehicle.id);
            setActiveVinFilter(vin);
            setUnitGatePassed(true);
          }}
          onEnterAllForEditor={() => {
            setSelectedVehicleId('all');
            setActiveVinFilter('');
            setUnitGatePassed(true);
          }}
          onSignOut={() => void handleSignOut()}
          isPlaceholderData={isPlaceholderLocalData || localDbLoadError}
          importingFromServer={importingFromServer}
          restoringFile={restoringBackupFile}
          recoveryMessage={
            localDbLoadError
              ? 'Penyimpanan lokal perangkat gagal diakses/sedang sibuk. Coba muat ulang halaman atau pulihkan dari Google Drive / file buku.'
              : backupMessage
          }
          macMiniServerUrl={effectiveMeta.macMiniServerUrl}
          macMiniServerLabel={effectiveMeta.macMiniServerLabel}
          wifiReceiveState={wifiReceiveState}
          onReceiveFromWifiCode={handleReceiveFromWifiCode}
          onRestoreFromMacMini={handleRestoreFromMacMini}
          onRestoreFromDrive={effectiveRole === 'editor' ? handleRestoreFromDrive : undefined}
          onRestoreFromJsonFile={handleRestoreFromJsonFile}
        />
        <OfflineIndicator />
      </>
    );
  }

  const canEdit = effectiveRole === 'editor' && isEditMode;
  const canUsePickList = effectiveRole === 'editor' || effectivePermissions.canUsePickList;
  const canContribute = effectiveRole === 'editor' || effectivePermissions.canContributeNotes;
  const canPrintExport = effectiveRole === 'editor' || effectivePermissions.canPrintExport;

  const manuals = (
    activeSection?.id === 'manuals' ? activeSection.items : []
  ) as ManualEntry[];
  const maintenance = (
    activeSection?.id === 'maintenance' ? activeSection.items : []
  ) as MaintenanceSchedule[];
  const wiring = (
    activeSection?.id === 'wiring' ? activeSection.items : []
  ) as WiringDiagram[];
  const faultCodes = (
    activeSection?.id === 'fault_codes' ? activeSection.items : []
  ) as FaultCodeEntry[];
  const bulletins = (
    activeSection?.id === 'bulletins' ? activeSection.items : []
  ) as ServiceBulletin[];
  const flatRates = (
    activeSection?.id === 'flat_rates' ? activeSection.items : []
  ) as FlatRateEntry[];
  const backupHistory = (
    activeSection?.id === 'backup_history' ? activeSection.items : []
  ) as BackupRecord[];

  const mobileNavItems: Array<{ key: ModuleKey; label: string; icon: React.ReactNode }> = [
    ...(isModuleAllowed('parts')
      ? [{ key: 'parts' as ModuleKey, label: 'Spare Parts (00–20)', icon: <Layers className="w-4 h-4" /> }]
      : []),
    ...(isModuleAllowed('manuals')
      ? [{ key: 'manuals' as ModuleKey, label: 'Workshop Manuals', icon: <BookOpen className="w-4 h-4" /> }]
      : []),
    ...(isModuleAllowed('maintenance')
      ? [{ key: 'maintenance' as ModuleKey, label: 'Maintenance', icon: <CalendarClock className="w-4 h-4" /> }]
      : []),
    ...(isModuleAllowed('wiring')
      ? [{ key: 'wiring' as ModuleKey, label: 'Wiring Diagrams', icon: <Zap className="w-4 h-4" /> }]
      : []),
    ...(isModuleAllowed('fault_codes')
      ? [{ key: 'fault_codes' as ModuleKey, label: 'Fault Codes (DTC)', icon: <Cpu className="w-4 h-4" /> }]
      : []),
    ...(isModuleAllowed('bulletins')
      ? [{ key: 'bulletins' as ModuleKey, label: 'Service Bulletins', icon: <FileText className="w-4 h-4" /> }]
      : []),
    ...(isModuleAllowed('flat_rates')
      ? [{ key: 'flat_rates' as ModuleKey, label: 'Flat Rate Times', icon: <Timer className="w-4 h-4" /> }]
      : []),
    ...(canUsePickList
      ? [{ key: 'picklist' as ModuleKey, label: `Pick List (${pickList.length})`, icon: <ClipboardList className="w-4 h-4" /> }]
      : []),
    ...(canContribute
      ? [{ key: 'contributions' as ModuleKey, label: 'Catatan Lapangan', icon: <MessageSquarePlus className="w-4 h-4" /> }]
      : []),
    ...(canEdit
      ? [{ key: 'editor_control' as ModuleKey, label: 'Backup & Kelola iPad', icon: <Settings className="w-4 h-4" /> }]
      : []),
  ];

  const hasAnyAccessibleView =
    effectiveRole === 'editor' ||
    effectivePermissions.allowedModules.length > 0 ||
    canUsePickList ||
    canContribute;

  return (
    <>
    <div id="portal-screen-shell" className="h-[100dvh] overflow-hidden bg-[#F4F6F9] flex flex-col print-expand">
      <TopHeader
        portalTitle={effectiveMeta.portalTitle}
        userEmail={userEmail}
        role={effectiveRole}
        permissions={effectivePermissions}
        canEdit={canEdit}
        isEditMode={isEditMode}
        onToggleEditMode={() => {
          setIsEditMode((prev) => {
            const next = !prev;
            if (!next && activeModule === 'editor_control') {
              setActiveModule(effectivePermissions.allowedModules[0] || 'parts');
            }
            return next;
          });
        }}
        activeModule={activeModule}
        onSelectModule={(m) => {
          setActiveModule(m);
          setMobileMenuOpen(false);
        }}
        vehicles={effectiveMeta.vehicles}
        selectedVehicleId={selectedVehicleId}
        activeVin={activeVinFilter}
        allowAllModelsDropdown={effectiveRole === 'editor' && isEditMode}
        onOpenUnitVinGate={() => setUnitGatePassed(false)}
        onSelectVehicleId={(id) => {
          setSelectedVehicleId(id);
          if (id === 'all') setActiveVinFilter('');
        }}
        onSaveVehicles={async (nextVehicles) => {
          await handleSaveMetaLocal({
            portalTitle: effectiveMeta.portalTitle,
            subtitle: effectiveMeta.subtitle,
            vehicles: nextVehicles,
          });
        }}
        globalQuery={globalQuery}
        onChangeGlobalQuery={setGlobalQuery}
        pickListCount={pickList.length}
        onSignOut={() => void handleSignOut()}
        mobileMenuOpen={mobileMenuOpen}
        onToggleMobileMenu={() => setMobileMenuOpen((v) => !v)}
        offlineImageUrls={allPortalImageUrls}
        syncStatusMessage={syncStatusMessage}
        onDismissSyncMessage={() => setSyncStatusMessage(null)}
        isOfflineOnlyMode={!isOnline}
      />

      {(isPlaceholderLocalData || localDbLoadError) && !placeholderBannerDismissed && (
        <div className="bg-amber-50 border-b border-amber-200 px-3 lg:px-4 py-2 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2 no-print">
          <span>
            {localDbLoadError
              ? 'Penyimpanan lokal iPad sedang sibuk. Muat ulang penyimpanan atau pulihkan data Anda:'
              : 'Menampilkan data contoh bawaan. Pulihkan data Anda dari Google Drive atau file buku cadangan:'}
          </span>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {localDbLoadError && (
              <button
                type="button"
                onClick={() => void hydrateFromLocalStore()}
                className="px-2.5 py-1 rounded bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 font-semibold cursor-pointer"
              >
                Muat Ulang Penyimpanan
              </button>
            )}
            {effectiveRole === 'editor' && (
              <button
                type="button"
                disabled={importingFromServer}
                onClick={() => void handleRestoreFromDrive()}
                className="px-2.5 py-1 rounded bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white font-semibold cursor-pointer"
              >
                {importingFromServer ? 'Memulihkan dari Drive...' : 'Pulihkan dari Google Drive'}
              </button>
            )}
            <label className="px-2.5 py-1 rounded bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 font-semibold cursor-pointer">
              <span>{restoringBackupFile ? 'Memuat Buku...' : 'Buka File Buku'}</span>
              <input
                type="file"
                disabled={restoringBackupFile}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void handleRestoreFromJsonFile(file);
                }}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={() => setPlaceholderBannerDismissed(true)}
              className="px-2 py-1 text-amber-800 hover:underline cursor-pointer"
            >
              Tutup
            </button>
          </div>
        </div>
      )}

      {/* Responsive Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-3 space-y-1 no-print">
          {mobileNavItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setActiveModule(item.key);
                setMobileMenuOpen(false);
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium min-h-[44px] cursor-pointer ${
                activeModule === item.key
                  ? 'bg-[#041E42] text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Main Content Workspace (Bounded 100dvh Full-Bleed Shell for Independent Pane Scrolling) */}
      <main className="flex-1 min-h-0 w-full px-0 py-0 overflow-hidden flex flex-col print-expand">
        {!hasAnyAccessibleView ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-lg mx-auto my-8">
            <ShieldAlert className="w-10 h-10 text-amber-600 mx-auto" />
            <h2 className="mt-3 text-base font-bold text-slate-900">
              Belum Ada Modul yang Diizinkan untuk Akun Anda
            </h2>
            <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
              Editor belum mencentang izin modul untuk peran RBAC Anda. Hubungi Editor untuk membuka akses modul yang diperlukan.
            </p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex items-stretch bg-white print-expand">
            {/* Scania Left Main Menu: Expanded (Icon + Label) -> Collapses to Icon-Only on Click & Opens Sub-Menu */}
            <aside
              aria-label="Menu Utama Portal SS9"
              className={`hidden lg:flex shrink-0 bg-white border-r border-slate-200 flex-col justify-between transition-[width] duration-150 select-none no-print ${
                menuExpanded ? 'w-52' : 'w-12'
              }`}
            >
              <div className="py-1 flex-1 overflow-y-auto divide-y divide-slate-100/70">
                {(
                  [
                    ...(isModuleAllowed('parts')
                      ? [
                          {
                            key: 'parts' as ModuleKey,
                            label: 'Spare parts',
                            icon: <Layers className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                    ...(isModuleAllowed('maintenance')
                      ? [
                          {
                            key: 'maintenance' as ModuleKey,
                            label: 'Maintenance',
                            icon: <CalendarClock className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                    ...(isModuleAllowed('manuals')
                      ? [
                          {
                            key: 'manuals' as ModuleKey,
                            label: 'Workshop Manuals',
                            icon: <Wrench className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                    ...(isModuleAllowed('wiring')
                      ? [
                          {
                            key: 'wiring' as ModuleKey,
                            label: 'Wiring Diagrams',
                            icon: <Zap className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                    ...(isModuleAllowed('bulletins')
                      ? [
                          {
                            key: 'bulletins' as ModuleKey,
                            label: 'Service Bulletins (Ti)',
                            icon: <FileText className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                    ...(isModuleAllowed('fault_codes')
                      ? [
                          {
                            key: 'fault_codes' as ModuleKey,
                            label: 'Fault Codes (DTC)',
                            icon: <Cpu className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                    ...(isModuleAllowed('flat_rates')
                      ? [
                          {
                            key: 'flat_rates' as ModuleKey,
                            label: 'Flat Rate Times',
                            icon: <Timer className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                    ...(canContribute
                      ? [
                          {
                            key: 'contributions' as ModuleKey,
                            label: 'Catatan Lapangan',
                            icon: <MessageSquarePlus className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                    ...(canEdit
                      ? [
                          {
                            key: 'editor_control' as ModuleKey,
                            label: 'Backup & Kelola iPad',
                            icon: <Settings className="w-[18px] h-[18px] shrink-0" />,
                          },
                        ]
                      : []),
                  ] as const
                ).map((railItem) => {
                  const isActive = activeModule === railItem.key;
                  return (
                    <button
                      key={railItem.key}
                      type="button"
                      title={railItem.label}
                      aria-label={railItem.label}
                      onClick={() => {
                        setActiveModule(railItem.key);
                        setMenuExpanded(false);
                        setOpenTreeSignal((n) => n + 1);
                      }}
                      className={`relative w-full h-11 flex items-center transition-colors cursor-pointer ${
                        menuExpanded ? 'px-3.5 gap-3 justify-start' : 'justify-center px-0'
                      } ${
                        isActive
                          ? 'bg-[#EEF2F6] text-[#041E42] font-semibold'
                          : 'text-slate-700 hover:bg-slate-50 hover:text-[#041E42]'
                      }`}
                    >
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#041E42]"
                        />
                      )}
                      {railItem.icon}
                      {menuExpanded && (
                        <span className="text-xs truncate whitespace-nowrap">{railItem.label}</span>
                      )}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setMenuExpanded((v) => !v)}
                title={menuExpanded ? 'Ringkas ke Ikon Saja' : 'Tampilkan Nama Menu'}
                className={`h-9 border-t border-slate-200 flex items-center text-slate-600 hover:bg-slate-50 hover:text-[#041E42] shrink-0 cursor-pointer ${
                  menuExpanded ? 'px-3.5 justify-between text-[11px] font-semibold' : 'justify-center'
                }`}
              >
                {menuExpanded ? (
                  <>
                    <span>Ringkas Menu</span>
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </>
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
            </aside>

            <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden print-expand">
            {activeModule === 'parts' && isModuleAllowed('parts') && (
              <PartsExplorer
                selectedGroupCode={selectedGroupCode}
                onSelectGroupCode={(code) => {
                  setSelectedGroupCode(code);
                }}
                mainGroups={activeMainGroups}
                onSaveMainGroups={handleSaveMainGroups}
                sectionsMap={partsSectionsMap}
                vehicles={effectiveMeta.vehicles}
                selectedVehicleId={selectedVehicleId}
                activeVin={activeVinFilter}
                globalQuery={globalQuery}
                onSearchPartNumber={(q) => setGlobalQuery(q)}
                canEdit={canEdit}
                canUsePickList={canUsePickList}
                openTreeSignal={openTreeSignal}
                selectedAssemblyId={selectedAssemblyId}
                onSelectAssemblyId={setSelectedAssemblyId}
                partDeepLink={partDeepLink}
                onSaveGroupAssemblies={async (code, title, items) => {
                  await handleSaveSectionLocal({
                    sectionId: `parts_${code}`,
                    sectionType: 'parts',
                    groupCode: code,
                    groupTitle: title,
                    items,
                  });
                }}
                onAddToPickList={handleAddToPickList}
              />
            )}

            {activeModule === 'manuals' && isModuleAllowed('manuals') && (
              <ManualsView
                items={manuals}
                vehicles={effectiveMeta.vehicles}
                mainGroups={activeMainGroups}
                onSaveMainGroups={handleSaveMainGroups}
                selectedVehicleId={selectedVehicleId}
                activeVin={activeVinFilter}
                globalQuery={globalQuery}
                canEdit={canEdit}
                canPrintExport={canPrintExport}
                openTreeSignal={openTreeSignal}
                onSave={async (next) => {
                  await handleSaveSectionLocal({
                    sectionId: 'manuals',
                    sectionType: 'manuals',
                    groupCode: 'WM',
                    groupTitle: 'Workshop Manuals & Torques',
                    items: next,
                  });
                }}
              />
            )}

            {(activeModule === 'maintenance' ||
              activeModule === 'fault_codes' ||
              activeModule === 'bulletins' ||
              activeModule === 'flat_rates' ||
              activeModule === 'picklist' ||
              activeModule === 'contributions' ||
              activeModule === 'editor_control') && (
              <div className="bg-white p-4 lg:p-5 flex-1 min-h-0 overflow-y-auto print-expand">
                {activeModule === 'maintenance' && isModuleAllowed('maintenance') && (
                  <MaintenanceView
                    items={maintenance}
                    vehicles={effectiveMeta.vehicles}
                    selectedVehicleId={selectedVehicleId}
                    activeVin={activeVinFilter}
                    globalQuery={globalQuery}
                    canEdit={canEdit}
                    onSave={async (next) => {
                      await handleSaveSectionLocal({
                        sectionId: 'maintenance',
                        sectionType: 'maintenance',
                        groupCode: 'MNT',
                        groupTitle: 'Maintenance Schedules',
                        items: next,
                      });
                    }}
                  />
                )}

                {activeModule === 'fault_codes' && isModuleAllowed('fault_codes') && (
                  <FaultCodesView
                    items={faultCodes}
                    vehicles={effectiveMeta.vehicles}
                    selectedVehicleId={selectedVehicleId}
                    activeVin={activeVinFilter}
                    globalQuery={globalQuery}
                    canEdit={canEdit}
                    partCatalogIndex={partCatalog.index}
                    availableParts={partCatalog.list}
                    onNavigateToPart={handleNavigateToPart}
                    onSave={async (next) => {
                      await handleSaveSectionLocal({
                        sectionId: 'fault_codes',
                        sectionType: 'fault_codes',
                        groupCode: 'DTC',
                        groupTitle: 'Diagnostic Fault Codes',
                        items: next,
                      });
                    }}
                  />
                )}

                {activeModule === 'bulletins' && isModuleAllowed('bulletins') && (
                  <BulletinsView
                    items={bulletins}
                    vehicles={effectiveMeta.vehicles}
                    selectedVehicleId={selectedVehicleId}
                    activeVin={activeVinFilter}
                    globalQuery={globalQuery}
                    canEdit={canEdit}
                    partCatalogIndex={partCatalog.index}
                    availableParts={partCatalog.list}
                    onNavigateToPart={handleNavigateToPart}
                    onSave={async (next) => {
                      await handleSaveSectionLocal({
                        sectionId: 'bulletins',
                        sectionType: 'bulletins',
                        groupCode: 'TSI',
                        groupTitle: 'Service Bulletins & Campaigns',
                        items: next,
                      });
                    }}
                  />
                )}

                {activeModule === 'flat_rates' && isModuleAllowed('flat_rates') && (
                  <FlatRatesView
                    items={flatRates}
                    vehicles={effectiveMeta.vehicles}
                    mainGroups={activeMainGroups}
                    selectedVehicleId={selectedVehicleId}
                    activeVin={activeVinFilter}
                    globalQuery={globalQuery}
                    canEdit={canEdit}
                    onSave={async (next) => {
                      await handleSaveSectionLocal({
                        sectionId: 'flat_rates',
                        sectionType: 'flat_rates',
                        groupCode: 'FRT',
                        groupTitle: 'Flat Rate Standard Times',
                        items: next,
                      });
                    }}
                  />
                )}

                {activeModule === 'picklist' && canUsePickList && (
                  <PickListView
                    items={pickList}
                    canPrintExport={canPrintExport}
                    onUpdateItems={async (next) => {
                      setPickList(next);
                      await saveLocalPickList(next);
                      if (isOnline && authUser?.emailVerified) {
                        void savePickListItems(activeUid, next).catch(() => undefined);
                      }
                    }}
                  />
                )}

                {activeModule === 'contributions' && canContribute && (
                  <FieldContributionsView
                    items={contributions}
                    vehicles={effectiveMeta.vehicles}
                    selectedVehicleId={selectedVehicleId}
                    activeVin={activeVinFilter}
                    globalQuery={globalQuery}
                    currentUid={activeUid}
                    isEditor={canEdit}
                    canContribute={canContribute}
                    partCatalogIndex={partCatalog.index}
                    availableParts={partCatalog.list}
                    onNavigateToPart={handleNavigateToPart}
                    onCreate={async (params) => {
                      const nowIso = new Date().toISOString();
                      const created: ViewerContribution = {
                        id: `contrib_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                        authorUid: activeUid,
                        authorEmail: userEmail,
                        authorName: activeDisplayName,
                        vehicleId: params.vehicleId,
                        vin: params.vin,
                        targetModule: params.targetModule,
                        targetCode: params.targetCode,
                        targetTitle: params.targetTitle,
                        note: params.note,
                        relatedPartNumbers: params.relatedPartNumbers,
                        imageUrl: params.imageUrl,
                        imageCaption: params.imageCaption,
                        status: 'open',
                        adminEmails: activeAdminEmails,
                        createdAt: nowIso,
                        updatedAt: nowIso,
                      };
                      const next = [created, ...contributionsRef.current];
                      setContributions(next);
                      await saveLocalContributions(next);
                      if (isOnline && authUser?.emailVerified) {
                        void createViewerContribution({
                          authorUid: activeUid,
                          authorName: activeDisplayName,
                          vehicleId: params.vehicleId,
                          vin: params.vin,
                          targetModule: params.targetModule,
                          targetCode: params.targetCode,
                          targetTitle: params.targetTitle,
                          note: params.note,
                          relatedPartNumbers: params.relatedPartNumbers,
                          imageUrl: params.imageUrl,
                          imageCaption: params.imageCaption,
                          adminEmails: activeAdminEmails,
                        }).catch(() => undefined);
                      }
                    }}
                    onUpdate={async (params) => {
                      const nowIso = new Date().toISOString();
                      const next = contributionsRef.current.map((item) =>
                        item.id === params.id
                          ? {
                              ...item,
                              vehicleId: params.vehicleId,
                              vin: params.vin,
                              targetModule: params.targetModule,
                              targetCode: params.targetCode,
                              targetTitle: params.targetTitle,
                              note: params.note,
                              relatedPartNumbers: params.relatedPartNumbers,
                              imageUrl: params.imageUrl,
                              imageCaption: params.imageCaption,
                              status: params.status ?? item.status,
                              updatedAt: nowIso,
                            }
                          : item
                      );
                      setContributions(next);
                      await saveLocalContributions(next);
                      if (isOnline && authUser?.emailVerified) {
                        void updateViewerContribution({
                          id: params.id,
                          vehicleId: params.vehicleId,
                          vin: params.vin,
                          targetModule: params.targetModule,
                          targetCode: params.targetCode,
                          targetTitle: params.targetTitle,
                          note: params.note,
                          relatedPartNumbers: params.relatedPartNumbers,
                          imageUrl: params.imageUrl,
                          imageCaption: params.imageCaption,
                          status: params.status ?? 'open',
                          adminEmails: activeAdminEmails,
                          isEditor: effectiveRole === 'editor',
                        }).catch(() => undefined);
                      }
                    }}
                    onDelete={async (id) => {
                      const next = contributionsRef.current.filter((item) => item.id !== id);
                      setContributions(next);
                      await saveLocalContributions(next);
                      if (isOnline && authUser?.emailVerified) {
                        void deleteViewerContribution(id).catch(() => undefined);
                      }
                    }}
                  />
                )}

                {activeModule === 'editor_control' && canEdit && (
                  <EditorControlCenter
                    currentUserEmail={userEmail}
                    isOnline={isOnline}
                    portalMeta={effectiveMeta}
                    backupHistory={backupHistory}
                    accessGrants={allGrants}
                    hasDriveToken={hasDriveToken}
                    backingUp={backingUp}
                    backupMessage={backupMessage}
                    pendingShareFile={pendingShareFile}
                    wifiShareState={wifiShareState}
                    onReconnectDriveOAuth={handleReconnectDriveOAuth}
                    onRunManualDriveBackup={executeDriveBackup}
                    onDownloadLocalBackup={handleDownloadLocalBackup}
                    onShareLocalBackup={handleShareLocalBackup}
                    onRetryPendingShare={handleRetryPendingShare}
                    onStartWifiShare={handleStartWifiShare}
                    onStopWifiShare={handleStopWifiShare}
                    onSaveMacMiniConfig={handleSaveMacMiniConfig}
                    onSavePortalConfig={async (params) => {
                      await handleSaveMetaLocal(params);
                    }}
                    onUpsertAccessGrant={handleUpsertAccessGrant}
                    onRemoveAccessGrant={removeAccessGrant}
                  />
                )}
              </div>
            )}

            {activeModule === 'wiring' && isModuleAllowed('wiring') && (
              <WiringView
                items={wiring}
                vehicles={effectiveMeta.vehicles}
                mainGroups={activeMainGroups}
                onSaveMainGroups={handleSaveMainGroups}
                selectedVehicleId={selectedVehicleId}
                activeVin={activeVinFilter}
                globalQuery={globalQuery}
                canEdit={canEdit}
                openTreeSignal={openTreeSignal}
                onSave={async (next) => {
                  await handleSaveSectionLocal({
                    sectionId: 'wiring',
                    sectionType: 'wiring',
                    groupCode: 'WD',
                    groupTitle: 'Wiring & Pneumatic Diagrams',
                    items: next,
                  });
                }}
              />
            )}
            </div>
          </div>
        )}
      </main>
      <OfflineIndicator />
      <PWAUpdateBanner />
    </div>
    <PortalPrintSheetMount />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <MainPortal />
    </ErrorBoundary>
  );
}

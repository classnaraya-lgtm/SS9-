import firebaseConfig from '../../firebase-applet-config.json';
import {
  AccessGrant,
  PartAssembly,
  PickListItem,
  PortalMeta,
  PortalSection,
  SectionType,
  UserRole,
  ViewerContribution,
} from '../types';
import {
  convertImageUrlToSvgDataUrl,
  isAlreadyTrueVectorSvgUrl,
  isCoarseStaircaseSvgUrl,
} from '../utils/rasterToVectorSvg';

const DB_NAME = `portal_ss9_offline_${firebaseConfig.firestoreDatabaseId || 'default'}`;
const DB_VERSION = 1;
const STORE_NAME = 'portal_state';

const LEGACY_STATE_KEY = 'snapshot_v1';
const CONFIG_KEY = 'config_v2';
const PICKLIST_KEY = 'picklist_v2';
const CONTRIBUTIONS_KEY = 'contributions_v2';
const SEC_PREFIX = 'sec:';
const MED_PREFIX = 'med:';
export const LOCAL_MEDIA_URI_PREFIX = 'idbmed://';

// Generous per-section IndexedDB cap (100 MB) since heavy SVGs are stored per-item in local med: store
export const LOCAL_SECTION_SAFE_BYTE_LIMIT = 100 * 1024 * 1024;

// v4 adds synchronous snapshot_v1 migration + externalized med: media store & lazy loading
const CURRENT_SYNC_POLICY_VERSION = 4;

// Strict small LRU RAM cache for active displayed diagrams (cleared on iPad app switch)
const MAX_RAM_MEDIA_ENTRIES = 4;
const mediaRamCache = new Map<string, string>();

export function isLocalMediaRef(val: unknown): val is string {
  return typeof val === 'string' && val.startsWith(LOCAL_MEDIA_URI_PREFIX);
}

export function mediaKeyFromRef(ref: string): string {
  return ref.slice(LOCAL_MEDIA_URI_PREFIX.length);
}

export function peekLocalMediaRamCache(refOrUrl: string): string | null {
  if (!isLocalMediaRef(refOrUrl)) return refOrUrl || null;
  const hit = mediaRamCache.get(refOrUrl);
  if (hit !== undefined) {
    mediaRamCache.delete(refOrUrl);
    mediaRamCache.set(refOrUrl, hit);
    return hit;
  }
  return null;
}

function setLocalMediaRamCache(ref: string, val: string): void {
  if (mediaRamCache.has(ref)) {
    mediaRamCache.delete(ref);
  }
  mediaRamCache.set(ref, val);
  while (mediaRamCache.size > MAX_RAM_MEDIA_ENTRIES) {
    const oldestKey = mediaRamCache.keys().next().value;
    if (!oldestKey) break;
    mediaRamCache.delete(oldestKey);
  }
}

export function clearLocalMediaRamCache(): void {
  mediaRamCache.clear();
}

export interface CachedOfflineSession {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  grant: AccessGrant | null;
  savedAtIso: string;
}

export interface LocalPortalConfig {
  portalMeta: PortalMeta | null;
  pendingSectionIds: string[];
  pendingMeta: boolean;
  offlineFirstMode: boolean;
  syncPolicyVersion: number;
  lastSyncedAtIso: string;
  cachedSession: CachedOfflineSession | null;
  explicitSignOut: boolean;
  seededDefaultsApplied: boolean;
  isPlaceholderSeedOnly: boolean;
  hasServerSyncedOnce: boolean;
}

export interface LocalPortalState extends LocalPortalConfig {
  sections: Record<string, PortalSection<unknown>>;
  cachedPickList: PickListItem[];
  contributions: ViewerContribution[];
}

export interface SectionScopeItem {
  vehicleIds?: string[];
  includeVins?: string[];
  excludeVins?: string[];
}

export interface SectionSummaryRecord {
  id: string;
  sectionType: SectionType;
  groupCode: string;
  groupTitle: string;
  items: SectionScopeItem[];
  updatedBy: string;
  adminEmails: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LocalPortalBootSummary extends LocalPortalConfig {
  sectionSummaries: Record<string, SectionSummaryRecord>;
  partsCatalogSections: Record<string, PortalSection<PartAssembly>>;
  cachedPickList: PickListItem[];
  contributions: ViewerContribution[];
  needsVectorMigration: boolean;
  loadFailed?: boolean;
}

export const DEFAULT_LOCAL_PORTAL_CONFIG: LocalPortalConfig = {
  portalMeta: null,
  pendingSectionIds: [],
  pendingMeta: false,
  offlineFirstMode: true,
  syncPolicyVersion: CURRENT_SYNC_POLICY_VERSION,
  lastSyncedAtIso: '',
  cachedSession: null,
  explicitSignOut: false,
  seededDefaultsApplied: false,
  isPlaceholderSeedOnly: false,
  hasServerSyncedOnce: false,
};

export const DEFAULT_LOCAL_PORTAL_STATE: LocalPortalState = {
  ...DEFAULT_LOCAL_PORTAL_CONFIG,
  sections: {},
  cachedPickList: [],
  contributions: [],
};

let persistentStorageRequested = false;

export async function requestPersistentStorage(): Promise<boolean> {
  if (persistentStorageRequested) return true;
  persistentStorageRequested = true;
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return false;
  }
  try {
    const already = await navigator.storage.persisted?.();
    if (already) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

function openLocalDbOnce(): Promise<{ db: IDBDatabase | null; retryable: boolean }> {
  if (typeof window === 'undefined' || typeof window.indexedDB === 'undefined') {
    return Promise.resolve({ db: null, retryable: false });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null, retryable: boolean) => {
      if (settled) return;
      settled = true;
      resolve({ db, retryable });
    };
    const fallbackTimer = window.setTimeout(() => finish(null, true), 3500);
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        window.clearTimeout(fallbackTimer);
        const db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore
          }
        };
        finish(db, false);
      };
      req.onerror = () => {
        window.clearTimeout(fallbackTimer);
        finish(null, true);
      };
      req.onblocked = () => {
        window.clearTimeout(fallbackTimer);
        finish(null, true);
      };
    } catch {
      window.clearTimeout(fallbackTimer);
      finish(null, false);
    }
  });
}

async function openLocalDb(): Promise<IDBDatabase | null> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { db, retryable } = await openLocalDbOnce();
    if (db) return db;
    if (!retryable || attempt === 2) return null;
    await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
  }
  return null;
}

// Fast deterministic dual 32-bit FNV-1a hash + length for content-addressed media deduplication
function computeMediaId(dataUrl: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const len = dataUrl.length;
  const step = len > 16384 ? Math.max(1, Math.floor(len / 4096)) : 1;
  for (let i = 0; i < len; i += step) {
    const c = dataUrl.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `m_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0)
    .toString(16)
    .padStart(8, '0')}_${len}`;
}

const MEDIA_FIELD_NAMES = new Set(['diagramUrl', 'schematicUrl', 'imageUrl']);

interface CompressedMediaRecord {
  __gzMedia: 1;
  bytes: Uint8Array;
}

function isCompressedMediaRecord(val: unknown): val is CompressedMediaRecord {
  return Boolean(
    val &&
      typeof val === 'object' &&
      (val as CompressedMediaRecord).__gzMedia === 1 &&
      (val as CompressedMediaRecord).bytes instanceof Uint8Array
  );
}

async function compressMediaValueForIdb(val: string): Promise<string | CompressedMediaRecord> {
  if (
    !val.startsWith('data:image/svg+xml') ||
    val.length < 4096 ||
    typeof CompressionStream === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof Response === 'undefined'
  ) {
    return val;
  }
  try {
    const rawBytes = new TextEncoder().encode(val);
    const stream = new Blob([rawBytes]).stream().pipeThrough(new CompressionStream('gzip'));
    const compressedBuf = await new Response(stream).arrayBuffer();
    const compressedBytes = new Uint8Array(compressedBuf);
    if (compressedBytes.byteLength > 0 && compressedBytes.byteLength < rawBytes.byteLength * 0.85) {
      return { __gzMedia: 1, bytes: compressedBytes };
    }
  } catch {
    // Fallback cleanly to uncompressed string
  }
  return val;
}

async function decompressStoredMediaValue(val: unknown): Promise<string> {
  if (typeof val === 'string') return val;
  if (
    !isCompressedMediaRecord(val) ||
    typeof DecompressionStream === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof Response === 'undefined'
  ) {
    return '';
  }
  try {
    const copy = new Uint8Array(val.bytes.byteLength);
    copy.set(val.bytes);
    const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
    const decompressedBuf = await new Response(stream).arrayBuffer();
    return new TextDecoder().decode(decompressedBuf);
  } catch {
    return '';
  }
}

async function buildMediaPutEntries(
  mediaPuts: Map<string, string>
): Promise<Array<{ key: string; value: unknown }>> {
  const entries: Array<{ key: string; value: unknown }> = [];
  for (const [key, value] of mediaPuts.entries()) {
    entries.push({ key, value: await compressMediaValueForIdb(value) });
  }
  return entries;
}

function shouldExternalizeMediaString(val: unknown): val is string {
  return typeof val === 'string' && val.startsWith('data:image/') && val.length > 1024;
}

function dehydrateMediaInValue<T>(value: T, mediaPuts: Map<string, string>): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => dehydrateMediaInValue(item, mediaPuts)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    if (MEDIA_FIELD_NAMES.has(k) && shouldExternalizeMediaString(v)) {
      const id = computeMediaId(v);
      const ref = `${LOCAL_MEDIA_URI_PREFIX}${id}`;
      mediaPuts.set(`${MED_PREFIX}${id}`, v);
      setLocalMediaRamCache(ref, v);
      out[k] = ref;
    } else if (v && typeof v === 'object') {
      out[k] = dehydrateMediaInValue(v, mediaPuts);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

function collectMediaRefsInValue(value: unknown, refs: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectMediaRefsInValue(item, refs);
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (MEDIA_FIELD_NAMES.has(k) && isLocalMediaRef(v)) {
      refs.add(mediaKeyFromRef(v));
    } else if (v && typeof v === 'object') {
      collectMediaRefsInValue(v, refs);
    }
  }
}

function hydrateMediaInValue<T>(value: T, mediaById: Map<string, string>): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => hydrateMediaInValue(item, mediaById)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (MEDIA_FIELD_NAMES.has(k) && isLocalMediaRef(v)) {
      const resolved = mediaById.get(mediaKeyFromRef(v));
      out[k] = resolved ?? v;
    } else if (v && typeof v === 'object') {
      out[k] = hydrateMediaInValue(v, mediaById);
    } else {
      out[k] = v;
    }
  }
  return out as T;
}

// Lightweight structured-clone friendly sanitizer without allocating giant JSON strings
function stripUndefinedShallowDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString() as unknown as T;
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedShallowDeep(item)) as unknown as T;
  }
  const maybeTs = value as { toDate?: () => Date; seconds?: number };
  if (typeof maybeTs.toDate === 'function') {
    try {
      return maybeTs.toDate().toISOString() as unknown as T;
    } catch {
      return '' as unknown as T;
    }
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = stripUndefinedShallowDeep(v);
    }
  }
  return out as T;
}

function normalizeConfig(
  raw: Partial<LocalPortalConfig> | undefined,
  hasAnySavedData = false
): LocalPortalConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_LOCAL_PORTAL_CONFIG,
      seededDefaultsApplied: hasAnySavedData,
    };
  }
  const rawVersion = typeof raw.syncPolicyVersion === 'number' ? raw.syncPolicyVersion : 1;
  const migratedOfflineFirst =
    rawVersion < 3
      ? true
      : typeof raw.offlineFirstMode === 'boolean'
      ? raw.offlineFirstMode
      : true;

  const hasMetaOrPending = Boolean(
    raw.portalMeta ||
      (Array.isArray(raw.pendingSectionIds) && raw.pendingSectionIds.length > 0) ||
      hasAnySavedData
  );

  const hasServerSyncedOnce = Boolean(raw.hasServerSyncedOnce);

  return {
    portalMeta: raw.portalMeta || null,
    pendingSectionIds: Array.isArray(raw.pendingSectionIds)
      ? raw.pendingSectionIds.filter((x): x is string => typeof x === 'string')
      : [],
    pendingMeta: Boolean(raw.pendingMeta),
    offlineFirstMode: migratedOfflineFirst,
    syncPolicyVersion: CURRENT_SYNC_POLICY_VERSION,
    lastSyncedAtIso: typeof raw.lastSyncedAtIso === 'string' ? raw.lastSyncedAtIso : '',
    cachedSession:
      raw.cachedSession && typeof raw.cachedSession === 'object'
        ? (raw.cachedSession as CachedOfflineSession)
        : null,
    explicitSignOut: Boolean(raw.explicitSignOut),
    seededDefaultsApplied:
      typeof raw.seededDefaultsApplied === 'boolean'
        ? raw.seededDefaultsApplied || hasMetaOrPending
        : hasMetaOrPending,
    isPlaceholderSeedOnly: Boolean(raw.isPlaceholderSeedOnly),
    hasServerSyncedOnce,
  };
}

async function readSingleKey(db: IDBDatabase, key: string): Promise<unknown> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
      tx.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export async function resolveLocalMediaUrl(rawUrl: string): Promise<string> {
  const clean = (rawUrl || '').trim();
  if (!clean) return '';
  if (!isLocalMediaRef(clean)) return clean;

  const cached = peekLocalMediaRamCache(clean);
  if (cached) return cached;

  const db = await openLocalDb();
  if (!db) return '';
  try {
    const rawVal = await readSingleKey(db, `${MED_PREFIX}${mediaKeyFromRef(clean)}`);
    const val = await decompressStoredMediaValue(rawVal);
    if (val.length > 0) {
      setLocalMediaRamCache(clean, val);
      return val;
    }
    return '';
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

export async function loadLocalSectionById<T = unknown>(
  sectionId: string
): Promise<PortalSection<T> | null> {
  const db = await openLocalDb();
  if (!db) return null;
  try {
    const raw = await readSingleKey(db, `${SEC_PREFIX}${sectionId}`);
    if (!raw || typeof raw !== 'object') return null;
    const sec = raw as PortalSection<T>;
    return {
      ...sec,
      id: sec.id || sectionId,
    };
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

function buildLightPartAssembly(asm: PartAssembly): PartAssembly {
  const shortDiagramRef =
    typeof asm.diagramUrl === 'string' && asm.diagramUrl.length <= 512 ? asm.diagramUrl : '';
  return {
    id: asm.id,
    subgroupCode: asm.subgroupCode,
    title: asm.title,
    vehicleIds: Array.isArray(asm.vehicleIds) ? asm.vehicleIds : [],
    includeVins: asm.includeVins,
    excludeVins: asm.excludeVins,
    diagramUrl: shortDiagramRef,
    diagramCaption: '',
    hotspots: [],
    bom: Array.isArray(asm.bom) ? asm.bom : [],
    updatedAtIso: asm.updatedAtIso || '',
  };
}

function hasAnyInlineOrRasterImageInSection(sec: PortalSection<unknown>): boolean {
  if (!Array.isArray(sec.items)) return false;
  for (const item of sec.items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { diagramUrl?: string; schematicUrl?: string; imageUrl?: string };
    for (const val of [rec.diagramUrl, rec.schematicUrl, rec.imageUrl]) {
      if (!val || typeof val !== 'string') continue;
      if (
        val.startsWith('data:image/') &&
        (!isAlreadyTrueVectorSvgUrl(val) || isCoarseStaircaseSvgUrl(val))
      ) {
        return true;
      }
      if (shouldExternalizeMediaString(val)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Memory-efficient startup loader:
 * Streams over IndexedDB records via cursor and keeps ONLY:
 * - portalMeta & pickList & light contributions
 * - sectionSummaries (only vehicleIds/VIN scope per item for counts)
 * - partsCatalogSections (lightweight text-only PartAssembly/BOM lookup without images/hotspots)
 * Full section contents (steps, torques, wiring pins, images) stay on-disk in IndexedDB until opened.
 */
export async function loadLocalPortalBootSummary(): Promise<LocalPortalBootSummary> {
  void requestPersistentStorage();
  const db = await openLocalDb();
  if (!db) {
    return {
      ...DEFAULT_LOCAL_PORTAL_CONFIG,
      sectionSummaries: {},
      partsCatalogSections: {},
      cachedPickList: [],
      contributions: [],
      needsVectorMigration: false,
      loadFailed: true,
    };
  }

  try {
    // First ensure legacy snapshot_v1 is migrated cleanly if config_v2 doesn't exist yet
    const existingCfg = await readSingleKey(db, CONFIG_KEY);
    if (!existingCfg) {
      const legacy = (await readSingleKey(db, LEGACY_STATE_KEY)) as
        | (Partial<LocalPortalState> & { sections?: Record<string, PortalSection<unknown>> })
        | undefined;
      if (legacy && typeof legacy === 'object') {
        const mediaPuts = new Map<string, string>();
        const puts: Array<{ key: string; value: unknown }> = [];
        const secMap = legacy.sections && typeof legacy.sections === 'object' ? legacy.sections : {};
        for (const [secId, secVal] of Object.entries(secMap)) {
          if (secVal && typeof secVal === 'object') {
            const cleanSec = dehydrateMediaInValue(stripUndefinedShallowDeep(secVal), mediaPuts);
            puts.push({ key: `${SEC_PREFIX}${secId}`, value: cleanSec });
          }
        }
        if (Array.isArray(legacy.cachedPickList)) {
          puts.push({ key: PICKLIST_KEY, value: stripUndefinedShallowDeep(legacy.cachedPickList) });
        }
        if (Array.isArray(legacy.contributions)) {
          puts.push({
            key: CONTRIBUTIONS_KEY,
            value: dehydrateMediaInValue(stripUndefinedShallowDeep(legacy.contributions), mediaPuts),
          });
        }
        const cfg = normalizeConfig(
          dehydrateMediaInValue(stripUndefinedShallowDeep(legacy), mediaPuts),
          Boolean(legacy.portalMeta || Object.keys(secMap).length > 0)
        );
        puts.push({ key: CONFIG_KEY, value: cfg });
        for (const [k, v] of mediaPuts.entries()) {
          puts.push({ key: k, value: v });
        }
        await putKeysOnOpenDb(db, puts, [LEGACY_STATE_KEY]);
      }
    }

    return await new Promise<LocalPortalBootSummary>((resolve) => {
      const sectionSummaries: Record<string, SectionSummaryRecord> = {};
      const partsCatalogSections: Record<string, PortalSection<PartAssembly>> = {};
      let rawConfig: Partial<LocalPortalConfig> | undefined;
      let cachedPickList: PickListItem[] = [];
      let contributions: ViewerContribution[] = [];
      let needsVectorMigration = false;

      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);

      const cfgReq = store.get(CONFIG_KEY);
      cfgReq.onsuccess = () => {
        rawConfig = cfgReq.result as Partial<LocalPortalConfig> | undefined;
        const metaVehicles = rawConfig?.portalMeta?.vehicles || [];
        for (const veh of metaVehicles) {
          if (
            veh?.imageUrl &&
            veh.imageUrl.startsWith('data:image/') &&
            (!isAlreadyTrueVectorSvgUrl(veh.imageUrl) || isCoarseStaircaseSvgUrl(veh.imageUrl))
          ) {
            needsVectorMigration = true;
          }
        }
      };

      const pickReq = store.get(PICKLIST_KEY);
      pickReq.onsuccess = () => {
        if (Array.isArray(pickReq.result)) {
          cachedPickList = pickReq.result as PickListItem[];
        }
      };

      const contribReq = store.get(CONTRIBUTIONS_KEY);
      contribReq.onsuccess = () => {
        if (Array.isArray(contribReq.result)) {
          contributions = contribReq.result as ViewerContribution[];
          for (const c of contributions) {
            if (
              c?.imageUrl &&
              c.imageUrl.startsWith('data:image/') &&
              (!isAlreadyTrueVectorSvgUrl(c.imageUrl) || isCoarseStaircaseSvgUrl(c.imageUrl))
            ) {
              needsVectorMigration = true;
            }
          }
        }
      };

      // Scan ONLY sec:* keys so giant med:* image blobs are NEVER loaded or base64-decoded during boot
      const secRange =
        typeof IDBKeyRange !== 'undefined'
          ? IDBKeyRange.bound(SEC_PREFIX, `${SEC_PREFIX}\uffff`)
          : undefined;
      const cursorReq = store.openCursor(secRange);

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) return;
        const k = String(cursor.key);
        if (k.startsWith(SEC_PREFIX)) {
          const secId = k.slice(SEC_PREFIX.length);
          const v = cursor.value;
          if (v && typeof v === 'object') {
            const sec = v as PortalSection<unknown>;
            if (!needsVectorMigration && hasAnyInlineOrRasterImageInSection(sec)) {
              needsVectorMigration = true;
            }
            const rawItems = Array.isArray(sec.items) ? sec.items : [];
            const itemScopes: SectionScopeItem[] = rawItems.map((it) => {
              const rec = (it || {}) as SectionScopeItem;
              return {
                vehicleIds: Array.isArray(rec.vehicleIds) ? rec.vehicleIds : undefined,
                includeVins: Array.isArray(rec.includeVins) ? rec.includeVins : undefined,
                excludeVins: Array.isArray(rec.excludeVins) ? rec.excludeVins : undefined,
              };
            });
            sectionSummaries[secId] = {
              id: secId,
              sectionType: sec.sectionType,
              groupCode: sec.groupCode,
              groupTitle: sec.groupTitle,
              items: itemScopes,
              updatedBy: sec.updatedBy || '',
              adminEmails: Array.isArray(sec.adminEmails) ? sec.adminEmails : [],
              createdAt: sec.createdAt,
              updatedAt: sec.updatedAt,
            };

            if (secId.startsWith('parts_') && (sec.sectionType === 'parts' || !sec.sectionType)) {
              partsCatalogSections[secId] = {
                id: secId,
                sectionType: 'parts',
                groupCode: sec.groupCode || secId.replace(/^parts_/, ''),
                groupTitle: sec.groupTitle || '',
                items: rawItems.map((asm) => buildLightPartAssembly(asm as PartAssembly)),
                updatedBy: sec.updatedBy || '',
                adminEmails: Array.isArray(sec.adminEmails) ? sec.adminEmails : [],
              };
            }
          }
        }
        cursor.continue();
      };

      tx.oncomplete = () => {
        const hasAny = Boolean(rawConfig?.portalMeta || Object.keys(sectionSummaries).length > 0);
        const cfg = normalizeConfig(rawConfig, hasAny);
        resolve({
          ...cfg,
          sectionSummaries,
          partsCatalogSections,
          cachedPickList,
          contributions,
          needsVectorMigration,
          loadFailed: false,
        });
      };

      tx.onerror = () => {
        resolve({
          ...DEFAULT_LOCAL_PORTAL_CONFIG,
          sectionSummaries: {},
          partsCatalogSections: {},
          cachedPickList: [],
          contributions: [],
          needsVectorMigration: false,
          loadFailed: true,
        });
      };
      tx.onabort = () => {
        resolve({
          ...DEFAULT_LOCAL_PORTAL_CONFIG,
          sectionSummaries: {},
          partsCatalogSections: {},
          cachedPickList: [],
          contributions: [],
          needsVectorMigration: false,
          loadFailed: true,
        });
      };
    });
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

/**
 * Lightweight post-boot check for any non-vector raster media stored in med:*
 * Reads one key at a time outside boot transactions to keep RAM and IDB latency flat.
 */
export async function checkHasUnvectorizedMediaInIdb(): Promise<boolean> {
  const db = await openLocalDb();
  if (!db) return false;
  try {
    const medKeys: string[] = await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const range =
          typeof IDBKeyRange !== 'undefined'
            ? IDBKeyRange.bound(MED_PREFIX, `${MED_PREFIX}\uffff`)
            : undefined;
        const req = store.getAllKeys(range);
        req.onsuccess = () =>
          resolve((req.result || []).map(String).filter((k) => k.startsWith(MED_PREFIX)));
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });

    for (const key of medKeys) {
      const rawVal = await readSingleKey(db, key);
      const val = await decompressStoredMediaValue(rawVal);
      if (
        val.startsWith('data:image/') &&
        (!isAlreadyTrueVectorSvgUrl(val) || isCoarseStaircaseSvgUrl(val))
      ) {
        return true;
      }
    }
    return false;
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

async function readFullStateFromDb(db: IDBDatabase): Promise<{
  config: LocalPortalConfig;
  sections: Record<string, PortalSection<unknown>>;
  cachedPickList: PickListItem[];
  contributions: ViewerContribution[];
}> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const keysReq = store.getAllKeys();
      const valsReq = store.getAll();

      let parsedKeys: string[] = [];
      let parsedVals: unknown[] = [];

      keysReq.onsuccess = () => {
        parsedKeys = (keysReq.result || []).map(String);
      };
      valsReq.onsuccess = () => {
        parsedVals = valsReq.result || [];
      };

      tx.oncomplete = () => {
        void (async () => {
          try {
            let rawConfig: Partial<LocalPortalConfig> | undefined;
            let pickList: PickListItem[] = [];
            let contributions: ViewerContribution[] = [];
            const sections: Record<string, PortalSection<unknown>> = {};
            const mediaById = new Map<string, string>();
            const compressedJobs: Array<{ id: string; raw: unknown }> = [];

            for (let i = 0; i < parsedKeys.length; i += 1) {
              const k = parsedKeys[i];
              const v = parsedVals[i];
              if (k === CONFIG_KEY) {
                rawConfig = v as Partial<LocalPortalConfig>;
              } else if (k === PICKLIST_KEY) {
                if (Array.isArray(v)) pickList = v as PickListItem[];
              } else if (k === CONTRIBUTIONS_KEY) {
                if (Array.isArray(v)) contributions = v as ViewerContribution[];
              } else if (k.startsWith(MED_PREFIX)) {
                const id = k.slice(MED_PREFIX.length);
                if (typeof v === 'string') {
                  mediaById.set(id, v);
                } else if (isCompressedMediaRecord(v)) {
                  compressedJobs.push({ id, raw: v });
                }
              } else if (k.startsWith(SEC_PREFIX)) {
                const secId = k.slice(SEC_PREFIX.length);
                if (v && typeof v === 'object') {
                  sections[secId] = v as PortalSection<unknown>;
                }
              }
            }

            for (const job of compressedJobs) {
              try {
                const decoded = await decompressStoredMediaValue(job.raw);
                if (decoded) {
                  mediaById.set(job.id, decoded);
                }
              } catch {
                // Skip corrupted compressed media item
              }
            }

            const hydratedSections: Record<string, PortalSection<unknown>> = {};
            for (const [id, sec] of Object.entries(sections)) {
              hydratedSections[id] = hydrateMediaInValue(sec, mediaById);
            }
            const hydratedConfig = rawConfig
              ? {
                  ...rawConfig,
                  portalMeta: rawConfig.portalMeta
                    ? hydrateMediaInValue(rawConfig.portalMeta, mediaById)
                    : null,
                }
              : undefined;
            const hydratedContribs = hydrateMediaInValue(contributions, mediaById);

            const cfg = normalizeConfig(
              hydratedConfig,
              Boolean(hydratedConfig?.portalMeta || Object.keys(hydratedSections).length > 0)
            );
            resolve({
              config: cfg,
              sections: hydratedSections,
              cachedPickList: pickList,
              contributions: hydratedContribs,
            });
          } catch {
            resolve({
              config: { ...DEFAULT_LOCAL_PORTAL_CONFIG },
              sections: {},
              cachedPickList: [],
              contributions: [],
            });
          }
        })();
      };

      tx.onerror = () => {
        resolve({
          config: { ...DEFAULT_LOCAL_PORTAL_CONFIG },
          sections: {},
          cachedPickList: [],
          contributions: [],
        });
      };
      tx.onabort = () => {
        resolve({
          config: { ...DEFAULT_LOCAL_PORTAL_CONFIG },
          sections: {},
          cachedPickList: [],
          contributions: [],
        });
      };
    } catch {
      resolve({
        config: { ...DEFAULT_LOCAL_PORTAL_CONFIG },
        sections: {},
        cachedPickList: [],
        contributions: [],
      });
    }
  });
}

async function readConfigOnly(db: IDBDatabase): Promise<LocalPortalConfig> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(CONFIG_KEY);
      req.onsuccess = () => {
        if (req.result) {
          resolve(normalizeConfig(req.result as Partial<LocalPortalConfig>, true));
        } else {
          resolve({ ...DEFAULT_LOCAL_PORTAL_CONFIG });
        }
      };
      req.onerror = () => resolve({ ...DEFAULT_LOCAL_PORTAL_CONFIG });
      tx.onabort = () => resolve({ ...DEFAULT_LOCAL_PORTAL_CONFIG });
    } catch {
      resolve({ ...DEFAULT_LOCAL_PORTAL_CONFIG });
    }
  });
}

async function putKeysOnOpenDb(
  db: IDBDatabase,
  entries: Array<{ key: string; value: unknown }>,
  deletes: string[] = []
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const item of entries) {
        store.put(item.value, item.key);
      }
      for (const delKey of deletes) {
        store.delete(delKey);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(new Error(tx.error?.message || 'Gagal menulis data ke IndexedDB perangkat.'));
      tx.onabort = () =>
        reject(
          new Error(
            tx.error?.message ||
              'Penyimpanan lokal iPad dibatalkan (kapasitas penuh atau ukuran data terlalu besar).'
          )
        );
    } catch (err) {
      reject(
        err instanceof Error ? err : new Error('Gagal menyimpan data ke penyimpanan lokal perangkat.')
      );
    }
  });
}

async function putKeysAtomically(
  entries: Array<{ key: string; value: unknown }>,
  deletes: string[] = []
): Promise<void> {
  const db = await openLocalDb();
  if (!db) {
    throw new Error(
      'Penyimpanan lokal IndexedDB browser tidak tersedia atau diblokir. Aktifkan cookie/penyimpanan situs di Safari/Chrome.'
    );
  }

  try {
    await putKeysOnOpenDb(db, entries, deletes);
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

export async function loadLocalPortalState(): Promise<LocalPortalState> {
  void requestPersistentStorage();
  const db = await openLocalDb();
  if (!db) {
    return { ...DEFAULT_LOCAL_PORTAL_STATE };
  }
  try {
    const res = await readFullStateFromDb(db);
    return {
      ...res.config,
      sections: res.sections,
      cachedPickList: res.cachedPickList,
      contributions: res.contributions,
    };
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

// Serialized write queue so concurrent updates to config_v2 never clobber pendingSectionIds/meta
let writeQueue: Promise<void> = Promise.resolve();

function enqueueConfigMutation(
  mutator: (curr: LocalPortalConfig) => {
    nextConfig: LocalPortalConfig;
    extraPuts?: Array<{ key: string; value: unknown }>;
    deletes?: string[];
  }
): Promise<LocalPortalConfig> {
  const task = writeQueue.then(async () => {
    const db = await openLocalDb();
    let curr: LocalPortalConfig = { ...DEFAULT_LOCAL_PORTAL_CONFIG };
    if (db) {
      curr = await readConfigOnly(db);
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }
    const { nextConfig, extraPuts = [], deletes = [] } = mutator(curr);
    const normalizedNext: LocalPortalConfig = {
      ...nextConfig,
      syncPolicyVersion: CURRENT_SYNC_POLICY_VERSION,
    };
    await putKeysAtomically(
      [
        { key: CONFIG_KEY, value: normalizedNext },
        ...extraPuts,
      ],
      deletes
    );
    return normalizedNext;
  });
  writeQueue = task.then(
    () => undefined,
    () => undefined
  );
  return task;
}

export async function saveLocalPortalMeta(
  meta: PortalMeta,
  markPending: boolean,
  options?: { clearPendingOnSuccess?: boolean }
): Promise<LocalPortalConfig> {
  const mediaPuts = new Map<string, string>();
  const cleanMeta = dehydrateMediaInValue(stripUndefinedShallowDeep(meta), mediaPuts);
  const extraMediaPuts = await buildMediaPutEntries(mediaPuts);

  return enqueueConfigMutation((curr) => {
    if (!markPending && !options?.clearPendingOnSuccess && curr.pendingMeta) {
      return { nextConfig: curr };
    }
    return {
      nextConfig: {
        ...curr,
        portalMeta: cleanMeta,
        seededDefaultsApplied: true,
        isPlaceholderSeedOnly: false,
        hasServerSyncedOnce: markPending ? curr.hasServerSyncedOnce : true,
        pendingMeta: markPending
          ? true
          : options?.clearPendingOnSuccess
          ? false
          : curr.pendingMeta,
        lastSyncedAtIso: markPending ? curr.lastSyncedAtIso : new Date().toISOString(),
      },
      extraPuts: extraMediaPuts,
    };
  });
}

export async function saveLocalPortalSection(
  sectionId: string,
  section: PortalSection<unknown>,
  markPending: boolean,
  options?: { clearPendingOnSuccess?: boolean }
): Promise<LocalPortalConfig> {
  const mediaPuts = new Map<string, string>();
  const cleanSection = dehydrateMediaInValue(stripUndefinedShallowDeep(section), mediaPuts);
  const compressedMediaPuts = await buildMediaPutEntries(mediaPuts);
  const extraPuts: Array<{ key: string; value: unknown }> = [
    { key: `${SEC_PREFIX}${sectionId}`, value: cleanSection },
    ...compressedMediaPuts,
  ];

  return enqueueConfigMutation((curr) => {
    if (
      !markPending &&
      !options?.clearPendingOnSuccess &&
      curr.pendingSectionIds.includes(sectionId)
    ) {
      return { nextConfig: curr };
    }
    const pendingSet = new Set(curr.pendingSectionIds);
    if (markPending) {
      pendingSet.add(sectionId);
    } else if (options?.clearPendingOnSuccess) {
      pendingSet.delete(sectionId);
    }
    return {
      nextConfig: {
        ...curr,
        seededDefaultsApplied: true,
        isPlaceholderSeedOnly: false,
        hasServerSyncedOnce: markPending ? curr.hasServerSyncedOnce : true,
        pendingSectionIds: Array.from(pendingSet),
        lastSyncedAtIso: markPending ? curr.lastSyncedAtIso : new Date().toISOString(),
      },
      extraPuts,
    };
  });
}

export async function saveLocalSeedBatch(params: {
  meta: PortalMeta;
  sections: Record<string, PortalSection<unknown>>;
}): Promise<LocalPortalConfig> {
  const mediaPuts = new Map<string, string>();
  const cleanMeta = dehydrateMediaInValue(stripUndefinedShallowDeep(params.meta), mediaPuts);
  const extraPuts = [
    ...Object.entries(params.sections).map(([id, sec]) => ({
      key: `${SEC_PREFIX}${id}`,
      value: dehydrateMediaInValue(stripUndefinedShallowDeep(sec), mediaPuts),
    })),
    ...Array.from(mediaPuts.entries()).map(([key, value]) => ({ key, value })),
  ];

  return enqueueConfigMutation((curr) => {
    if (curr.seededDefaultsApplied || curr.portalMeta) {
      return { nextConfig: curr };
    }
    return {
      nextConfig: {
        ...curr,
        portalMeta: cleanMeta,
        seededDefaultsApplied: true,
        isPlaceholderSeedOnly: true,
        hasServerSyncedOnce: false,
        pendingMeta: false,
        pendingSectionIds: [],
      },
      extraPuts,
    };
  });
}

export async function saveLocalServerSnapshotBatch(params: {
  meta: PortalMeta | null;
  sections: Record<string, PortalSection<unknown>>;
}): Promise<LocalPortalConfig> {
  const mediaPuts = new Map<string, string>();
  const cleanMeta = params.meta
    ? dehydrateMediaInValue(stripUndefinedShallowDeep(params.meta), mediaPuts)
    : null;
  const cleanSectionEntries = Object.entries(params.sections).map(([id, sec]) => ({
    id,
    sec: dehydrateMediaInValue(stripUndefinedShallowDeep(sec), mediaPuts),
  }));
  const mediaEntries = await buildMediaPutEntries(mediaPuts);

  return enqueueConfigMutation((curr) => {
    const extraPuts = [
      ...cleanSectionEntries
        .filter((e) => !curr.pendingSectionIds.includes(e.id))
        .map((e) => ({ key: `${SEC_PREFIX}${e.id}`, value: e.sec })),
      ...mediaEntries,
    ];

    return {
      nextConfig: {
        ...curr,
        portalMeta: cleanMeta && !curr.pendingMeta ? cleanMeta : curr.portalMeta,
        seededDefaultsApplied: true,
        isPlaceholderSeedOnly: false,
        hasServerSyncedOnce: true,
        lastSyncedAtIso: new Date().toISOString(),
      },
      extraPuts,
    };
  });
}

export async function markLocalItemsSynced(params: {
  syncedSectionIds?: string[];
  syncedMeta?: boolean;
}): Promise<LocalPortalConfig> {
  return enqueueConfigMutation((curr) => {
    const removeSet = new Set(params.syncedSectionIds || []);
    return {
      nextConfig: {
        ...curr,
        pendingSectionIds: curr.pendingSectionIds.filter((id) => !removeSet.has(id)),
        pendingMeta: params.syncedMeta ? false : curr.pendingMeta,
        lastSyncedAtIso: new Date().toISOString(),
      },
    };
  });
}

export async function setLocalOfflineFirstMode(enabled: boolean): Promise<LocalPortalConfig> {
  return enqueueConfigMutation((curr) => ({
    nextConfig: {
      ...curr,
      offlineFirstMode: enabled,
    },
  }));
}

export async function saveLocalSession(
  session: CachedOfflineSession | null,
  explicitSignOut?: boolean
): Promise<LocalPortalConfig> {
  const cleanSession = session ? stripUndefinedShallowDeep(session) : null;
  return enqueueConfigMutation((curr) => ({
    nextConfig: {
      ...curr,
      cachedSession: cleanSession,
      explicitSignOut: typeof explicitSignOut === 'boolean' ? explicitSignOut : curr.explicitSignOut,
    },
  }));
}

export async function markExplicitSignOut(signedOut: boolean): Promise<LocalPortalConfig> {
  return enqueueConfigMutation((curr) => ({
    nextConfig: {
      ...curr,
      explicitSignOut: signedOut,
    },
  }));
}

export async function saveLocalPickList(items: PickListItem[]): Promise<void> {
  const cleanItems = stripUndefinedShallowDeep(items);
  await putKeysAtomically([{ key: PICKLIST_KEY, value: cleanItems }]);
}

export async function saveLocalContributions(items: ViewerContribution[]): Promise<void> {
  const mediaPuts = new Map<string, string>();
  const cleanItems = dehydrateMediaInValue(stripUndefinedShallowDeep(items), mediaPuts);
  const compressedMedia = await buildMediaPutEntries(mediaPuts);
  const puts: Array<{ key: string; value: unknown }> = [
    { key: CONTRIBUTIONS_KEY, value: cleanItems },
    ...compressedMedia,
  ];
  await putKeysAtomically(puts);
}

export async function exportLocalSnapshotPayload(): Promise<{
  meta: PortalMeta | null;
  sections: Record<string, PortalSection<unknown>>;
  accessGrants: AccessGrant[];
  contributions: ViewerContribution[];
}> {
  const local = await loadLocalPortalState();
  return {
    meta: local.portalMeta,
    sections: local.sections,
    accessGrants: [],
    contributions: local.contributions,
  };
}

export async function restoreLocalSnapshotBatch(params: {
  meta?: Partial<PortalMeta> | null;
  sections?: Record<string, PortalSection<unknown>>;
  contributions?: ViewerContribution[];
  fallbackMeta: PortalMeta;
  replaceSections?: boolean;
}): Promise<LocalPortalState> {
  const mediaPuts = new Map<string, string>();
  const extraPuts: Array<{ key: string; value: unknown }> = [];
  const restoredSectionIds = new Set<string>();

  if (params.sections && typeof params.sections === 'object') {
    for (const [secId, sec] of Object.entries(params.sections)) {
      if (!sec || typeof sec !== 'object') continue;
      restoredSectionIds.add(secId);
      const cleanSec = dehydrateMediaInValue(
        stripUndefinedShallowDeep<PortalSection<unknown>>({
          ...sec,
          id: secId,
        }),
        mediaPuts
      );
      extraPuts.push({ key: `${SEC_PREFIX}${secId}`, value: cleanSec });
    }
  }

  let cleanContributions: ViewerContribution[] | null = null;
  if (Array.isArray(params.contributions)) {
    cleanContributions = dehydrateMediaInValue(stripUndefinedShallowDeep(params.contributions), mediaPuts);
    extraPuts.push({
      key: CONTRIBUTIONS_KEY,
      value: cleanContributions,
    });
  }

  const baseMeta = params.fallbackMeta;
  const resolvedMeta: PortalMeta | null = params.meta
    ? dehydrateMediaInValue(
        stripUndefinedShallowDeep<PortalMeta>({
          ...baseMeta,
          ...params.meta,
          portalTitle: params.meta.portalTitle || baseMeta.portalTitle || 'Portal SS9',
          subtitle: params.meta.subtitle ?? baseMeta.subtitle ?? '',
          vehicles: Array.isArray(params.meta.vehicles)
            ? params.meta.vehicles
            : baseMeta.vehicles,
          adminEmails: Array.isArray(params.meta.adminEmails)
            ? params.meta.adminEmails
            : baseMeta.adminEmails,
        }),
        mediaPuts
      )
    : null;

  // Build compressed med:* entries AFTER sections, contributions, AND resolvedMeta are all dehydrated
  const compressedMedia = await buildMediaPutEntries(mediaPuts);
  for (const entry of compressedMedia) {
    extraPuts.push(entry);
  }

  // Clean up stale sec:* (when replaceSections is true) and orphaned med:* blobs from older books
  const deletes: string[] = [];
  const db = await openLocalDb();
  if (db) {
    try {
      const existingKeys: string[] = await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).getAllKeys();
          req.onsuccess = () => resolve((req.result || []).map(String));
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });

      const retainedMediaKeys = new Set<string>();
      for (const entry of extraPuts) {
        if (!entry.key.startsWith(MED_PREFIX)) {
          collectMediaRefsInValue(entry.value, retainedMediaKeys);
        }
      }
      if (resolvedMeta) {
        collectMediaRefsInValue(resolvedMeta, retainedMediaKeys);
      }

      for (const k of existingKeys) {
        if (k.startsWith(SEC_PREFIX)) {
          const secId = k.slice(SEC_PREFIX.length);
          if (params.replaceSections && secId !== 'backup_history' && !restoredSectionIds.has(secId)) {
            deletes.push(k);
          } else if (!restoredSectionIds.has(secId)) {
            const keptSec = await readSingleKey(db, k);
            collectMediaRefsInValue(keptSec, retainedMediaKeys);
          }
        }
      }

      for (const k of existingKeys) {
        if (k.startsWith(MED_PREFIX)) {
          const medId = k.slice(MED_PREFIX.length);
          if (!retainedMediaKeys.has(medId) && !mediaPuts.has(k)) {
            deletes.push(k);
          }
        }
      }
    } finally {
      try {
        db.close();
      } catch {
        // Ignore
      }
    }
  }

  await enqueueConfigMutation((curr) => ({
    nextConfig: {
      ...curr,
      portalMeta: resolvedMeta || curr.portalMeta || baseMeta,
      seededDefaultsApplied: true,
      isPlaceholderSeedOnly: false,
      hasServerSyncedOnce: true,
      pendingMeta: false,
      pendingSectionIds: [],
      lastSyncedAtIso: new Date().toISOString(),
    },
    extraPuts,
    deletes,
  }));

  clearLocalMediaRamCache();
  return loadLocalPortalState();
}

export interface VectorMigrationReport {
  scannedRecords: number;
  convertedImages: number;
  externalizedImages: number;
  failedImages: number;
}

/**
 * Sequentially converts all stored non-SVG raster images (data:image/webp, png, jpeg, etc.,
 * plus fake <svg><image .../></svg> wrappers and optionally preset asset images) in IndexedDB
 * into genuine Vector SVG files stored in the externalized med: store, releasing each image
 * immediately to keep iPadOS RAM flat.
 */
export async function migrateAllStoredImagesToVector(options?: {
  includeAssetPresets?: boolean;
  onProgress?: (info: { done: number; total: number; converted: number }) => void;
}): Promise<VectorMigrationReport> {
  const includePresets = Boolean(options?.includeAssetPresets);
  const db = await openLocalDb();
  if (!db) {
    return { scannedRecords: 0, convertedImages: 0, externalizedImages: 0, failedImages: 0 };
  }

  const report: VectorMigrationReport = {
    scannedRecords: 0,
    convertedImages: 0,
    externalizedImages: 0,
    failedImages: 0,
  };

  try {
    // List all keys first (lightweight string keys only, zero payload values kept in RAM)
    const allKeys: string[] = await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAllKeys();
      req.onsuccess = () => resolve((req.result || []).map(String));
      req.onerror = () => resolve([]);
    });

    const targetRecordKeys = allKeys.filter(
      (k) => k === CONFIG_KEY || k === CONTRIBUTIONS_KEY || k.startsWith(SEC_PREFIX)
    );
    const total = targetRecordKeys.length;
    const convertedCache = new Map<string, string>(); // originalUrl -> newRef

    const convertSingleUrl = async (rawUrl: string): Promise<{ nextUrl: string; changed: boolean }> => {
      const clean = (rawUrl || '').trim();
      if (!clean) return { nextUrl: rawUrl, changed: false };

      if (convertedCache.has(clean)) {
        return { nextUrl: convertedCache.get(clean)!, changed: true };
      }

      // Resolve idbmed:// pointer temporarily just to inspect/convert its target payload
      let sourcePayload = clean;
      if (isLocalMediaRef(clean)) {
        const stored = await readSingleKey(db, `${MED_PREFIX}${mediaKeyFromRef(clean)}`);
        const decoded = await decompressStoredMediaValue(stored);
        if (!decoded) {
          return { nextUrl: rawUrl, changed: false };
        }
        sourcePayload = decoded;
      }

      if (isAlreadyTrueVectorSvgUrl(sourcePayload) && !isCoarseStaircaseSvgUrl(sourcePayload)) {
        // Ensure inline SVG is externalized to idbmed:// so sec:* stays tiny
        if (!isLocalMediaRef(clean) && shouldExternalizeMediaString(sourcePayload)) {
          const id = computeMediaId(sourcePayload);
          const ref = `${LOCAL_MEDIA_URI_PREFIX}${id}`;
          const compressedVal = await compressMediaValueForIdb(sourcePayload);
          await putKeysOnOpenDb(db, [{ key: `${MED_PREFIX}${id}`, value: compressedVal }]);
          report.externalizedImages += 1;
          convertedCache.set(clean, ref);
          return { nextUrl: ref, changed: true };
        }
        return { nextUrl: rawUrl, changed: false };
      }

      const isLegacyStaircase = isCoarseStaircaseSvgUrl(sourcePayload);
      const isInlineRaster = sourcePayload.startsWith('data:image/');
      const isLocalPresetAsset =
        includePresets &&
        (sourcePayload.startsWith('/src/assets/') || /\.(jpg|jpeg|png|webp)(\?.*)?$/i.test(sourcePayload));

      if (!isInlineRaster && !isLocalPresetAsset && !isLegacyStaircase) {
        return { nextUrl: rawUrl, changed: false };
      }

      try {
        const svgDataUrl = await convertImageUrlToSvgDataUrl(sourcePayload, {
          maxSvgChars: 1_500_000,
          initialMaxDim: 1440,
        });
        const newId = computeMediaId(svgDataUrl);
        const newRef = `${LOCAL_MEDIA_URI_PREFIX}${newId}`;
        const compressedVal = await compressMediaValueForIdb(svgDataUrl);
        await putKeysOnOpenDb(db, [{ key: `${MED_PREFIX}${newId}`, value: compressedVal }]);
        report.convertedImages += 1;
        convertedCache.set(clean, newRef);
        // Yield briefly to avoid blocking iPadOS UI thread & allow canvas GC
        await new Promise((r) => setTimeout(r, 12));
        return { nextUrl: newRef, changed: true };
      } catch {
        report.failedImages += 1;
        return { nextUrl: rawUrl, changed: false };
      }
    };

    const transformObjectMediaFields = async (obj: unknown): Promise<{ value: unknown; changed: boolean }> => {
      if (!obj || typeof obj !== 'object') return { value: obj, changed: false };
      if (obj instanceof Date) return { value: obj.toISOString(), changed: true };
      if (Array.isArray(obj)) {
        let anyChanged = false;
        const nextArr = [];
        for (const item of obj) {
          const res = await transformObjectMediaFields(item);
          if (res.changed) anyChanged = true;
          nextArr.push(res.value);
        }
        return { value: anyChanged ? nextArr : obj, changed: anyChanged };
      }

      let anyChanged = false;
      const copy: Record<string, unknown> = { ...(obj as Record<string, unknown>) };
      for (const [k, v] of Object.entries(copy)) {
        if (MEDIA_FIELD_NAMES.has(k) && typeof v === 'string' && v.trim().length > 0) {
          const res = await convertSingleUrl(v);
          if (res.changed) {
            copy[k] = res.nextUrl;
            anyChanged = true;
          }
        } else if (v && typeof v === 'object') {
          const res = await transformObjectMediaFields(v);
          if (res.changed) {
            copy[k] = res.value;
            anyChanged = true;
          }
        }
      }
      return { value: anyChanged ? copy : obj, changed: anyChanged };
    };

    const activeMediaKeys = new Set<string>();

    for (let i = 0; i < targetRecordKeys.length; i += 1) {
      const key = targetRecordKeys[i];
      report.scannedRecords += 1;
      const val = await readSingleKey(db, key);
      if (val && typeof val === 'object') {
        const res = await transformObjectMediaFields(val);
        if (res.changed) {
          await putKeysOnOpenDb(db, [{ key, value: res.value }]);
        }
        collectMediaRefsInValue(res.changed ? res.value : val, activeMediaKeys);
      }
      options?.onProgress?.({
        done: i + 1,
        total,
        converted: report.convertedImages,
      });
    }

    // Remove orphaned unreferenced med: entries left behind after raster -> vector conversion
    const orphanedMedDeletes = allKeys
      .filter((k) => k.startsWith(MED_PREFIX) && !activeMediaKeys.has(k.slice(MED_PREFIX.length)));
    if (orphanedMedDeletes.length > 0) {
      await putKeysOnOpenDb(db, [], orphanedMedDeletes);
    }

    clearLocalMediaRamCache();
    return report;
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }
}

export interface LocalPortalStorageStats {
  sectionCount: number;
  mediaCount: number;
  estimatedBookBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
}

/**
 * Measures local IndexedDB book footprint (one cursor entry at a time to keep RAM flat)
 * and browser origin storage quota/usage via navigator.storage.estimate().
 */
export async function getLocalPortalStorageStats(): Promise<LocalPortalStorageStats> {
  let browserUsageBytes: number | null = null;
  let browserQuotaBytes: number | null = null;

  if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number' && Number.isFinite(est.usage)) {
        browserUsageBytes = est.usage;
      }
      if (typeof est.quota === 'number' && Number.isFinite(est.quota) && est.quota > 0) {
        browserQuotaBytes = est.quota;
      }
    } catch {
      // Ignore unsupported storage estimate
    }
  }

  let sectionCount = 0;
  let mediaCount = 0;
  let estimatedBookBytes = 0;

  const db = await openLocalDb();
  if (!db) {
    return {
      sectionCount,
      mediaCount,
      estimatedBookBytes,
      browserUsageBytes,
      browserQuotaBytes,
    };
  }

  try {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            resolve();
            return;
          }
          const key = String(cursor.key || '');
          const val = cursor.value;
          if (key.startsWith(SEC_PREFIX)) {
            sectionCount += 1;
          } else if (key.startsWith(MED_PREFIX)) {
            mediaCount += 1;
          }

          if (typeof val === 'string') {
            estimatedBookBytes += val.length;
          } else if (val instanceof Blob) {
            estimatedBookBytes += val.size;
          } else if (val && typeof val === 'object') {
            const maybePayload = val as { alg?: string; bytes?: unknown };
            if (maybePayload.bytes instanceof Uint8Array) {
              estimatedBookBytes += maybePayload.bytes.byteLength;
            } else if (maybePayload.bytes instanceof ArrayBuffer) {
              estimatedBookBytes += maybePayload.bytes.byteLength;
            } else {
              try {
                estimatedBookBytes += JSON.stringify(val).length;
              } catch {
                // Ignore unserializable object
              }
            }
          }
          cursor.continue();
        };
        req.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } finally {
    try {
      db.close();
    } catch {
      // Ignore
    }
  }

  return {
    sectionCount,
    mediaCount,
    estimatedBookBytes,
    browserUsageBytes,
    browserQuotaBytes,
  };
}


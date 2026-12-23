import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromCache,
  getDocFromServer,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  Unsubscribe,
  where,
} from 'firebase/firestore';
import {
  auth,
  db,
  emailToKey,
  handleFirestoreError,
  OperationType,
  ROOT_ADMIN_EMAIL,
} from '../firebase';
import {
  INITIAL_BULLETINS,
  INITIAL_FAULT_CODES,
  INITIAL_FLAT_RATES,
  INITIAL_MAINTENANCE,
  INITIAL_MANUALS,
  INITIAL_PARTS_BY_GROUP,
  INITIAL_WIRING,
  SCANIA_MAIN_GROUPS,
  createInitialPortalMeta,
} from '../data/scaniaStructure';
import {
  isSvgWrappingOnlyRasterImage,
} from '../utils/rasterToVectorSvg';
import {
  AccessGrant,
  AccountStatus,
  BackupRecord,
  ContentModuleKey,
  MainGroupDef,
  PickListDoc,
  PickListItem,
  PortalMeta,
  PortalSection,
  RolePermissions,
  SectionType,
  UserRole,
  VehicleModel,
  ViewerContribution,
} from '../types';

export const ALL_CONTENT_MODULES: ContentModuleKey[] = [
  'parts',
  'manuals',
  'maintenance',
  'wiring',
  'fault_codes',
  'bulletins',
  'flat_rates',
];

export const ALL_SECTION_IDS: string[] = [
  ...SCANIA_MAIN_GROUPS.map((g) => `parts_${g.code}`),
  'manuals',
  'maintenance',
  'wiring',
  'fault_codes',
  'bulletins',
  'flat_rates',
  'backup_history',
];

export function getDefaultPermissionsForRole(role: UserRole): RolePermissions {
  if (role === 'editor') {
    return {
      allowedModules: [...ALL_CONTENT_MODULES],
      canUsePickList: true,
      canContributeNotes: true,
      canPrintExport: true,
    };
  }
  if (role === 'viewer_contributor') {
    return {
      allowedModules: [...ALL_CONTENT_MODULES],
      canUsePickList: true,
      canContributeNotes: true,
      canPrintExport: true,
    };
  }
  return {
    allowedModules: [...ALL_CONTENT_MODULES],
    canUsePickList: true,
    canContributeNotes: false,
    canPrintExport: false,
  };
}

export function normalizePermissions(
  role: UserRole,
  perms?: Partial<RolePermissions> | null
): RolePermissions {
  const defaults = getDefaultPermissionsForRole(role);
  if (!perms) return defaults;
  return {
    allowedModules: Array.isArray(perms.allowedModules)
      ? perms.allowedModules.filter((m): m is ContentModuleKey =>
          ALL_CONTENT_MODULES.includes(m as ContentModuleKey)
        )
      : defaults.allowedModules,
    canUsePickList:
      typeof perms.canUsePickList === 'boolean' ? perms.canUsePickList : defaults.canUsePickList,
    canContributeNotes:
      typeof perms.canContributeNotes === 'boolean'
        ? perms.canContributeNotes
        : defaults.canContributeNotes,
    canPrintExport:
      typeof perms.canPrintExport === 'boolean' ? perms.canPrintExport : defaults.canPrintExport,
  };
}

const getCallerEmail = (): string => {
  return (auth.currentUser?.email || '').trim().toLowerCase();
};

const normalizeAdminEmails = (emails?: string[]): string[] => {
  const merged = Array.from(
    new Set([ROOT_ADMIN_EMAIL, ...(emails || []).map((e) => e.trim().toLowerCase()).filter(Boolean)])
  );
  return merged.slice(0, 10);
};

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export async function ensurePortalSeeded(activeAdminEmails: string[]): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  const caller = getCallerEmail();
  if (!caller) return;

  let currentOp: OperationType = OperationType.GET;
  let currentPath = 'portalMeta/config';
  const metaRef = doc(db, 'portalMeta', 'config');

  try {
    const admins = normalizeAdminEmails([caller, ...activeAdminEmails]);
    currentOp = OperationType.GET;
    currentPath = 'portalMeta/config';
    const snap = await getDoc(metaRef);

    if (!snap.exists()) {
      const initialMeta = stripUndefinedDeep(createInitialPortalMeta(caller));
      currentOp = OperationType.CREATE;
      currentPath = 'portalMeta/config';
      await setDoc(metaRef, {
        ...initialMeta,
        adminEmails: admins,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    for (const group of SCANIA_MAIN_GROUPS) {
      const secId = `parts_${group.code}`;
      const secRef = doc(db, 'portalSections', secId);
      currentOp = OperationType.GET;
      currentPath = `portalSections/${secId}`;
      const secSnap = await getDoc(secRef);
      if (!secSnap.exists()) {
        const sampleItems = stripUndefinedDeep(INITIAL_PARTS_BY_GROUP[group.code] || []);
        currentOp = OperationType.CREATE;
        await setDoc(secRef, {
          sectionType: 'parts',
          groupCode: group.code,
          groupTitle: group.title.slice(0, 120),
          items: sampleItems,
          updatedBy: caller,
          adminEmails: admins,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    const otherSections: Array<{
      id: string;
      sectionType: SectionType;
      groupCode: string;
      groupTitle: string;
      items: unknown[];
    }> = [
      { id: 'manuals', sectionType: 'manuals', groupCode: 'WM', groupTitle: 'Workshop Manuals & Torques', items: INITIAL_MANUALS },
      { id: 'maintenance', sectionType: 'maintenance', groupCode: 'MNT', groupTitle: 'Maintenance Schedules', items: INITIAL_MAINTENANCE },
      { id: 'wiring', sectionType: 'wiring', groupCode: 'WD', groupTitle: 'Wiring & Pneumatic Diagrams', items: INITIAL_WIRING },
      { id: 'fault_codes', sectionType: 'fault_codes', groupCode: 'DTC', groupTitle: 'Diagnostic Fault Codes', items: INITIAL_FAULT_CODES },
      { id: 'bulletins', sectionType: 'bulletins', groupCode: 'TSI', groupTitle: 'Service Bulletins & Campaigns', items: INITIAL_BULLETINS },
      { id: 'flat_rates', sectionType: 'flat_rates', groupCode: 'FRT', groupTitle: 'Flat Rate Standard Times', items: INITIAL_FLAT_RATES },
      { id: 'backup_history', sectionType: 'backup_history', groupCode: 'BKP', groupTitle: 'Cloud Backup Logs', items: [] },
    ];

    for (const sec of otherSections) {
      const secRef = doc(db, 'portalSections', sec.id);
      currentOp = OperationType.GET;
      currentPath = `portalSections/${sec.id}`;
      const secSnap = await getDoc(secRef);
      if (!secSnap.exists()) {
        currentOp = OperationType.CREATE;
        await setDoc(secRef, {
          sectionType: sec.sectionType,
          groupCode: sec.groupCode,
          groupTitle: sec.groupTitle,
          items: stripUndefinedDeep(sec.items),
          updatedBy: caller,
          adminEmails: admins,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, currentOp, currentPath);
  }
}

export function buildInitialLocalSeedData(ownerEmail: string): {
  meta: PortalMeta;
  sections: Record<string, PortalSection<unknown>>;
} {
  const caller = ownerEmail.trim().toLowerCase() || ROOT_ADMIN_EMAIL;
  const admins = normalizeAdminEmails([caller]);
  const nowIso = new Date().toISOString();
  const baseMeta = stripUndefinedDeep(createInitialPortalMeta(caller));
  const meta: PortalMeta = {
    ...baseMeta,
    adminEmails: admins,
    updatedBy: caller,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const sections: Record<string, PortalSection<unknown>> = {};
  for (const group of SCANIA_MAIN_GROUPS) {
    const secId = `parts_${group.code}`;
    sections[secId] = {
      id: secId,
      sectionType: 'parts',
      groupCode: group.code,
      groupTitle: group.title.slice(0, 120),
      items: stripUndefinedDeep(INITIAL_PARTS_BY_GROUP[group.code] || []),
      updatedBy: caller,
      adminEmails: admins,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  const otherSections: Array<{
    id: string;
    sectionType: SectionType;
    groupCode: string;
    groupTitle: string;
    items: unknown[];
  }> = [
    { id: 'manuals', sectionType: 'manuals', groupCode: 'WM', groupTitle: 'Workshop Manuals & Torques', items: INITIAL_MANUALS },
    { id: 'maintenance', sectionType: 'maintenance', groupCode: 'MNT', groupTitle: 'Maintenance Schedules', items: INITIAL_MAINTENANCE },
    { id: 'wiring', sectionType: 'wiring', groupCode: 'WD', groupTitle: 'Wiring & Pneumatic Diagrams', items: INITIAL_WIRING },
    { id: 'fault_codes', sectionType: 'fault_codes', groupCode: 'DTC', groupTitle: 'Diagnostic Fault Codes', items: INITIAL_FAULT_CODES },
    { id: 'bulletins', sectionType: 'bulletins', groupCode: 'TSI', groupTitle: 'Service Bulletins & Campaigns', items: INITIAL_BULLETINS },
    { id: 'flat_rates', sectionType: 'flat_rates', groupCode: 'FRT', groupTitle: 'Flat Rate Standard Times', items: INITIAL_FLAT_RATES },
    { id: 'backup_history', sectionType: 'backup_history', groupCode: 'BKP', groupTitle: 'Cloud Backup Logs', items: [] },
  ];

  for (const sec of otherSections) {
    sections[sec.id] = {
      id: sec.id,
      sectionType: sec.sectionType,
      groupCode: sec.groupCode,
      groupTitle: sec.groupTitle,
      items: stripUndefinedDeep(sec.items),
      updatedBy: caller,
      adminEmails: admins,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }

  return { meta, sections };
}

export function subscribeMyAccessGrant(
  email: string,
  onData: (grant: AccessGrant | null) => void
): Unsubscribe {
  const key = emailToKey(email);
  const path = `accessGrants/${key}`;
  return onSnapshot(
    doc(db, 'accessGrants', key),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
      } else {
        const data = snap.data() as Omit<AccessGrant, 'id'>;
        onData({
          id: snap.id,
          ...data,
          permissions: normalizePermissions(data.role, data.permissions),
        });
      }
    },
    (err) => {
      console.warn(`Firestore listener error (${path}):`, err);
    }
  );
}

export function subscribeAllAccessGrants(
  onData: (grants: AccessGrant[]) => void
): Unsubscribe {
  const path = 'accessGrants';
  const caller = getCallerEmail();
  const ref =
    caller && caller !== ROOT_ADMIN_EMAIL
      ? query(collection(db, 'accessGrants'), where('adminEmails', 'array-contains', caller))
      : collection(db, 'accessGrants');

  return onSnapshot(
    ref,
    (snap) => {
      const list: AccessGrant[] = snap.docs.map((d) => {
        const data = d.data() as Omit<AccessGrant, 'id'>;
        return {
          id: d.id,
          ...data,
          permissions: normalizePermissions(data.role, data.permissions),
        };
      });
      list.sort((a, b) => a.email.localeCompare(b.email));
      onData(list);
    },
    (err) => {
      console.warn(`Firestore listener error (${path}):`, err);
    }
  );
}

export async function upsertAccessGrant(params: {
  email: string;
  displayName: string;
  department: string;
  role: UserRole;
  status: AccountStatus;
  permissions: RolePermissions;
  authProvisioned?: boolean;
  notes: string;
  adminEmails: string[];
}): Promise<void> {
  const normalizedEmail = params.email.trim().toLowerCase().slice(0, 120);
  const grantId = emailToKey(normalizedEmail);
  const path = `accessGrants/${grantId}`;
  const ref = doc(db, 'accessGrants', grantId);
  const caller = getCallerEmail();
  const admins = normalizeAdminEmails(params.adminEmails);
  const cleanPerms = normalizePermissions(params.role, params.permissions);

  let op: OperationType = OperationType.GET;
  try {
    const existing = await getDoc(ref);
    if (!existing.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, {
        email: normalizedEmail,
        displayName: params.displayName.trim().slice(0, 100) || normalizedEmail,
        department: params.department.trim().slice(0, 80),
        role: params.role,
        status: params.status,
        permissions: cleanPerms,
        authProvisioned: Boolean(params.authProvisioned),
        notes: params.notes.trim().slice(0, 300),
        grantedByEmail: caller,
        adminEmails: admins,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.UPDATE;
      const prevData = existing.data() as Partial<AccessGrant>;
      await updateDoc(ref, {
        displayName: params.displayName.trim().slice(0, 100) || normalizedEmail,
        department: params.department.trim().slice(0, 80),
        role: params.role,
        status: params.status,
        permissions: cleanPerms,
        authProvisioned:
          typeof params.authProvisioned === 'boolean'
            ? params.authProvisioned
            : Boolean(prevData.authProvisioned),
        notes: params.notes.trim().slice(0, 300),
        adminEmails: admins,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function removeAccessGrant(grantId: string): Promise<void> {
  const path = `accessGrants/${grantId}`;
  try {
    await deleteDoc(doc(db, 'accessGrants', grantId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/* VIEWER CONTRIBUTIONS */
export function subscribeViewerContributions(
  uid: string,
  isEditor: boolean,
  onData: (items: ViewerContribution[]) => void
): Unsubscribe {
  const path = 'viewerContributions';
  const caller = getCallerEmail();
  const ref = !isEditor
    ? query(collection(db, 'viewerContributions'), where('authorUid', '==', uid))
    : caller && caller !== ROOT_ADMIN_EMAIL
    ? query(collection(db, 'viewerContributions'), where('adminEmails', 'array-contains', caller))
    : collection(db, 'viewerContributions');

  return onSnapshot(
    ref,
    (snap) => {
      const list: ViewerContribution[] = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<ViewerContribution, 'id'>),
      }));
      onData(list);
    },
    (err) => {
      console.warn(`Firestore listener error (${path}):`, err);
    }
  );
}

function sanitizePartNumbersList(raw?: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((p) => p.trim().toUpperCase().slice(0, 64))
        .filter(Boolean)
    )
  ).slice(0, 20);
}

export async function createViewerContribution(params: {
  authorUid: string;
  authorName: string;
  vehicleId?: string;
  vin?: string;
  targetModule: ContentModuleKey;
  targetCode: string;
  targetTitle: string;
  note: string;
  relatedPartNumbers?: string[];
  imageUrl?: string;
  imageCaption?: string;
  adminEmails: string[];
}): Promise<void> {
  const path = 'viewerContributions';
  const caller = getCallerEmail();
  const admins = normalizeAdminEmails(params.adminEmails);
  const cleanImageUrl = (params.imageUrl || '').trim().slice(0, 150000);
  const cleanImageCaption = (params.imageCaption || '').trim().slice(0, 200);
  const cleanPartNumbers = sanitizePartNumbersList(params.relatedPartNumbers);

  try {
    await addDoc(collection(db, 'viewerContributions'), {
      authorUid: params.authorUid,
      authorEmail: caller,
      authorName: params.authorName.trim().slice(0, 100) || caller,
      vehicleId: (params.vehicleId || '').trim().slice(0, 64),
      vin: (params.vin || '').trim().toUpperCase().slice(0, 64),
      targetModule: params.targetModule,
      targetCode: params.targetCode.trim().slice(0, 64),
      targetTitle: params.targetTitle.trim().slice(0, 160),
      note: params.note.trim().slice(0, 1000),
      relatedPartNumbers: cleanPartNumbers,
      imageUrl: cleanImageUrl,
      imageCaption: cleanImageCaption,
      status: 'open',
      adminEmails: admins,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateViewerContribution(params: {
  id: string;
  vehicleId?: string;
  vin?: string;
  targetModule: ContentModuleKey;
  targetCode: string;
  targetTitle: string;
  note: string;
  relatedPartNumbers?: string[];
  imageUrl?: string;
  imageCaption?: string;
  status: 'open' | 'reviewed' | 'resolved';
  adminEmails: string[];
  isEditor: boolean;
}): Promise<void> {
  const path = `viewerContributions/${params.id}`;
  const admins = normalizeAdminEmails(params.adminEmails);
  const cleanImageUrl = (params.imageUrl || '').trim().slice(0, 150000);
  const cleanImageCaption = (params.imageCaption || '').trim().slice(0, 200);
  const cleanPartNumbers = sanitizePartNumbersList(params.relatedPartNumbers);

  try {
    if (params.isEditor) {
      await updateDoc(doc(db, 'viewerContributions', params.id), {
        vehicleId: (params.vehicleId || '').trim().slice(0, 64),
        vin: (params.vin || '').trim().toUpperCase().slice(0, 64),
        targetModule: params.targetModule,
        targetCode: params.targetCode.trim().slice(0, 64),
        targetTitle: params.targetTitle.trim().slice(0, 160),
        note: params.note.trim().slice(0, 1000),
        relatedPartNumbers: cleanPartNumbers,
        imageUrl: cleanImageUrl,
        imageCaption: cleanImageCaption,
        status: params.status,
        adminEmails: admins,
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'viewerContributions', params.id), {
        vehicleId: (params.vehicleId || '').trim().slice(0, 64),
        vin: (params.vin || '').trim().toUpperCase().slice(0, 64),
        targetModule: params.targetModule,
        targetCode: params.targetCode.trim().slice(0, 64),
        targetTitle: params.targetTitle.trim().slice(0, 160),
        note: params.note.trim().slice(0, 1000),
        relatedPartNumbers: cleanPartNumbers,
        imageUrl: cleanImageUrl,
        imageCaption: cleanImageCaption,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteViewerContribution(id: string): Promise<void> {
  const path = `viewerContributions/${id}`;
  try {
    await deleteDoc(doc(db, 'viewerContributions', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribePortalMeta(
  onData: (meta: PortalMeta | null) => void
): Unsubscribe {
  const path = 'portalMeta/config';
  return onSnapshot(
    doc(db, 'portalMeta', 'config'),
    (snap) => {
      onData(snap.exists() ? (snap.data() as PortalMeta) : null);
    },
    (err) => {
      console.warn(`Firestore listener error (${path}):`, err);
    }
  );
}

export function subscribePortalSection<T>(
  sectionId: string,
  onData: (section: PortalSection<T> | null) => void
): Unsubscribe {
  const path = `portalSections/${sectionId}`;
  return onSnapshot(
    doc(db, 'portalSections', sectionId),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
      } else {
        onData({
          id: snap.id,
          ...(snap.data() as Omit<PortalSection<T>, 'id'>),
        });
      }
    },
    (err) => {
      console.warn(`Firestore listener error (${path}):`, err);
    }
  );
}

export async function fetchLatestPortalMetaOnce(): Promise<PortalMeta | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  if (!auth.currentUser?.emailVerified) return null;
  try {
    const snap = await getDocFromServer(doc(db, 'portalMeta', 'config'));
    return snap.exists() ? (snap.data() as PortalMeta) : null;
  } catch {
    return null;
  }
}

export async function updatePortalConfig(params: {
  portalTitle: string;
  subtitle: string;
  vehicles: VehicleModel[];
  mainGroups?: MainGroupDef[];
  macMiniServerUrl?: string;
  macMiniServerLabel?: string;
  macMiniAccessToken?: string;
  adminEmails: string[];
}): Promise<void> {
  const path = 'portalMeta/config';
  const ref = doc(db, 'portalMeta', 'config');
  const caller = getCallerEmail();
  const cleanVehicles = stripUndefinedDeep(params.vehicles.slice(0, 100));
  const cleanMainGroups =
    Array.isArray(params.mainGroups) && params.mainGroups.length > 0
      ? params.mainGroups
          .slice(0, 60)
          .map((g) => ({
            code: String(g.code || '').trim().slice(0, 16),
            title: String(g.title || '').trim().slice(0, 80),
            subtitle: String(g.subtitle || '').trim().slice(0, 140),
          }))
          .filter((g) => g.code && g.title)
      : undefined;
  const cleanTitle = (params.portalTitle || 'Portal SS9').trim().slice(0, 100) || 'Portal SS9';
  const cleanSubtitle = (params.subtitle || '').trim().slice(0, 120);
  const cleanServerUrl =
    typeof params.macMiniServerUrl === 'string'
      ? params.macMiniServerUrl.trim().slice(0, 300)
      : undefined;
  const cleanServerLabel =
    typeof params.macMiniServerLabel === 'string'
      ? params.macMiniServerLabel.trim().slice(0, 80)
      : undefined;
  const cleanServerToken =
    typeof params.macMiniAccessToken === 'string'
      ? params.macMiniAccessToken.trim().slice(0, 120)
      : undefined;
  const admins = normalizeAdminEmails(params.adminEmails);

  if (!caller) {
    throw new Error('Autentikasi Firebase diperlukan sebelum mengupdate server Firestore.');
  }

  let op: OperationType = OperationType.GET;
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      op = OperationType.CREATE;
      const baseMeta = stripUndefinedDeep(createInitialPortalMeta(caller));
      await setDoc(ref, {
        ...baseMeta,
        portalTitle: cleanTitle,
        subtitle: cleanSubtitle,
        vehicles: cleanVehicles,
        ...(cleanMainGroups && cleanMainGroups.length > 0 ? { mainGroups: cleanMainGroups } : {}),
        ...(cleanServerUrl !== undefined ? { macMiniServerUrl: cleanServerUrl } : {}),
        ...(cleanServerLabel !== undefined ? { macMiniServerLabel: cleanServerLabel } : {}),
        ...(cleanServerToken !== undefined ? { macMiniAccessToken: cleanServerToken } : {}),
        adminEmails: admins,
        updatedBy: caller,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.UPDATE;
      const existingData = snap.data() as Partial<PortalMeta>;
      const fallback = stripUndefinedDeep(createInitialPortalMeta(caller));
      const repairPatch: Record<string, unknown> = {
        portalTitle: cleanTitle,
        subtitle: cleanSubtitle,
        vehicles: cleanVehicles,
        updatedBy: caller,
        updatedAt: serverTimestamp(),
      };
      if (cleanMainGroups && cleanMainGroups.length > 0) {
        repairPatch.mainGroups = cleanMainGroups;
      }
      if (cleanServerUrl !== undefined) {
        repairPatch.macMiniServerUrl = cleanServerUrl;
      }
      if (cleanServerLabel !== undefined) {
        repairPatch.macMiniServerLabel = cleanServerLabel;
      }
      if (cleanServerToken !== undefined) {
        repairPatch.macMiniAccessToken = cleanServerToken;
      }
      if (typeof existingData.autoBackupEnabled !== 'boolean') {
        repairPatch.autoBackupEnabled = fallback.autoBackupEnabled;
      }
      if (typeof existingData.backupFrequencyHours !== 'number') {
        repairPatch.backupFrequencyHours = fallback.backupFrequencyHours;
      }
      if (typeof existingData.lastBackupAt !== 'string') {
        repairPatch.lastBackupAt = '';
      }
      if (typeof existingData.lastBackupDriveFileId !== 'string') {
        repairPatch.lastBackupDriveFileId = '';
      }
      if (typeof existingData.lastBackupFileName !== 'string') {
        repairPatch.lastBackupFileName = '';
      }
      if (typeof existingData.lastBackupBy !== 'string') {
        repairPatch.lastBackupBy = '';
      }
      if (!existingData.createdAt) {
        repairPatch.createdAt = serverTimestamp();
      }
      await updateDoc(ref, repairPatch);
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function updateBackupMeta(params: {
  autoBackupEnabled: boolean;
  backupFrequencyHours: number;
  lastBackupAt: string;
  lastBackupDriveFileId: string;
  lastBackupFileName: string;
  lastBackupBy: string;
}): Promise<void> {
  const path = 'portalMeta/config';
  const ref = doc(db, 'portalMeta', 'config');
  const caller = getCallerEmail();
  if (!caller) {
    throw new Error('Autentikasi Firebase diperlukan sebelum mengupdate metadata backup.');
  }
  let op: OperationType = OperationType.GET;
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      op = OperationType.CREATE;
      const baseMeta = stripUndefinedDeep(createInitialPortalMeta(caller));
      await setDoc(ref, {
        ...baseMeta,
        autoBackupEnabled: params.autoBackupEnabled,
        backupFrequencyHours: Math.max(1, Math.min(168, params.backupFrequencyHours)),
        lastBackupAt: params.lastBackupAt.slice(0, 64),
        lastBackupDriveFileId: params.lastBackupDriveFileId.slice(0, 120),
        lastBackupFileName: params.lastBackupFileName.slice(0, 200),
        lastBackupBy: params.lastBackupBy.slice(0, 120),
        updatedBy: caller,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.UPDATE;
      const existingData = snap.data() as Partial<PortalMeta>;
      const patch: Record<string, unknown> = {
        autoBackupEnabled: params.autoBackupEnabled,
        backupFrequencyHours: Math.max(1, Math.min(168, params.backupFrequencyHours)),
        lastBackupAt: params.lastBackupAt.slice(0, 64),
        lastBackupDriveFileId: params.lastBackupDriveFileId.slice(0, 120),
        lastBackupFileName: params.lastBackupFileName.slice(0, 200),
        lastBackupBy: params.lastBackupBy.slice(0, 120),
        updatedBy: caller,
        updatedAt: serverTimestamp(),
      };
      if (!existingData.createdAt) {
        patch.createdAt = serverTimestamp();
      }
      await updateDoc(ref, patch);
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export const SECTION_SAFE_BYTE_LIMIT = 900_000;

export function estimateSectionPayloadBytes(items: unknown[]): number {
  try {
    const json = JSON.stringify(items);
    return new Blob([json]).size;
  } catch {
    return 0;
  }
}

export async function pullPortalSnapshotFromLocalCache(): Promise<{
  meta: PortalMeta | null;
  sections: Record<string, PortalSection<unknown>>;
  contributions: ViewerContribution[];
}> {
  let meta: PortalMeta | null = null;
  const sections: Record<string, PortalSection<unknown>> = {};
  const contributions: ViewerContribution[] = [];

  try {
    const metaSnap = await getDocFromCache(doc(db, 'portalMeta', 'config'));
    if (metaSnap.exists()) {
      meta = metaSnap.data() as PortalMeta;
    }
  } catch {
    // Cache miss or uninitialized
  }

  try {
    const secSnaps = await getDocsFromCache(collection(db, 'portalSections'));
    secSnaps.forEach((snap) => {
      sections[snap.id] = {
        id: snap.id,
        ...(snap.data() as Omit<PortalSection<unknown>, 'id'>),
      };
    });
  } catch {
    // Cache miss
  }

  try {
    const contribSnaps = await getDocsFromCache(collection(db, 'viewerContributions'));
    contribSnaps.forEach((snap) => {
      contributions.push({
        id: snap.id,
        ...(snap.data() as Omit<ViewerContribution, 'id'>),
      });
    });
  } catch {
    // Cache miss
  }

  return { meta, sections, contributions };
}

export async function pullPortalSnapshotFromServer(options?: {
  isEditor?: boolean;
}): Promise<{
  meta: PortalMeta | null;
  sections: Record<string, PortalSection<unknown>>;
  contributions: ViewerContribution[];
}> {
  let meta: PortalMeta | null = null;
  const sections: Record<string, PortalSection<unknown>> = {};
  const contributions: ViewerContribution[] = [];
  const caller = getCallerEmail();
  const isEditorCaller = options?.isEditor ?? caller === ROOT_ADMIN_EMAIL;

  try {
    const metaSnap = await getDocFromServer(doc(db, 'portalMeta', 'config'));
    meta = metaSnap.exists() ? (metaSnap.data() as PortalMeta) : null;
  } catch (err) {
    try {
      const cachedMeta = await getDocFromCache(doc(db, 'portalMeta', 'config'));
      if (cachedMeta.exists()) {
        meta = cachedMeta.data() as PortalMeta;
      } else {
        throw err;
      }
    } catch {
      handleFirestoreError(err, OperationType.GET, 'portalMeta/config');
    }
  }

  try {
    if (isEditorCaller) {
      const secSnaps = await getDocsFromServer(collection(db, 'portalSections'));
      secSnaps.forEach((snap) => {
        sections[snap.id] = {
          id: snap.id,
          ...(snap.data() as Omit<PortalSection<unknown>, 'id'>),
        };
      });
    } else {
      const dynamicGroups =
        Array.isArray(meta?.mainGroups) && meta.mainGroups.length > 0
          ? meta.mainGroups
          : SCANIA_MAIN_GROUPS;
      const viewerSectionIds = Array.from(
        new Set([
          ...ALL_SECTION_IDS.filter((id) => id !== 'backup_history'),
          ...dynamicGroups.map((g) => `parts_${g.code}`),
        ])
      );
      const secSnaps = await Promise.all(
        viewerSectionIds.map((secId) =>
          getDocFromServer(doc(db, 'portalSections', secId)).catch(() => null)
        )
      );
      for (const snap of secSnaps) {
        if (snap && snap.exists()) {
          sections[snap.id] = {
            id: snap.id,
            ...(snap.data() as Omit<PortalSection<unknown>, 'id'>),
          };
        }
      }
    }
  } catch (err) {
    try {
      const cachedSecs = await getDocsFromCache(collection(db, 'portalSections'));
      if (!cachedSecs.empty) {
        cachedSecs.forEach((snap) => {
          sections[snap.id] = {
            id: snap.id,
            ...(snap.data() as Omit<PortalSection<unknown>, 'id'>),
          };
        });
      } else {
        throw err;
      }
    } catch {
      handleFirestoreError(err, OperationType.LIST, 'portalSections');
    }
  }

  try {
    const uid = auth.currentUser?.uid;
    const contribQuery = isEditorCaller
      ? caller && caller !== ROOT_ADMIN_EMAIL
        ? query(collection(db, 'viewerContributions'), where('adminEmails', 'array-contains', caller))
        : collection(db, 'viewerContributions')
      : uid
      ? query(collection(db, 'viewerContributions'), where('authorUid', '==', uid))
      : null;

    if (contribQuery) {
      const contribSnaps = await getDocsFromServer(contribQuery);
      contribSnaps.forEach((snap) => {
        contributions.push({
          id: snap.id,
          ...(snap.data() as Omit<ViewerContribution, 'id'>),
        });
      });
    }
  } catch {
    // Optional: non-blocking if contributions collection is empty or restricted
  }

  return { meta, sections, contributions };
}

export async function savePortalSectionItems<T>(params: {
  sectionId: string;
  sectionType: SectionType;
  groupCode: string;
  groupTitle: string;
  items: T[];
  adminEmails: string[];
}): Promise<void> {
  const path = `portalSections/${params.sectionId}`;
  const ref = doc(db, 'portalSections', params.sectionId);
  const caller = getCallerEmail();
  const admins = normalizeAdminEmails(params.adminEmails);
  const boundedItems = stripUndefinedDeep(params.items.slice(0, 500));

  const payloadBytes = estimateSectionPayloadBytes(boundedItems);
  if (payloadBytes > SECTION_SAFE_BYTE_LIMIT) {
    const kb = Math.round(payloadBytes / 1024);
    throw new Error(
      `Ukuran data grup ini (${kb} KB) melebihi batas aman Firestore (900 KB / 1 MB per dokumen). Gunakan tautan URL gambar eksternal atau kurangi gambar unggahan lokal di grup ini.`
    );
  }

  let op: OperationType = OperationType.GET;
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, {
        sectionType: params.sectionType,
        groupCode: params.groupCode.slice(0, 16),
        groupTitle: params.groupTitle.trim().slice(0, 120),
        items: boundedItems,
        updatedBy: caller,
        adminEmails: admins,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.UPDATE;
      await updateDoc(ref, {
        groupTitle: params.groupTitle.trim().slice(0, 120),
        items: boundedItems,
        updatedBy: caller,
        adminEmails: admins,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

export async function appendBackupRecord(
  record: BackupRecord,
  existingItems: BackupRecord[],
  adminEmails: string[]
): Promise<void> {
  const next = [record, ...existingItems].slice(0, 100);
  await savePortalSectionItems({
    sectionId: 'backup_history',
    sectionType: 'backup_history',
    groupCode: 'BKP',
    groupTitle: 'Cloud Backup Logs',
    items: next,
    adminEmails,
  });
}

export async function fetchFullSnapshotForBackup(): Promise<{
  meta: PortalMeta | null;
  sections: Record<string, PortalSection<unknown>>;
  accessGrants: AccessGrant[];
}> {
  try {
    const metaSnap = await getDoc(doc(db, 'portalMeta', 'config'));
    const meta = metaSnap.exists() ? (metaSnap.data() as PortalMeta) : null;

    const sections: Record<string, PortalSection<unknown>> = {};
    const secSnaps = await getDocs(collection(db, 'portalSections'));
    secSnaps.forEach((d) => {
      sections[d.id] = { id: d.id, ...(d.data() as Omit<PortalSection<unknown>, 'id'>) };
    });

    const grantSnaps = await getDocs(collection(db, 'accessGrants'));
    const accessGrants: AccessGrant[] = grantSnaps.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<AccessGrant, 'id'>),
    }));

    return { meta, sections, accessGrants };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'portalSections');
  }
}

export async function restoreSnapshotData(params: {
  meta?: Partial<PortalMeta> | null;
  sections?: Record<string, PortalSection<unknown>>;
  adminEmails: string[];
}): Promise<void> {
  if (params.meta) {
    await updatePortalConfig({
      portalTitle: params.meta.portalTitle || 'Portal SS9',
      subtitle: params.meta.subtitle || '',
      vehicles: Array.isArray(params.meta.vehicles) ? params.meta.vehicles : [],
      mainGroups: Array.isArray(params.meta.mainGroups) ? params.meta.mainGroups : undefined,
      adminEmails: params.adminEmails,
    });
  }
  if (params.sections) {
    for (const [sectionId, sec] of Object.entries(params.sections)) {
      if (!sec || !sec.sectionType || sectionId === 'backup_history') continue;
      await savePortalSectionItems({
        sectionId,
        sectionType: sec.sectionType,
        groupCode: sec.groupCode || '00',
        groupTitle: sec.groupTitle || sectionId,
        items: Array.isArray(sec.items) ? sec.items : [],
        adminEmails: params.adminEmails,
      });
    }
  }
}

export function subscribePickList(
  uid: string,
  onData: (items: PickListItem[]) => void
): Unsubscribe {
  const path = `pickLists/${uid}`;
  return onSnapshot(
    doc(db, 'pickLists', uid),
    (snap) => {
      if (!snap.exists()) {
        onData([]);
      } else {
        const data = snap.data() as PickListDoc;
        onData(Array.isArray(data.items) ? data.items : []);
      }
    },
    (err) => {
      console.warn(`Firestore listener error (${path}):`, err);
    }
  );
}

export async function savePickListItems(
  uid: string,
  items: PickListItem[]
): Promise<void> {
  const path = `pickLists/${uid}`;
  const ref = doc(db, 'pickLists', uid);
  const caller = getCallerEmail();
  const bounded = items.slice(0, 200);
  let op: OperationType = OperationType.GET;
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      op = OperationType.CREATE;
      await setDoc(ref, {
        ownerUid: uid,
        ownerEmail: caller,
        items: bounded,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      op = OperationType.UPDATE;
      await updateDoc(ref, {
        items: bounded,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, op, path);
  }
}

function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fastSanitizeLargeSvg(rawSvg: string): string {
  const trimmed = rawSvg.trim();
  const svgStartIdx = trimmed.search(/<svg\b/i);
  const svgEndIdx = trimmed.search(/<\/svg>\s*$/i);
  if (svgStartIdx < 0 || svgEndIdx < 0) {
    throw new Error('Berkas SVG tidak valid atau rusak.');
  }
  const svgSlice = trimmed
    .slice(svgStartIdx)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\s*(script|foreignobject|iframe|object|embed|audio|video)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|foreignobject|iframe|object|embed|audio|video)\b[^>]*\/\s*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|xlink:href|src)\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:text\/html)[^"]*"|'\s*(?:javascript:|vbscript:|data:text\/html)[^']*')/gi, '')
    .replace(/>\s+</g, '><')
    .trim();

  if (!/^<svg\b/i.test(svgSlice)) {
    throw new Error('Berkas SVG tidak valid atau rusak.');
  }
  if (!/\bxmlns\s*=/i.test(svgSlice.slice(0, svgSlice.indexOf('>') + 1))) {
    return svgSlice.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return svgSlice;
}

export function sanitizeSvgToDataUrl(rawSvg: string, maxDataUrlLength = 8_000_000): string {
  let serialized = '';
  if (rawSvg.length > 1_500_000) {
    serialized = fastSanitizeLargeSvg(rawSvg);
  } else {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawSvg, 'image/svg+xml');
    const parserErr = doc.querySelector('parsererror');
    const root = doc.documentElement;
    if (parserErr || !root || root.tagName.toLowerCase() !== 'svg') {
      throw new Error('Berkas SVG tidak valid atau rusak.');
    }

    const blockedTags = new Set([
      'script',
      'foreignobject',
      'iframe',
      'object',
      'embed',
      'audio',
      'video',
    ]);

    const walkAndClean = (el: Element) => {
      const children = Array.from(el.children);
      for (const child of children) {
        if (blockedTags.has(child.tagName.toLowerCase())) {
          child.remove();
          continue;
        }
        walkAndClean(child);
      }

      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim();
        if (name.startsWith('on')) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (
          (name === 'href' || name === 'xlink:href' || name === 'src') &&
          /^(javascript:|vbscript:|data:text\/html)/i.test(val)
        ) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (name === 'style' && /(expression\s*\(|javascript:|url\s*\(\s*['"]?\s*https?:)/i.test(val)) {
          el.removeAttribute(attr.name);
        }
      }

      if (el.tagName.toLowerCase() === 'style' && el.textContent) {
        el.textContent = el.textContent.replace(
          /(expression\s*\([^)]*\)|javascript:|url\s*\(\s*['"]?\s*https?:[^)]*\))/gi,
          ''
        );
      }
    };

    walkAndClean(root);
    if (!root.getAttribute('xmlns')) {
      root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    }

    serialized = new XMLSerializer()
      .serializeToString(root)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/>\s+</g, '><')
      .trim();
  }

  const dataUrl = `data:image/svg+xml;base64,${encodeUtf8ToBase64(serialized)}`;
  if (dataUrl.length > maxDataUrlLength) {
    const actualKb = Math.round(dataUrl.length / 1024);
    const maxKb = Math.round(maxDataUrlLength / 1024);
    throw new Error(
      `Ukuran SVG vektor (${actualKb} KB) melebihi batas aman penyimpanan (${maxKb} KB). Sederhanakan layer SVG atau gunakan URL eksternal.`
    );
  }
  return dataUrl;
}

export function compressCanvasToWebpDataUrl(
  canvas: HTMLCanvasElement,
  targetMaxChars = 650000,
  minQuality = 0.65
): string {
  const testWebp = canvas.toDataURL('image/webp', 0.85);
  const mime = testWebp.startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';

  let quality = 0.9;
  let dataUrl = canvas.toDataURL(mime, quality);
  while (dataUrl.length > targetMaxChars && quality > minQuality) {
    quality = Number((quality - 0.06).toFixed(2));
    dataUrl = canvas.toDataURL(mime, quality);
  }
  return dataUrl;
}

export async function compressImageFileToDataUrl(
  file: File,
  options?: { maxSvgDataUrlLength?: number; targetWebpChars?: number }
): Promise<string> {
  const maxSvgLimit = Math.max(options?.maxSvgDataUrlLength ?? 60_000_000, 8_000_000);
  const isSvg =
    file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');

  if (isSvg) {
    const rawText = await file.text();
    return sanitizeSvgToDataUrl(rawText, maxSvgLimit);
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca berkas gambar.'));
    reader.onload = () => {
      const originalDataUrl = String(reader.result);
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak valid.'));
      img.onload = () => {
        const maxDim = 2200;
        const targetChars = Math.max(options?.targetWebpChars ?? 750_000, 650_000);
        // Preserve original bitmap file verbatim when already compact and within 2200px
        if (
          Math.max(img.width, img.height) <= maxDim &&
          originalDataUrl.length <= targetChars
        ) {
          resolve(originalDataUrl);
          return;
        }
        const scale = Math.min(1, maxDim / Math.max(1, img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        try {
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas context tidak tersedia.'));
            return;
          }
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, w, h);

          const compressed = compressCanvasToWebpDataUrl(canvas, targetChars, 0.72);
          resolve(compressed);
        } catch (err) {
          reject(err instanceof Error ? err : new Error('Gagal memproses berkas gambar.'));
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      };
      img.src = originalDataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export async function precacheAppShellResources(): Promise<boolean> {
  if (import.meta.env.DEV || typeof window === 'undefined' || typeof caches === 'undefined') {
    return false;
  }
  try {
    const pagesCache = await caches.open('portal-ss9-pages-cache');
    const assetsCache = await caches.open('portal-ss9-app-assets-v2');

    for (const navPath of ['/', '/index.html']) {
      try {
        const res = await fetch(navPath, { mode: 'same-origin', cache: 'reload' });
        if (res.ok) {
          await pagesCache.put(navPath, res.clone());
          await assetsCache.put(navPath, res);
        }
      } catch {
        // Ignore single-path failure
      }
    }

    const staticShellUrls = new Set<string>([
      '/manifest.webmanifest',
      '/icon.svg',
      '/apple-touch-icon.png',
      '/pwa-192x192.png',
      '/pwa-512x512.png',
      '/pwa-maskable-512x512.png',
    ]);

    document.querySelectorAll('script[src], link[rel="stylesheet"][href], link[rel="manifest"][href]').forEach((el) => {
      const rawUrl = el.getAttribute('src') || el.getAttribute('href') || '';
      if (!rawUrl) return;
      try {
        const parsed = new URL(rawUrl, window.location.origin);
        if (parsed.origin === window.location.origin) {
          staticShellUrls.add(parsed.pathname + parsed.search);
        }
      } catch {
        // Ignore malformed URL
      }
    });

    if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      for (const entry of entries) {
        try {
          const parsed = new URL(entry.name, window.location.origin);
          if (
            parsed.origin === window.location.origin &&
            (entry.initiatorType === 'script' ||
              entry.initiatorType === 'link' ||
              entry.initiatorType === 'css' ||
              /\.(js|mjs|css|woff2?|svg|png|json)$/i.test(parsed.pathname))
          ) {
            staticShellUrls.add(parsed.pathname + parsed.search);
          }
        } catch {
          // Ignore malformed entry URL
        }
      }
    }

    await Promise.all(
      Array.from(staticShellUrls).map(async (assetUrl) => {
        try {
          const res = await fetch(assetUrl, { mode: 'same-origin', cache: 'reload' });
          if (!res.ok) return;
          const contentType = (res.headers.get('content-type') || '').toLowerCase();
          // Guard against SPA HTML fallbacks being cached under JS/CSS/JSON/image keys
          if (contentType.includes('text/html')) return;
          await assetsCache.put(assetUrl, res);
        } catch {
          // Ignore individual asset failure
        }
      })
    );

    if ('serviceWorker' in navigator) {
      await navigator.serviceWorker.ready.catch(() => undefined);
    }
    return true;
  } catch {
    return false;
  }
}

export async function precachePortalImageUrls(
  urls: string[]
): Promise<{ cachedCount: number; skippedCount: number; appShellReady: boolean }> {
  const uniqueUrls = Array.from(
    new Set(
      urls
        .map((u) => u.trim())
        .filter((u) => u.length > 0 && !u.startsWith('data:'))
    )
  );

  if (typeof caches === 'undefined') {
    return { cachedCount: 0, skippedCount: uniqueUrls.length, appShellReady: false };
  }

  const appShellReady = await precacheAppShellResources();

  let cachedCount = 0;
  let skippedCount = 0;
  const cache = await caches.open('portal-ss9-diagrams-cache');

  await Promise.all(
    uniqueUrls.map(async (url) => {
      try {
        const isSameOrigin = url.startsWith('/') || url.startsWith(window.location.origin);
        const res = await fetch(url, {
          mode: isSameOrigin ? 'same-origin' : 'no-cors',
          cache: 'reload',
        });
        if (res.ok || res.type === 'opaque') {
          await cache.put(url, res);
          cachedCount += 1;
        } else {
          skippedCount += 1;
        }
      } catch {
        skippedCount += 1;
      }
    })
  );

  return { cachedCount, skippedCount, appShellReady };
}

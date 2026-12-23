export type UserRole = 'editor' | 'viewer_contributor' | 'viewer_read_only' | 'viewer';
export type AccountStatus = 'active' | 'suspended';

export type ContentModuleKey =
  | 'parts'
  | 'manuals'
  | 'maintenance'
  | 'wiring'
  | 'fault_codes'
  | 'bulletins'
  | 'flat_rates';

export type ModuleKey =
  | ContentModuleKey
  | 'picklist'
  | 'contributions'
  | 'editor_control';

export interface RolePermissions {
  allowedModules: ContentModuleKey[];
  canUsePickList: boolean;
  canContributeNotes: boolean;
  canPrintExport: boolean;
}

export interface MainGroupDef {
  code: string;
  title: string;
  subtitle: string;
}

export interface AccessGrant {
  id: string;
  email: string;
  displayName: string;
  department?: string;
  role: UserRole;
  status: AccountStatus;
  permissions?: RolePermissions;
  authProvisioned?: boolean;
  notes?: string;
  grantedByEmail: string;
  adminEmails: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ViewerContribution {
  id: string;
  authorUid: string;
  authorEmail: string;
  authorName: string;
  vehicleId?: string;
  vin?: string;
  targetModule: ContentModuleKey;
  targetCode?: string;
  targetTitle: string;
  note: string;
  relatedPartNumbers?: string[];
  imageUrl?: string;
  imageCaption?: string;
  status: 'open' | 'reviewed' | 'resolved';
  adminEmails: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VehicleModel {
  id: string;
  chassisCode: string;
  modelSeries: string;
  engineType: string;
  yearRange: string;
  emissionClass: string;
  cabType: string;
  axleConfig: string;
  imageUrl: string;
  notes: string;
}

export interface PortalMeta {
  portalTitle: string;
  subtitle: string;
  vehicles: VehicleModel[];
  mainGroups?: MainGroupDef[];
  autoBackupEnabled: boolean;
  backupFrequencyHours: number;
  lastBackupAt: string;
  lastBackupDriveFileId: string;
  lastBackupFileName: string;
  lastBackupBy: string;
  macMiniServerUrl?: string;
  macMiniServerLabel?: string;
  macMiniAccessToken?: string;
  updatedBy: string;
  adminEmails: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type WifiShareStatus = 'waiting' | 'paired' | 'completed' | 'cancelled';

export interface WifiShareSession {
  id: string;
  sessionCode: string;
  hostUid: string;
  hostEmail: string;
  fileName: string;
  fileSizeBytes: number;
  status: WifiShareStatus;
  offerSdp: string;
  answerSdp?: string;
  viewerUid?: string;
  viewerEmail?: string;
  adminEmails: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PartCalloutHotspot {
  pos: string;
  xPercent: number;
  yPercent: number;
  sizePercent?: number;
}

export interface PartBomItem {
  id: string;
  pos: string;
  partNumber: string;
  description: string;
  qty: string;
  supersession: string;
  note: string;
  includeVins?: string[];
  excludeVins?: string[];
}

export interface PartAssembly {
  id: string;
  subgroupCode: string;
  title: string;
  vehicleIds: string[];
  includeVins?: string[];
  excludeVins?: string[];
  diagramUrl: string;
  diagramCaption: string;
  pinStyle?: 'solid' | 'ring';
  hotspots: PartCalloutHotspot[];
  bom: PartBomItem[];
  updatedAtIso: string;
}

export interface TorqueSpec {
  component: string;
  spec: string;
  note: string;
}

export interface ManualDiagramAttachment {
  id: string;
  imageUrl: string;
  caption?: string;
  /** 1-based step number this diagram belongs to in Work description. */
  linkedStep?: number;
}

export type ManualTableSection = 'work' | 'function' | 'spec' | 'overview';

export interface ManualTableCell {
  text: string;
  rowSpan?: number;
  colSpan?: number;
  /** True when this slot is covered by an earlier anchor cell's rowSpan/colSpan. */
  merged?: boolean;
  align?: 'left' | 'center' | 'right';
  bold?: boolean;
}

export interface ManualTableRow {
  /** Wrapped in an object because Firestore does not support nested arrays. */
  cells: ManualTableCell[];
}

export interface ManualTableBlock {
  id: string;
  title?: string;
  section: ManualTableSection;
  /** Number of leading rows rendered as table header (<th>). Default: 1. */
  headerRows?: number;
  /** Optional 1-based step number when section === 'work'. */
  linkedStep?: number;
  rows: ManualTableRow[];
}

export interface ManualEntry {
  id: string;
  docCode: string;
  groupCode: string;
  title: string;
  vehicleIds: string[];
  includeVins?: string[];
  excludeVins?: string[];
  specialTools: string;
  safetyWarning: string;
  functionDescription?: string;
  overview?: string;
  steps: string[];
  torques: TorqueSpec[];
  imageUrl?: string;
  imageCaption?: string;
  diagrams?: ManualDiagramAttachment[];
  functionDiagrams?: ManualDiagramAttachment[];
  overviewDiagrams?: ManualDiagramAttachment[];
  tables?: ManualTableBlock[];
  updatedAtIso: string;
}

export interface MaintenanceTask {
  task: string;
  fluidOrPart: string;
  specification: string;
  capacityOrQty: string;
}

export interface MaintenanceSchedule {
  id: string;
  intervalCode: string;
  title: string;
  intervalKmOrHours: string;
  vehicleIds: string[];
  includeVins?: string[];
  excludeVins?: string[];
  summary: string;
  tasks: MaintenanceTask[];
  updatedAtIso: string;
}

export interface WiringPin {
  pin: string;
  wireColor: string;
  functionName: string;
  signalSpec: string;
}

export interface WiringDiagram {
  id: string;
  diagramCode: string;
  groupCode: string;
  title: string;
  system: string;
  vehicleIds: string[];
  includeVins?: string[];
  excludeVins?: string[];
  schematicUrl: string;
  notes: string;
  pins: WiringPin[];
  updatedAtIso: string;
}

export interface FaultCodeEntry {
  id: string;
  ecu: string;
  code: string;
  fmi: string;
  severity: 'Critical' | 'Warning' | 'Advisory';
  title: string;
  vehicleIds: string[];
  includeVins?: string[];
  excludeVins?: string[];
  symptoms: string;
  possibleCauses: string[];
  diagnosticSteps: string[];
  relatedPartNumbers?: string[];
  imageUrl?: string;
  imageCaption?: string;
  updatedAtIso: string;
}

export interface ServiceBulletin {
  id: string;
  bulletinNo: string;
  category: 'Technical Info' | 'Campaign' | 'Retrofit';
  title: string;
  effectiveDate: string;
  affectedChassis: string;
  vehicleIds: string[];
  includeVins?: string[];
  excludeVins?: string[];
  summary: string;
  actionRequired: string;
  relatedPartNumbers?: string[];
  imageUrl?: string;
  imageCaption?: string;
  updatedAtIso: string;
}

export interface FlatRateEntry {
  id: string;
  opCode: string;
  groupCode: string;
  description: string;
  standardHours: number;
  vehicleIds: string[];
  includeVins?: string[];
  excludeVins?: string[];
  notes: string;
  updatedAtIso: string;
}

export interface BackupRecord {
  id: string;
  timestampIso: string;
  fileName: string;
  driveFileId: string;
  driveWebViewLink: string;
  triggerType: 'auto-daily' | 'manual' | 'local-export';
  triggeredBy: string;
  totalRecords: number;
  sizeBytes: number;
}

export type SectionType =
  | 'parts'
  | 'manuals'
  | 'maintenance'
  | 'wiring'
  | 'fault_codes'
  | 'bulletins'
  | 'flat_rates'
  | 'backup_history';

export interface PortalSection<T = unknown> {
  id: string;
  sectionType: SectionType;
  groupCode: string;
  groupTitle: string;
  items: T[];
  updatedBy: string;
  adminEmails: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PickListItem {
  id: string;
  partNumber: string;
  description: string;
  groupCode: string;
  assemblyTitle: string;
  quantity: number;
  note: string;
}

export interface PickListDoc {
  ownerUid: string;
  ownerEmail: string;
  items: PickListItem[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

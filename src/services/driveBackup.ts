import { BackupRecord } from '../types';

const BACKUP_FOLDER_NAME = 'MultiWeb Portal Daily Backups';

async function findOrCreateBackupFolder(accessToken: string): Promise<string> {
  const query = encodeURIComponent(
    `name='${BACKUP_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)&spaces=drive`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!searchRes.ok) {
    const errText = await searchRes.text();
    throw new Error(`Google Drive folder lookup gagal (${searchRes.status}): ${errText}`);
  }
  const searchJson = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
  if (searchJson.files && searchJson.files.length > 0) {
    return searchJson.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: BACKUP_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`Gagal membuat folder backup Drive (${createRes.status}): ${errText}`);
  }
  const folder = (await createRes.json()) as { id: string };
  return folder.id;
}

export async function uploadPortalBackupToDrive(params: {
  accessToken: string;
  payload: unknown;
  triggerType: 'auto-daily' | 'manual';
  triggeredBy: string;
  totalRecords: number;
}): Promise<BackupRecord> {
  const folderId = await findOrCreateBackupFolder(params.accessToken);
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `multiweb-backup-${stamp}.json`;
  const jsonContent = JSON.stringify({
    exportedAt: now.toISOString(),
    portalVersion: 'multiweb-1.0',
    triggeredBy: params.triggeredBy,
    triggerType: params.triggerType,
    data: params.payload,
  });

  const boundary = 'multiweb_backup_boundary_' + Math.random().toString(36).slice(2);
  const metadata = {
    name: fileName,
    mimeType: 'application/json',
    parents: [folderId],
  };

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${jsonContent}\r\n` +
    `--${boundary}--`;

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,size',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    }
  );

  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw new Error(`Upload backup ke Google Drive gagal (${uploadRes.status}): ${errText}`);
  }

  const uploaded = (await uploadRes.json()) as {
    id: string;
    name: string;
    webViewLink?: string;
    size?: string;
  };

  return {
    id: `bkp_${Date.now()}`,
    timestampIso: now.toISOString(),
    fileName: uploaded.name || fileName,
    driveFileId: uploaded.id,
    driveWebViewLink: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`,
    triggerType: params.triggerType,
    triggeredBy: params.triggeredBy,
    totalRecords: params.totalRecords,
    sizeBytes: Number(uploaded.size || jsonContent.length),
  };
}

export function formatBackupByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function downloadLocalJsonBackup(
  payload: unknown,
  triggeredBy: string
): Promise<BackupRecord> {
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const jsonContent = JSON.stringify({
    exportedAt: now.toISOString(),
    portalVersion: 'multiweb-1.0',
    triggeredBy,
    triggerType: 'local-export',
    data: payload,
  });

  let blob: Blob;
  let fileName: string;

  if (typeof CompressionStream !== 'undefined') {
    const cs = new CompressionStream('gzip');
    const encoded = new TextEncoder().encode(jsonContent);
    const writer = cs.writable.getWriter();
    await writer.write(encoded);
    await writer.close();
    const gzBuffer = await new Response(cs.readable).arrayBuffer();
    blob = new Blob([gzBuffer], { type: 'application/gzip' });
    fileName = `portal-ss9-book-${stamp}.json.gz`;
  } else {
    blob = new Blob([jsonContent], { type: 'application/json' });
    fileName = `portal-ss9-book-${stamp}.json`;
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);

  return {
    id: `bkp_local_${Date.now()}`,
    timestampIso: now.toISOString(),
    fileName,
    driveFileId: '',
    driveWebViewLink: '',
    triggerType: 'local-export',
    triggeredBy,
    totalRecords: 0,
    sizeBytes: blob.size,
  };
}

export async function readBackupFileToSnapshot(file: File): Promise<{
  meta?: Record<string, unknown> | null;
  sections: Record<string, unknown>;
  contributions?: unknown[];
}> {
  const headerBuf = await file.slice(0, 2).arrayBuffer();
  const headerBytes = new Uint8Array(headerBuf);
  const isGzip =
    (headerBytes.length >= 2 && headerBytes[0] === 0x1f && headerBytes[1] === 0x8b) ||
    file.name.toLowerCase().endsWith('.gz');

  let text: string;
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error(
        'Browser ini belum mendukung membuka berkas terkompresi (.gz). Gunakan Safari/iPadOS terbaru atau berkas .json.'
      );
    }
    const ds = new DecompressionStream('gzip');
    const decompressedStream = file.stream().pipeThrough(ds);
    text = await new Response(decompressedStream).text();
  } else {
    text = await file.text();
  }

  const parsed = JSON.parse(text) as {
    data?: {
      meta?: Record<string, unknown> | null;
      sections?: Record<string, unknown>;
      contributions?: unknown[];
    };
    meta?: Record<string, unknown> | null;
    sections?: Record<string, unknown>;
    contributions?: unknown[];
  };

  const payload = parsed?.data?.sections ? parsed.data : parsed?.sections ? parsed : null;
  if (!payload || !payload.sections || typeof payload.sections !== 'object') {
    throw new Error('Format berkas buku/backup tidak valid (.json.gz atau .json).');
  }

  return {
    meta: payload.meta ?? null,
    sections: payload.sections,
    contributions: Array.isArray(payload.contributions) ? payload.contributions : undefined,
  };
}

export interface DriveBackupFileEntry {
  id: string;
  name: string;
  modifiedTime?: string;
  sizeBytes: number;
  webViewLink?: string;
}

export async function listPortalBackupsFromDrive(
  accessToken: string
): Promise<DriveBackupFileEntry[]> {
  const folderId = await findOrCreateBackupFolder(accessToken);
  const query = encodeURIComponent(
    `'${folderId}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'`
  );
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&orderBy=modifiedTime desc&pageSize=10&fields=files(id,name,modifiedTime,size,webViewLink)&spaces=drive`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gagal membaca daftar backup Google Drive (${res.status}): ${errText}`);
  }
  const json = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      modifiedTime?: string;
      size?: string;
      webViewLink?: string;
    }>;
  };
  return (json.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    modifiedTime: f.modifiedTime,
    sizeBytes: Number(f.size || 0),
    webViewLink: f.webViewLink,
  }));
}

export async function restoreLatestPortalBackupFromDrive(accessToken: string): Promise<{
  file: DriveBackupFileEntry;
  snapshot: {
    meta?: Record<string, unknown> | null;
    sections: Record<string, unknown>;
    contributions?: unknown[];
  };
}> {
  const files = await listPortalBackupsFromDrive(accessToken);
  if (files.length === 0) {
    throw new Error(
      `Belum ada berkas backup di folder Google Drive "${BACKUP_FOLDER_NAME}". Klik "Upload ke Google Drive" terlebih dahulu dari perangkat yang sudah berisi data.`
    );
  }
  const latest = files[0];
  const dlRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(latest.id)}?alt=media`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (!dlRes.ok) {
    const errText = await dlRes.text();
    throw new Error(`Gagal mengunduh backup "${latest.name}" dari Google Drive (${dlRes.status}): ${errText}`);
  }
  const blob = await dlRes.blob();
  const fileObj = new File([blob], latest.name, {
    type: blob.type || (latest.name.endsWith('.gz') ? 'application/gzip' : 'application/json'),
  });
  const snapshot = await readBackupFileToSnapshot(fileObj);
  return { file: latest, snapshot };
}

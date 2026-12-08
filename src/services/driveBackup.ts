import { BackupRecord } from '../types';

const BACKUP_FOLDER_NAME = 'MultiWeb Portal Daily Backups';

export class DriveAuthExpiredError extends Error {
  constructor(message = 'Sesi otorisasi Google Drive sudah kedaluwarsa. Klik "Hubungkan Google Drive" untuk menyambungkan ulang.') {
    super(message);
    this.name = 'DriveAuthExpiredError';
  }
}

async function assertDriveResponseOk(res: Response, fallbackPrefix: string): Promise<void> {
  if (res.ok) return;
  if (res.status === 401) {
    throw new DriveAuthExpiredError();
  }
  const errText = await res.text();
  throw new Error(`${fallbackPrefix} (${res.status}): ${errText}`);
}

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
  await assertDriveResponseOk(searchRes, 'Google Drive folder lookup gagal');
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
  await assertDriveResponseOk(createRes, 'Gagal membuat folder backup Drive');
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
  const jsonContent = JSON.stringify({
    exportedAt: now.toISOString(),
    portalVersion: 'multiweb-1.0',
    triggeredBy: params.triggeredBy,
    triggerType: params.triggerType,
    data: params.payload,
  });

  let uploadBlob: Blob;
  let fileName: string;
  let contentMimeType: string;

  if (typeof CompressionStream !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      const rawBytes = new TextEncoder().encode(jsonContent);
      const compressedStream = new Blob([rawBytes])
        .stream()
        .pipeThrough(new CompressionStream('gzip'));
      const gzBuffer = await new Response(compressedStream).arrayBuffer();
      uploadBlob = new Blob([gzBuffer], { type: 'application/gzip' });
      fileName = `multiweb-backup-${stamp}.json.gz`;
      contentMimeType = 'application/gzip';
    } catch {
      uploadBlob = new Blob([jsonContent], { type: 'application/json' });
      fileName = `multiweb-backup-${stamp}.json`;
      contentMimeType = 'application/json';
    }
  } else {
    uploadBlob = new Blob([jsonContent], { type: 'application/json' });
    fileName = `multiweb-backup-${stamp}.json`;
    contentMimeType = 'application/json';
  }

  const boundary = 'multiweb_backup_boundary_' + Math.random().toString(36).slice(2);
  const metadata = {
    name: fileName,
    mimeType: contentMimeType,
    parents: [folderId],
  };

  const multipartBody = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: ${contentMimeType}\r\n\r\n`,
    uploadBlob,
    `\r\n--${boundary}--`,
  ]);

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

  await assertDriveResponseOk(uploadRes, 'Upload backup ke Google Drive gagal');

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
    sizeBytes: Number(uploaded.size || uploadBlob.size),
  };
}

export function formatBackupByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function buildLocalBackupFile(
  payload: unknown,
  triggeredBy: string
): Promise<{
  file: File;
  blob: Blob;
  record: BackupRecord;
}> {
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

  if (typeof CompressionStream !== 'undefined' && typeof Blob !== 'undefined') {
    try {
      const rawBytes = new TextEncoder().encode(jsonContent);
      const compressedStream = new Blob([rawBytes])
        .stream()
        .pipeThrough(new CompressionStream('gzip'));
      const gzBuffer = await new Response(compressedStream).arrayBuffer();
      blob = new Blob([gzBuffer], { type: 'application/gzip' });
      fileName = `portal-ss9-book-${stamp}.json.gz`;
    } catch {
      blob = new Blob([jsonContent], { type: 'application/json' });
      fileName = `portal-ss9-book-${stamp}.json`;
    }
  } else {
    blob = new Blob([jsonContent], { type: 'application/json' });
    fileName = `portal-ss9-book-${stamp}.json`;
  }

  const file = new File([blob], fileName, {
    type: blob.type || (fileName.endsWith('.gz') ? 'application/gzip' : 'application/json'),
  });

  const record: BackupRecord = {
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

  return { file, blob, record };
}

export function triggerBrowserBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function downloadLocalJsonBackup(
  payload: unknown,
  triggeredBy: string
): Promise<BackupRecord> {
  const { blob, record } = await buildLocalBackupFile(payload, triggeredBy);
  triggerBrowserBlobDownload(blob, record.fileName);
  return record;
}

export async function triggerNativeFileShare(
  file: File
): Promise<'shared' | 'cancelled' | 'unsupported' | 'needs_gesture'> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return 'unsupported';
  }
  try {
    if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) {
      return 'unsupported';
    }
    await navigator.share({
      files: [file],
      title: 'Buku Katalog Portal SS9',
      text: 'Berkas katalog Portal SS9 (.json.gz). Simpan ke Files lalu buka Portal SS9 > Pilih Jenis Unit > Impor File Offline.',
    });
    return 'shared';
  } catch (err) {
    if (err && typeof err === 'object' && 'name' in err) {
      const name = String((err as { name?: string }).name);
      if (name === 'AbortError') return 'cancelled';
      if (name === 'NotAllowedError') return 'needs_gesture';
    }
    return 'unsupported';
  }
}

export function validateMacMiniServerUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Masukkan alamat URL HTTPS file buku dari server Mac mini terlebih dahulu.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Format URL server tidak valid. Contoh: https://data.domainanda.com/portal-ss9-book.json.gz');
  }
  const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHost)) {
    if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
      throw new Error(
        'Alamat http:// lokal diblokir browser karena aplikasi berjalan di HTTPS. Gunakan URL https:// dari Cloudflare Tunnel di Mac mini.'
      );
    }
  }
  return parsed;
}

function buildServerAuthHeaders(accessToken?: string): HeadersInit | undefined {
  const token = (accessToken || '').trim();
  if (!token) return undefined;
  return {
    Authorization: `Bearer ${token}`,
    'X-Portal-Token': token,
  };
}

export async function testMacMiniServerConnection(params: {
  url: string;
  accessToken?: string;
}): Promise<{ ok: boolean; status: number; contentLengthBytes?: number; message: string }> {
  const parsed = validateMacMiniServerUrl(params.url);
  const headers = buildServerAuthHeaders(params.accessToken);

  try {
    let res = await fetch(parsed.toString(), {
      method: 'HEAD',
      headers,
      cache: 'no-store',
    });
    if (res.status === 405 || res.status === 501) {
      res = await fetch(parsed.toString(), {
        method: 'GET',
        headers: {
          ...(headers || {}),
          Range: 'bytes=0-15',
        },
        cache: 'no-store',
      });
    }

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        message: 'Server Mac mini merespons, tetapi Token / Kunci Akses salah atau ditolak.',
      };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        message: `Server Mac mini mengembalikan status HTTP ${res.status}. Pastikan file buku sudah diletakkan di folder server.`,
      };
    }
    const lenHeader = res.headers.get('content-length');
    const contentLengthBytes = lenHeader ? Number(lenHeader) : undefined;
    return {
      ok: true,
      status: res.status,
      contentLengthBytes: Number.isFinite(contentLengthBytes) ? contentLengthBytes : undefined,
      message: `Koneksi ke server Mac mini berhasil (HTTP ${res.status}${
        contentLengthBytes ? ` · ${formatBackupByteSize(contentLengthBytes)}` : ''
      }).`,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      message:
        'Gagal menghubungi server Mac mini. Pastikan Mac mini menyala, Cloudflare Tunnel aktif, dan header CORS diizinkan.',
    };
  }
}

export async function importPortalBackupFromServerUrl(params: {
  url: string;
  accessToken?: string;
}): Promise<{
  fileName: string;
  sizeBytes: number;
  snapshot: {
    meta?: Record<string, unknown> | null;
    sections: Record<string, unknown>;
    contributions?: unknown[];
  };
}> {
  const parsed = validateMacMiniServerUrl(params.url);
  const headers = buildServerAuthHeaders(params.accessToken);

  let res: Response;
  try {
    res = await fetch(parsed.toString(), {
      method: 'GET',
      headers,
      cache: 'no-store',
    });
  } catch {
    throw new Error(
      'Gagal mengunduh dari Server Mac mini. Periksa koneksi internet, Cloudflare Tunnel, atau pengaturan CORS server.'
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error('Akses ke Server Mac mini ditolak (401/403). Periksa Kunci Akses server.');
  }
  if (!res.ok) {
    throw new Error(`Server Mac mini gagal melayani file (HTTP ${res.status}).`);
  }

  const blob = await res.blob();
  const pathNamePart = parsed.pathname.split('/').filter(Boolean).pop() || '';
  const guessedName = pathNamePart || 'portal-ss9-book.json.gz';
  const fileObj = new File([blob], guessedName, {
    type: blob.type || (guessedName.endsWith('.gz') ? 'application/gzip' : 'application/json'),
  });
  const snapshot = await readBackupFileToSnapshot(fileObj);
  return {
    fileName: guessedName,
    sizeBytes: blob.size,
    snapshot,
  };
}

export const MAC_MINI_NODE_SERVER_SCRIPT = `// Simpan sebagai macmini-server.mjs di Mac mini (tanpa npm install)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const PORT = 8787;
const BOOK_FILE = path.resolve('./portal-ss9-book.json.gz'); // Ganti ke nama file buku Anda
const ACCESS_TOKEN = process.env.PORTAL_TOKEN || ''; // Opsional: isi token jika ingin dikunci

http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, X-Portal-Token, Content-Type, Range');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  if (ACCESS_TOKEN) {
    const auth = req.headers.authorization || '';
    const custom = req.headers['x-portal-token'] || '';
    if (auth !== 'Bearer ' + ACCESS_TOKEN && custom !== ACCESS_TOKEN) {
      res.writeHead(401); return res.end('Unauthorized');
    }
  }

  if (!fs.existsSync(BOOK_FILE)) {
    res.writeHead(404); return res.end('File buku belum ditemukan');
  }
  const stat = fs.statSync(BOOK_FILE);
  res.writeHead(200, {
    'Content-Type': BOOK_FILE.endsWith('.gz') ? 'application/gzip' : 'application/json',
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(BOOK_FILE).pipe(res);
}).listen(PORT, '127.0.0.1', () => {
  console.log('Server Buku Portal SS9 aktif di http://127.0.0.1:' + PORT + '/portal-ss9-book.json.gz');
});`;

export async function readBackupFileToSnapshot(file: File): Promise<{
  meta?: Record<string, unknown> | null;
  sections: Record<string, unknown>;
  contributions?: unknown[];
}> {
  const headerBuf = await file.slice(0, 2).arrayBuffer();
  const headerBytes = new Uint8Array(headerBuf);
  // Check gzip magic bytes strictly (0x1F 0x8B).
  // iPadOS Safari sometimes auto-decompresses .gz files while preserving the .gz filename,
  // so checking filename alone would mistakenly feed plain JSON into DecompressionStream.
  const isGzip = headerBytes.length >= 2 && headerBytes[0] === 0x1f && headerBytes[1] === 0x8b;

  let text: string;
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error(
        'Browser ini belum mendukung membuka berkas terkompresi (.gz). Gunakan Safari/iPadOS terbaru atau berkas .json.'
      );
    }
    try {
      const ds = new DecompressionStream('gzip');
      const decompressedStream = file.stream().pipeThrough(ds);
      text = await new Response(decompressedStream).text();
    } catch {
      throw new Error(
        'Berkas .json.gz tampak rusak atau tidak selesai diunduh. Coba simpan ulang berkas buku lalu impor kembali.'
      );
    }
  } else {
    text = await file.text();
  }

  const normalizedText = text.replace(/^\uFEFF/, '').trim();
  let parsed: {
    data?: {
      meta?: Record<string, unknown> | null;
      sections?: Record<string, unknown>;
      contributions?: unknown[];
    };
    meta?: Record<string, unknown> | null;
    sections?: Record<string, unknown>;
    contributions?: unknown[];
  };
  try {
    parsed = JSON.parse(normalizedText);
  } catch {
    throw new Error('Berkas yang dipilih bukan file buku Portal SS9 yang valid (.json.gz atau .json).');
  }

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
  await assertDriveResponseOk(res, 'Gagal membaca daftar backup Google Drive');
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
  await assertDriveResponseOk(dlRes, `Gagal mengunduh backup "${latest.name}" dari Google Drive`);
  const blob = await dlRes.blob();
  const fileObj = new File([blob], latest.name, {
    type: blob.type || (latest.name.endsWith('.gz') ? 'application/gzip' : 'application/json'),
  });
  const snapshot = await readBackupFileToSnapshot(fileObj);
  return { file: latest, snapshot };
}

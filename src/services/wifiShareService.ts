import {
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { WifiShareSession } from '../types';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const CHUNK_SIZE = 16 * 1024;
const MAX_BUFFERED_AMOUNT = 256 * 1024;
const LOW_BUFFER_THRESHOLD = 64 * 1024;
const ICE_GATHER_TIMEOUT_MS = 2500;
const PEER_CONNECT_TIMEOUT_MS = 18000;

export interface WifiHostSessionState {
  status: 'preparing' | 'waiting' | 'connecting' | 'sending' | 'completed' | 'error';
  sessionCode: string;
  fileName: string;
  fileSizeBytes: number;
  viewerEmail?: string;
  progressPercent: number;
  message: string;
}

export interface WifiReceiverState {
  status: 'joining' | 'connecting' | 'receiving' | 'completed' | 'error';
  progressPercent: number;
  receivedBytes: number;
  totalBytes: number;
  fileName?: string;
  message: string;
}

function generateSixDigitCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function waitForIceGatheringComplete(
  pc: RTCPeerConnection,
  timeoutMs = ICE_GATHER_TIMEOUT_MS
): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      window.clearTimeout(timer);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };
    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

function waitForChannelBufferDrain(dc: RTCDataChannel): Promise<void> {
  if (dc.bufferedAmount <= MAX_BUFFERED_AMOUNT) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    dc.bufferedAmountLowThreshold = LOW_BUFFER_THRESHOLD;
    const onLow = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Koneksi Wi-Fi terputus saat mengirim file.'));
    };
    const cleanup = () => {
      dc.removeEventListener('bufferedamountlow', onLow);
      dc.removeEventListener('close', onClose);
      dc.removeEventListener('error', onClose);
    };
    dc.addEventListener('bufferedamountlow', onLow);
    dc.addEventListener('close', onClose);
    dc.addEventListener('error', onClose);
  });
}

export async function startWifiShareHostSession(params: {
  file: File;
  hostUid: string;
  hostEmail: string;
  adminEmails: string[];
  onStateChange: (state: WifiHostSessionState) => void;
}): Promise<{
  sessionCode: string;
  stop: () => Promise<void>;
}> {
  if (typeof RTCPeerConnection === 'undefined') {
    throw new Error('Browser ini tidak mendukung transfer P2P Wi-Fi WebRTC. Gunakan tombol AirDrop atau Impor File Offline.');
  }

  const sessionCode = generateSixDigitCode();
  const path = `wifiShareSessions/${sessionCode}`;
  const docRef = doc(db, 'wifiShareSessions', sessionCode);
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const dc = pc.createDataChannel('portal-ss9-book', { ordered: true });
  dc.binaryType = 'arraybuffer';

  let closed = false;
  let answerApplied = false;
  let unsubSnapshot: (() => void) | null = null;
  let transferStarted = false;

  const emit = (partial: Omit<WifiHostSessionState, 'sessionCode' | 'fileName' | 'fileSizeBytes'>) => {
    if (closed) return;
    params.onStateChange({
      sessionCode,
      fileName: params.file.name,
      fileSizeBytes: params.file.size,
      ...partial,
    });
  };

  emit({
    status: 'preparing',
    progressPercent: 0,
    message: 'Menyiapkan jalur Wi-Fi langsung (P2P)...',
  });

  const stop = async () => {
    if (closed) return;
    closed = true;
    try {
      unsubSnapshot?.();
    } catch {
      // ignore
    }
    try {
      dc.close();
    } catch {
      // ignore
    }
    try {
      pc.close();
    } catch {
      // ignore
    }
    await deleteDoc(docRef).catch(() => undefined);
  };

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGatheringComplete(pc);
    const offerSdp = pc.localDescription?.sdp || offer.sdp || '';

    const normalizedHostEmail = params.hostEmail.trim().toLowerCase();
    const admins = Array.from(
      new Set([normalizedHostEmail, ...params.adminEmails.map((e) => e.trim().toLowerCase())].filter(Boolean))
    ).slice(0, 10);

    try {
      await setDoc(docRef, {
        sessionCode,
        hostUid: params.hostUid,
        hostEmail: normalizedHostEmail,
        fileName: params.file.name.slice(0, 160),
        fileSizeBytes: params.file.size,
        status: 'waiting',
        offerSdp: offerSdp.slice(0, 20000),
        adminEmails: admins,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      await stop();
      handleFirestoreError(err, OperationType.CREATE, path);
    }

    emit({
      status: 'waiting',
      progressPercent: 0,
      message: `Menunggu Viewer memasukkan kode ${sessionCode} di menu Pilih Jenis Unit...`,
    });

    dc.onopen = () => {
      if (closed || transferStarted) return;
      transferStarted = true;
      void (async () => {
        try {
          const buffer = await params.file.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          emit({
            status: 'sending',
            progressPercent: 1,
            message: `Mengirim ${params.file.name} lewat Wi-Fi...`,
          });

          dc.send(
            JSON.stringify({
              type: 'meta',
              fileName: params.file.name,
              sizeBytes: bytes.byteLength,
            })
          );

          let offset = 0;
          let lastUiPercent = 0;
          while (offset < bytes.byteLength && !closed) {
            if (dc.readyState !== 'open') {
              throw new Error('Saluran Wi-Fi tertutup sebelum file selesai dikirim.');
            }
            if (dc.bufferedAmount > MAX_BUFFERED_AMOUNT) {
              await waitForChannelBufferDrain(dc);
            }
            const end = Math.min(offset + CHUNK_SIZE, bytes.byteLength);
            dc.send(bytes.slice(offset, end));
            offset = end;

            const pct = Math.min(99, Math.round((offset / Math.max(1, bytes.byteLength)) * 100));
            if (pct - lastUiPercent >= 4 || offset === bytes.byteLength) {
              lastUiPercent = pct;
              emit({
                status: 'sending',
                progressPercent: pct,
                message: `Mengirim lewat Wi-Fi (${pct}%)...`,
              });
            }
          }

          if (!closed && dc.readyState === 'open') {
            dc.send(JSON.stringify({ type: 'eof' }));
          }
        } catch (err) {
          emit({
            status: 'error',
            progressPercent: 0,
            message:
              err instanceof Error ? err.message : 'Gagal mengirim file lewat Wi-Fi.',
          });
        }
      })();
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data) as { type?: string };
        if (msg.type === 'ack') {
          emit({
            status: 'completed',
            progressPercent: 100,
            message: `File ${params.file.name} berhasil diterima Viewer lewat Wi-Fi!`,
          });
          void updateDoc(docRef, {
            status: 'completed',
            updatedAt: serverTimestamp(),
          }).catch(() => undefined);
        }
      } catch {
        // Ignore non-JSON control text
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (closed) return;
      if (pc.iceConnectionState === 'failed') {
        emit({
          status: 'error',
          progressPercent: 0,
          message:
            'Koneksi Wi-Fi langsung terblokir router (AP Isolation). Gunakan AirDrop atau kirim file offline.',
        });
      }
    };

    unsubSnapshot = onSnapshot(
      docRef,
      (snap) => {
        if (closed || !snap.exists()) return;
        const data = snap.data() as Partial<WifiShareSession>;
        if (!answerApplied && data.status === 'paired' && data.answerSdp) {
          answerApplied = true;
          emit({
            status: 'connecting',
            progressPercent: 0,
            viewerEmail: data.viewerEmail,
            message: `Menghubungkan ke ${data.viewerEmail || 'Viewer'} lewat Wi-Fi...`,
          });
          void pc
            .setRemoteDescription({ type: 'answer', sdp: data.answerSdp })
            .catch((err) => {
              emit({
                status: 'error',
                progressPercent: 0,
                message:
                  err instanceof Error
                    ? err.message
                    : 'Gagal membangun sesi koneksi Wi-Fi.',
              });
            });
        }
      },
      (err) => {
        if (!closed) {
          console.warn('wifiShareSessions listener error:', err);
        }
      }
    );

    return { sessionCode, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

export async function receiveBackupViaWifiCode(params: {
  sessionCode: string;
  viewerUid: string;
  viewerEmail: string;
  onProgress: (state: WifiReceiverState) => void;
}): Promise<File> {
  if (typeof RTCPeerConnection === 'undefined') {
    throw new Error('Browser ini tidak mendukung penerimaan P2P Wi-Fi. Gunakan Impor File Offline.');
  }

  const code = params.sessionCode.replace(/\D/g, '').slice(0, 6);
  if (code.length !== 6) {
    throw new Error('Masukkan 6 digit kode Wi-Fi yang tampil di perangkat Editor.');
  }

  const path = `wifiShareSessions/${code}`;
  const docRef = doc(db, 'wifiShareSessions', code);

  params.onProgress({
    status: 'joining',
    progressPercent: 0,
    receivedBytes: 0,
    totalBytes: 0,
    message: `Mencari sesi Wi-Fi kode ${code}...`,
  });

  let sessionData: Partial<WifiShareSession> | null = null;
  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      throw new Error(`Kode Wi-Fi ${code} tidak ditemukan atau sudah ditutup oleh Editor.`);
    }
    sessionData = snap.data() as Partial<WifiShareSession>;
  } catch (err) {
    if (err instanceof Error && err.message.includes('tidak ditemukan')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.GET, path);
  }

  if (!sessionData || sessionData.status !== 'waiting' || !sessionData.offerSdp) {
    throw new Error(`Kode Wi-Fi ${code} sudah dipakai atau berakhir. Minta Editor membuat kode baru.`);
  }

  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  return new Promise<File>((resolve, reject) => {
    let settled = false;
    let fileName = sessionData?.fileName || 'portal-ss9-book.json.gz';
    let totalBytes = Number(sessionData?.fileSizeBytes || 0);
    let receivedBytes = 0;
    const chunks: BlobPart[] = [];

    const cleanup = () => {
      window.clearTimeout(timeoutId);
      try {
        pc.close();
      } catch {
        // ignore
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      params.onProgress({
        status: 'error',
        progressPercent: 0,
        receivedBytes,
        totalBytes,
        fileName,
        message: err.message,
      });
      reject(err);
    };

    const timeoutId = window.setTimeout(() => {
      fail(
        new Error(
          'Koneksi Wi-Fi langsung waktu habis (kemungkinan Wi-Fi memblokir transfer antar perangkat). Minta Editor kirim file lewat AirDrop lalu pilih Impor File Offline.'
        )
      );
    }, PEER_CONNECT_TIMEOUT_MS);

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') {
        fail(
          new Error(
            'Koneksi Wi-Fi langsung gagal terhubung (AP Isolation aktif). Gunakan AirDrop lalu Impor File Offline.'
          )
        );
      }
    };

    pc.ondatachannel = (event) => {
      const dc = event.channel;
      dc.binaryType = 'arraybuffer';
      window.clearTimeout(timeoutId);

      params.onProgress({
        status: 'receiving',
        progressPercent: 1,
        receivedBytes: 0,
        totalBytes,
        fileName,
        message: `Terhubung! Mengunduh ${fileName} lewat Wi-Fi...`,
      });

      dc.onmessage = (msgEv) => {
        if (typeof msgEv.data === 'string') {
          try {
            const ctrl = JSON.parse(msgEv.data) as {
              type?: string;
              fileName?: string;
              sizeBytes?: number;
            };
            if (ctrl.type === 'meta') {
              if (ctrl.fileName) fileName = ctrl.fileName;
              if (typeof ctrl.sizeBytes === 'number') totalBytes = ctrl.sizeBytes;
            } else if (ctrl.type === 'eof') {
              try {
                dc.send(JSON.stringify({ type: 'ack' }));
              } catch {
                // ignore ack send failure
              }
              if (settled) return;
              settled = true;
              const fileType = fileName.toLowerCase().endsWith('.gz')
                ? 'application/gzip'
                : 'application/json';
              const receivedFile = new File(chunks, fileName, { type: fileType });
              params.onProgress({
                status: 'completed',
                progressPercent: 100,
                receivedBytes: receivedFile.size,
                totalBytes: receivedFile.size,
                fileName,
                message: `File ${fileName} selesai diterima! Menyimpan ke memori iPad...`,
              });
              cleanup();
              resolve(receivedFile);
            }
          } catch {
            // Ignore malformed string control
          }
          return;
        }

        if (msgEv.data instanceof ArrayBuffer) {
          const slice = new Uint8Array(msgEv.data);
          chunks.push(slice);
          receivedBytes += slice.byteLength;
          const pct =
            totalBytes > 0
              ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100))
              : 50;
          params.onProgress({
            status: 'receiving',
            progressPercent: pct,
            receivedBytes,
            totalBytes,
            fileName,
            message: `Menerima lewat Wi-Fi (${pct}%)...`,
          });
        }
      };

      dc.onerror = () => {
        fail(new Error('Terjadi gangguan pada saluran transfer Wi-Fi. Coba ulangi kode baru.'));
      };
    };

    void (async () => {
      try {
        await pc.setRemoteDescription({ type: 'offer', sdp: sessionData!.offerSdp });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await waitForIceGatheringComplete(pc);

        const answerSdp = pc.localDescription?.sdp || answer.sdp || '';
        params.onProgress({
          status: 'connecting',
          progressPercent: 0,
          receivedBytes: 0,
          totalBytes,
          fileName,
          message: 'Menyambungkan perangkat lewat Wi-Fi lokal...',
        });

        try {
          await updateDoc(docRef, {
            answerSdp: answerSdp.slice(0, 20000),
            viewerUid: params.viewerUid,
            viewerEmail: params.viewerEmail.trim().toLowerCase().slice(0, 120),
            status: 'paired',
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, path);
        }
      } catch (err) {
        fail(
          err instanceof Error
            ? err
            : new Error('Gagal memproses handshake Wi-Fi P2P.')
        );
      }
    })();
  });
}

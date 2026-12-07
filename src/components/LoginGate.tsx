import React, { useState } from 'react';
import { HardDrive, KeyRound, Lock, LogOut, MailCheck, RefreshCw, ShieldCheck, WifiOff, Wrench } from 'lucide-react';
import { User } from 'firebase/auth';

interface LoginGateProps {
  user: User | null;
  authLoading: boolean;
  needsEmailVerification: boolean;
  accessDeniedReason: 'unregistered' | 'suspended' | null;
  signingIn: boolean;
  authError: string | null;
  isOnline: boolean;
  cachedOfflineEmail: string | null;
  cachedOfflineRoleLabel?: string | null;
  canContinueOffline: boolean;
  onContinueOffline: () => void;
  onGoogleSignIn: () => void;
  onEmailPasswordSignIn: (email: string, password: string) => Promise<void>;
  onSendPasswordReset: (email: string) => Promise<void>;
  onResendVerification: () => Promise<void>;
  onReloadUser: () => Promise<void>;
  onSignOut: () => void;
  onRetryCheck: () => void;
}

export const LoginGate: React.FC<LoginGateProps> = ({
  user,
  authLoading,
  needsEmailVerification,
  accessDeniedReason,
  signingIn,
  authError,
  isOnline,
  cachedOfflineEmail,
  cachedOfflineRoleLabel,
  canContinueOffline,
  onContinueOffline,
  onGoogleSignIn,
  onEmailPasswordSignIn,
  onSendPasswordReset,
  onResendVerification,
  onReloadUser,
  onSignOut,
  onRetryCheck,
}) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verificationSent, setVerificationSent] = useState(false);
  const [resetSending, setResetSending] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8 text-center">
          <div className="w-10 h-10 border-2 border-[#041E42] border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-sm font-medium text-slate-700">
            Memverifikasi sesi autentikasi dan izin RBAC...
          </p>
        </div>
      </div>
    );
  }

  if (user && needsEmailVerification) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          <div className="bg-[#041E42] px-6 py-5 text-white flex items-center justify-between">
            <span className="font-display font-bold text-lg tracking-tight">Portal SS9</span>
            <span className="text-xs font-mono text-slate-300">Verifikasi Email</span>
          </div>
          <div className="p-6 sm:p-8">
            <div className="flex items-start gap-4">
              <div className="p-3 rounded-lg bg-blue-50 text-[#041E42] border border-blue-200 shrink-0">
                <MailCheck className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="text-lg font-bold text-slate-900">
                  Verifikasi Alamat Email Anda Terlebih Dahulu
                </h1>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Tautan verifikasi telah dikirim ke{' '}
                  <span className="font-mono font-semibold text-slate-900">{user.email}</span>.
                  Klik tautan pada kotak masuk email Anda untuk mengaktifkan proteksi akun sebelum mengakses portal.
                </p>

                {verificationSent && (
                  <p className="mt-3 text-xs font-semibold text-emerald-700">
                    Email verifikasi baru telah dikirimkan. Silakan periksa inbox atau folder spam.
                  </p>
                )}

                <div className="mt-6 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={onReloadUser}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#041E42] hover:bg-[#0A2D5E] rounded-lg cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>Saya Sudah Verifikasi</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await onResendVerification();
                      setVerificationSent(true);
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    <span>Kirim Ulang Email</span>
                  </button>
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    <span>Keluar</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (user && accessDeniedReason) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] flex items-center justify-center p-4 sm:p-6">
        <div className="max-w-xl w-full bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          <div className="bg-[#041E42] px-6 py-5 text-white flex items-center justify-between">
            <span className="font-display font-bold text-lg tracking-tight">Portal SS9</span>
            <span className="text-xs font-mono text-slate-300">Akses Terbatas RBAC</span>
          </div>
          <div className="p-6 sm:p-8">
            <div className="flex items-start gap-4">
              <div className="p-3 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h1 className="text-xl font-bold text-slate-900">
                  {accessDeniedReason === 'suspended'
                    ? 'Akun Viewer Dinonaktifkan Sementara'
                    : 'Akun Belum Terdaftar oleh Editor'}
                </h1>
                <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                  Anda login sebagai{' '}
                  <span className="font-mono font-semibold text-slate-900">{user.email}</span>.{' '}
                  {accessDeniedReason === 'suspended'
                    ? 'Status akun RBAC Anda saat ini nonaktif. Hubungi Editor utama untuk mengaktifkan kembali izin akses Anda.'
                    : 'Portal informasi teknis ini menggunakan sistem Role-Based Access Control (RBAC). Viewer harus menggunakan akun dan peran yang dibuat oleh Editor terlebih dahulu.'}
                </p>

                <div className="mt-6 flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={onRetryCheck}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-[#041E42] hover:bg-[#0A2D5E] rounded-lg transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Periksa Ulang Izin RBAC
                  </button>
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" />
                    Ganti Akun
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    setResetFeedback(null);
    await onEmailPasswordSignIn(email, password);
  };

  const handleForgotPassword = async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setResetFeedback({
        type: 'err',
        msg: 'Masukkan alamat email akun Anda di kolom email terlebih dahulu, lalu klik Lupa Kata Sandi.',
      });
      return;
    }
    setResetSending(true);
    setResetFeedback(null);
    try {
      await onSendPasswordReset(trimmed);
      setResetFeedback({
        type: 'ok',
        msg: `Tautan reset kata sandi telah dikirim ke ${trimmed}. Periksa kotak masuk atau folder spam.`,
      });
    } catch (err) {
      setResetFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : 'Gagal mengirim email reset kata sandi.',
      });
    } finally {
      setResetSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F6F9] flex flex-col">
      <header className="bg-[#041E42] text-white px-6 py-4 border-b border-[#0A2D5E]">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-8">
          <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap shrink-0">
            Portal SS9
          </span>
          <span className="text-xs text-slate-300 whitespace-nowrap shrink-0">
            Firebase RBAC &amp; OAuth 2.0
          </span>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          <div className="p-6 sm:p-8 flex flex-col justify-between">
            <div>
              <p className="text-xs font-semibold tracking-wide text-[#D6001C] uppercase">
                Workshop &amp; Spare Parts Information
              </p>
              <h1 className="mt-1.5 text-2xl sm:text-3xl font-bold text-slate-900 leading-tight text-balance">
                Portal Informasi Teknis Bengkel Terstruktur
              </h1>
              <p className="mt-2.5 text-sm text-slate-600 leading-relaxed">
                Masuk secara online saat login pertama untuk memverifikasi akun <strong>Editor</strong> atau <strong>Viewer</strong>. Setelah berhasil masuk, aplikasi dan data tersimpan dapat terus dipakai secara offline.
              </p>

              {canContinueOffline && cachedOfflineEmail && (
                <div className="mt-4 p-3.5 rounded-lg bg-sky-50 border border-sky-200 text-xs text-slate-800 space-y-2.5">
                  <div className="flex items-start gap-2">
                    <HardDrive className="w-4 h-4 text-[#041E42] shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <p className="font-bold text-[#041E42]">
                        Lanjutkan Sesi Offline Tersimpan
                      </p>
                      <p className="leading-relaxed text-slate-600">
                        Akun <span className="font-mono font-semibold">{cachedOfflineEmail}</span>
                        {cachedOfflineRoleLabel ? ` (${cachedOfflineRoleLabel})` : ''} sudah terverifikasi di perangkat ini.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onContinueOffline}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-md bg-[#041E42] hover:bg-[#0A2D5E] text-white text-xs font-semibold cursor-pointer transition-colors"
                  >
                    <HardDrive className="w-4 h-4" />
                    <span>Lanjutkan Offline ({cachedOfflineRoleLabel || 'Akun Tersimpan'})</span>
                  </button>
                </div>
              )}

              {!isOnline && (
                <div className="mt-3 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                  <WifiOff className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <p className="leading-relaxed text-amber-900">
                    {canContinueOffline
                      ? 'Perangkat sedang offline. Login akun baru membutuhkan internet; Anda tetap bisa memakai tombol Lanjutkan Sesi Offline di atas.'
                      : 'Perangkat sedang offline. Sambungkan ke internet untuk login pertama kali dan memverifikasi peran Editor/Viewer.'}
                  </p>
                </div>
              )}

              {authError && (
                <div className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                  {authError}
                </div>
              )}

              {resetFeedback && (
                <div
                  className={`mt-3 p-3 rounded-lg border text-xs ${
                    resetFeedback.type === 'ok'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                  }`}
                >
                  {resetFeedback.msg}
                </div>
              )}

              {/* Email / Password Viewer Login Form */}
              <form onSubmit={handleEmailSubmit} className="mt-5 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email Akun (Dibuat oleh Editor)
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="teknisi.viewer@perusahaan.com"
                    className="w-full border border-slate-300 rounded-md px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#041E42]"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-semibold text-slate-700">
                      Kata Sandi
                    </label>
                    <button
                      type="button"
                      disabled={resetSending || signingIn}
                      onClick={() => void handleForgotPassword()}
                      className="text-xs font-semibold text-[#0070D2] hover:underline disabled:opacity-50 cursor-pointer"
                    >
                      {resetSending ? 'Mengirim...' : 'Lupa Kata Sandi?'}
                    </button>
                  </div>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Masukkan kata sandi akun"
                    className="w-full border border-slate-300 rounded-md px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#041E42]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={signingIn}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-[#041E42] hover:bg-[#0A2D5E] disabled:opacity-60 text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
                >
                  <KeyRound className="w-4 h-4" />
                  <span>{signingIn ? 'Memproses Login...' : 'Masuk dengan Email & Kata Sandi'}</span>
                </button>
              </form>

              <div className="my-4 flex items-center gap-3">
                <div className="flex-1 h-px bg-slate-200" />
                <span className="text-xs text-slate-400 font-medium">atau</span>
                <div className="flex-1 h-px bg-slate-200" />
              </div>

              <button
                type="button"
                disabled={signingIn}
                onClick={onGoogleSignIn}
                className="gsi-material-button w-full"
              >
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style={{ display: 'block' }}>
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    </svg>
                  </div>
                  <span>Sign in with Google (Editor / OAuth 2.0)</span>
                </div>
              </button>
            </div>

            <div className="mt-6 pt-4 border-t border-slate-100 space-y-2 text-xs text-slate-600">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#041E42] shrink-0" />
                <span>Peran RBAC: Editor, Viewer Kontributor, dan Viewer Baca Saja</span>
              </div>
              <div className="flex items-center gap-2">
                <Wrench className="w-4 h-4 text-[#041E42] shrink-0" />
                <span>Hak akses modul dan fitur disinkronkan real-time dari Firestore</span>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};

import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  type Auth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import {
  Firestore,
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
const typedConfig = firebaseConfig as typeof firebaseConfig & { firestoreDatabaseId?: string };

let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        cacheSizeBytes: 10 * 1024 * 1024,
      }),
    },
    typedConfig.firestoreDatabaseId
  );
} catch {
  dbInstance = typedConfig.firestoreDatabaseId
    ? getFirestore(app, typedConfig.firestoreDatabaseId)
    : getFirestore(app);
}

export const db = dbInstance;
export const auth = getAuth(app);

// Secondary app instance created lazily only when Editors provision new Viewer accounts
let cachedProvisionerAuth: Auth | null = null;
function getProvisionerAuth(): Auth {
  if (cachedProvisionerAuth) return cachedProvisionerAuth;
  const existing = getApps().find((a) => a.name === 'ViewerProvisioner');
  const provisionerApp: FirebaseApp =
    existing ?? initializeApp(firebaseConfig, 'ViewerProvisioner');
  cachedProvisionerAuth = getAuth(provisionerApp);
  return cachedProvisionerAuth;
}

export const ROOT_ADMIN_EMAIL = 'classnaraya@gmail.com';

const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('https://www.googleapis.com/auth/drive.file');
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Strictly in-memory OAuth 2.0 access token (never written to localStorage/sessionStorage)
let cachedDriveAccessToken: string | null = null;
let tokenAcquiredAtMs = 0;
let isSigningIn = false;

export const getDriveAccessToken = (): string | null => {
  if (!cachedDriveAccessToken) return null;
  if (Date.now() - tokenAcquiredAtMs > 55 * 60 * 1000) {
    cachedDriveAccessToken = null;
    return null;
  }
  return cachedDriveAccessToken;
};

export const clearDriveAccessToken = (): void => {
  cachedDriveAccessToken = null;
  tokenAcquiredAtMs = 0;
};

export const signInWithGoogleOAuth = async (): Promise<{
  user: User;
  accessToken: string | null;
}> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (credential?.accessToken) {
      cachedDriveAccessToken = credential.accessToken;
      tokenAcquiredAtMs = Date.now();
    }
    return { user: result.user, accessToken: cachedDriveAccessToken };
  } finally {
    isSigningIn = false;
  }
};

export const signInWithEmailPassword = async (
  email: string,
  password: string
): Promise<User> => {
  try {
    isSigningIn = true;
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    return cred.user;
  } finally {
    isSigningIn = false;
  }
};

export const provisionViewerEmailPasswordAccount = async (params: {
  email: string;
  password: string;
  displayName: string;
}): Promise<{
  provisioned: boolean;
  status: 'created' | 'already_exists' | 'provider_disabled' | 'error';
  message?: string;
}> => {
  const provisionerAuth = getProvisionerAuth();
  try {
    const cred = await createUserWithEmailAndPassword(
      provisionerAuth,
      params.email.trim(),
      params.password
    );
    if (params.displayName.trim()) {
      await updateProfile(cred.user, { displayName: params.displayName.trim() });
    }
    await sendEmailVerification(cred.user);
    await signOut(provisionerAuth);
    return { provisioned: true, status: 'created' };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    await signOut(provisionerAuth).catch(() => undefined);

    if (code === 'auth/email-already-in-use') {
      return { provisioned: true, status: 'already_exists' };
    }
    if (code === 'auth/operation-not-allowed') {
      return {
        provisioned: false,
        status: 'provider_disabled',
        message:
          'Provider Email/Password belum diaktifkan di Firebase Console (Authentication > Sign-in method). Peran RBAC tetap tersimpan dan pengguna bisa langsung login via Google, atau aktifkan Email/Password di Console.',
      };
    }
    return {
      provisioned: false,
      status: 'error',
      message: err instanceof Error ? err.message : 'Gagal membuat akun Firebase Auth.',
    };
  }
};

export const resendCurrentVerificationEmail = async (): Promise<void> => {
  if (!auth.currentUser) return;
  await sendEmailVerification(auth.currentUser);
};

export const reloadCurrentUser = async (): Promise<User | null> => {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  return auth.currentUser;
};

export const sendPortalPasswordReset = async (email: string): Promise<void> => {
  await sendPasswordResetEmail(auth, email.trim());
};

export const signOutPortal = async (): Promise<void> => {
  clearDriveAccessToken();
  await signOut(auth);
};

export const subscribeAuth = (
  callback: (user: User | null, hasDriveToken: boolean) => void
) => {
  return onAuthStateChanged(auth, (user) => {
    if (!user && !isSigningIn) {
      clearDriveAccessToken();
    }
    callback(user, Boolean(getDriveAccessToken()));
  });
};

export const emailToKey = (email: string): string => {
  return email.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
};

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Firestore connection check failed: client is offline.');
      return false;
    }
    return true;
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  type Firestore,
} from 'firebase/firestore';
import defaultFirebaseConfig from '../../firebase-applet-config.json';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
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

const envStr = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

const firebaseConfig = {
  apiKey: envStr(import.meta.env.VITE_FIREBASE_API_KEY) || defaultFirebaseConfig.apiKey || '',
  authDomain:
    envStr(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) || defaultFirebaseConfig.authDomain || '',
  projectId:
    envStr(import.meta.env.VITE_FIREBASE_PROJECT_ID) || defaultFirebaseConfig.projectId || '',
  storageBucket:
    envStr(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET) ||
    defaultFirebaseConfig.storageBucket ||
    '',
  messagingSenderId:
    envStr(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID) ||
    defaultFirebaseConfig.messagingSenderId ||
    '',
  appId: envStr(import.meta.env.VITE_FIREBASE_APP_ID) || defaultFirebaseConfig.appId || '',
  firestoreDatabaseId:
    envStr(import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID) ||
    defaultFirebaseConfig.firestoreDatabaseId ||
    '',
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.projectId &&
    firebaseConfig.apiKey &&
    firebaseConfig.projectId !== 'remixed-project-id'
);

const app: FirebaseApp = initializeApp(firebaseConfig);
export const db: Firestore = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);
export const auth: Auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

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
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}

export function formatFirestoreErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  try {
    const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed === 'object' && parsed.error) {
      const target = parsed.path ? ` on ${parsed.path}` : '';
      return `Cloud Sync error (${parsed.operationType ?? 'operation'}${target}): ${parsed.error}`;
    }
  } catch {
    // Plain non-JSON error
  }
  return raw || 'Cloud Sync request failed.';
}

async function testConnection(): Promise<void> {
  if (!isFirebaseConfigured) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

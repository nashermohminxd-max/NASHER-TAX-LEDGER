import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { auth as firebaseAuth, googleProvider, isFirebaseConfigured } from '@/lib/firebase';
import {
  migrateLocalPreviewDataToCloudIfEmpty,
  resolveFirebaseUserProfile,
} from '@/lib/firebaseStore';
import {
  authenticatePreviewUser,
  fetchUserProfileById,
  setActiveSessionUser,
} from '@/lib/portalStore';
import {
  AUTH_RATE_LIMIT,
  assertWithinRateLimit,
  clearRateLimit,
  recordRateLimitFailure,
} from '@/lib/rateLimit';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import {
  emitBrowserSync,
  requestPersistentBrowserStorage,
  subscribeBrowserSync,
} from '@/lib/browserSync';
import { loginCredentialsSchema } from '@/lib/validation';
import type { UserProfile } from '@/types/portal';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  isSupabaseMode: boolean;
  isCloudSyncMode: boolean;
  signIn: (email: string, password: string) => Promise<UserProfile>;
  signInWithGoogle: () => Promise<UserProfile>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const PREVIEW_SESSION_KEY = 'nasher_portal_preview_session_user_id_v1';

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function restorePreviewSessionUserSync(): string | null {
  try {
    const fromLocal = localStorage.getItem(PREVIEW_SESSION_KEY);
    if (fromLocal) {
      return fromLocal;
    }
    const fromSession = sessionStorage.getItem(PREVIEW_SESSION_KEY);
    if (fromSession) {
      localStorage.setItem(PREVIEW_SESSION_KEY, fromSession);
      sessionStorage.removeItem(PREVIEW_SESSION_KEY);
      return fromSession;
    }
    return null;
  } catch {
    return null;
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isCloudSyncMode, setIsCloudSyncMode] = useState<boolean>(false);
  const migratedAdminUidRef = useRef<string | null>(null);
  const inFlightFirebaseHydrationsRef = useRef<Map<string, Promise<UserProfile>>>(new Map());

  const hydrateFromSupabase = useCallback(
    async (userId: string, fallbackEmail?: string, meta?: Record<string, unknown>) => {
      const profile = await fetchUserProfileById(userId);
      if (profile) {
        setActiveSessionUser(profile);
        setUser(profile);
        return profile;
      }
      // Least-privilege fallback if auth trigger hasn't settled yet: never trust client user_metadata for role or directory
      const fallback: UserProfile = {
        id: userId,
        email: fallbackEmail ?? '',
        fullName: typeof meta?.full_name === 'string' ? meta.full_name.slice(0, 160) : '',
        role: 'client',
        clientDirectoryId: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setActiveSessionUser(fallback);
      setUser(fallback);
      return fallback;
    },
    []
  );

  const hydrateFromFirebase = useCallback(async (fbUser: FirebaseUser): Promise<UserProfile> => {
    const existingPromise = inFlightFirebaseHydrationsRef.current.get(fbUser.uid);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async () => {
      const profile = await resolveFirebaseUserProfile(fbUser);
      if (profile.role === 'admin' && migratedAdminUidRef.current !== fbUser.uid) {
        migratedAdminUidRef.current = fbUser.uid;
        try {
          await migrateLocalPreviewDataToCloudIfEmpty(fbUser.uid);
        } catch {
          // Non-fatal if migration was already completed or offline
        }
      }
      try {
        sessionStorage.removeItem(PREVIEW_SESSION_KEY);
        localStorage.removeItem(PREVIEW_SESSION_KEY);
      } catch {
        // ignore storage errors
      }
      setActiveSessionUser(profile);
      setIsCloudSyncMode(true);
      setUser(profile);
      return profile;
    })();

    inFlightFirebaseHydrationsRef.current.set(fbUser.uid, promise);
    try {
      return await promise;
    } finally {
      if (inFlightFirebaseHydrationsRef.current.get(fbUser.uid) === promise) {
        inFlightFirebaseHydrationsRef.current.delete(fbUser.uid);
      }
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    void requestPersistentBrowserStorage();

    const restoreFallbackSession = async () => {
      if (!isSupabaseConfigured || !supabase) {
        let restoredUser: UserProfile | null = null;
        try {
          const savedUserId = restorePreviewSessionUserSync();
          if (savedUserId) {
            restoredUser = await fetchUserProfileById(savedUserId);
            if (restoredUser) {
              localStorage.setItem(PREVIEW_SESSION_KEY, restoredUser.id);
              setActiveSessionUser(restoredUser);
            } else {
              localStorage.removeItem(PREVIEW_SESSION_KEY);
              sessionStorage.removeItem(PREVIEW_SESSION_KEY);
              setActiveSessionUser(null);
            }
          } else {
            setActiveSessionUser(null);
          }
        } catch {
          // ignore storage errors
        }
        if (mounted) {
          setIsCloudSyncMode(false);
          setUser(restoredUser);
          setLoading(false);
        }
        return;
      }

      const { data } = await supabase.auth.getSession();
      const sessionUser = data.session?.user;
      if (sessionUser && mounted) {
        await hydrateFromSupabase(
          sessionUser.id,
          sessionUser.email,
          sessionUser.user_metadata as Record<string, unknown>
        );
      }
      if (mounted) {
        setIsCloudSyncMode(false);
        setLoading(false);
      }
    };

    const unsubBrowserSync =
      !isSupabaseConfigured || !supabase
        ? subscribeBrowserSync((evt) => {
            if (!mounted) return;
            if (evt.scope === 'SESSION' || evt.scope === 'ALL') {
              void restoreFallbackSession();
            }
          })
        : () => undefined;

    let unsubFirebase: (() => void) | null = null;
    if (isFirebaseConfigured) {
      unsubFirebase = onAuthStateChanged(firebaseAuth, async (fbUser) => {
        if (!mounted) return;
        if (fbUser && fbUser.emailVerified) {
          try {
            await hydrateFromFirebase(fbUser);
          } catch (err) {
            console.error('Failed resolving cloud user profile:', err);
          } finally {
            if (mounted) setLoading(false);
          }
          return;
        }
        await restoreFallbackSession();
      });
    } else {
      void restoreFallbackSession();
    }

    let unsubSupabase: (() => void) | null = null;
    if (isSupabaseConfigured && supabase) {
      const { data: sub } = supabase.auth.onAuthStateChange(async (event, session) => {
        if (!mounted) return;
        // Skip overriding an active Firebase Cloud Sync session
        if (isFirebaseConfigured && firebaseAuth.currentUser?.emailVerified) {
          return;
        }
        if (!session?.user) {
          if (event === 'SIGNED_OUT') {
            setActiveSessionUser(null);
            setUser(null);
          }
          return;
        }
        await hydrateFromSupabase(
          session.user.id,
          session.user.email,
          session.user.user_metadata as Record<string, unknown>
        );
      });
      unsubSupabase = () => sub.subscription.unsubscribe();
    }

    return () => {
      mounted = false;
      unsubFirebase?.();
      unsubBrowserSync();
      unsubSupabase?.();
    };
  }, [hydrateFromFirebase, hydrateFromSupabase]);

  const signInWithGoogle = useCallback(async (): Promise<UserProfile> => {
    if (!isFirebaseConfigured) {
      throw new Error('Cloud Sync is not configured.');
    }
    try {
      const cred = await signInWithPopup(firebaseAuth, googleProvider);
      if (!cred.user.emailVerified) {
        await firebaseSignOut(firebaseAuth);
        throw new Error('Your Google account email must be verified for Cloud Sync.');
      }
      return hydrateFromFirebase(cred.user);
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      if (code === 'auth/popup-blocked') {
        throw new Error(
          'Sign-in popup was blocked by your browser. Please allow popups for this site and tap Continue with Google again.'
        );
      }
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        throw new Error('Google sign-in was cancelled before completion.');
      }
      if (code === 'auth/unauthorized-domain') {
        throw new Error(
          'This domain is not yet authorized for Google sign-in in the Cloud project settings.'
        );
      }
      if (err instanceof Error) {
        throw err;
      }
      throw new Error('Unable to sign in with Google.');
    }
  }, [hydrateFromFirebase]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<UserProfile> => {
      const parsed = loginCredentialsSchema.safeParse({ identifier: email, password });
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message || 'Invalid credentials.');
      }

      if (!isSupabaseConfigured || !supabase) {
        const profile = await authenticatePreviewUser(parsed.data.identifier, parsed.data.password);
        try {
          localStorage.setItem(PREVIEW_SESSION_KEY, profile.id);
          sessionStorage.removeItem(PREVIEW_SESSION_KEY);
        } catch {
          // ignore storage errors
        }
        setIsCloudSyncMode(false);
        setActiveSessionUser(profile);
        setUser(profile);
        emitBrowserSync('SESSION');
        return profile;
      }

      const cleanInput = parsed.data.identifier.toLowerCase();
      const rlKey = `supabase_login:${cleanInput}`;
      assertWithinRateLimit(rlKey, AUTH_RATE_LIMIT);

      const authEmail = cleanInput.includes('@')
        ? cleanInput
        : `${cleanInput.replace(/[^a-z0-9._-]/g, '')}@npb-portal.local`;
      const { data, error } = await supabase.auth.signInWithPassword({
        email: authEmail,
        password: parsed.data.password,
      });

      if (error || !data.user) {
        recordRateLimitFailure(rlKey, AUTH_RATE_LIMIT);
        throw new Error(error?.message || 'Unable to sign in with those credentials.');
      }

      clearRateLimit(rlKey);
      setIsCloudSyncMode(false);
      const profile = await hydrateFromSupabase(
        data.user.id,
        data.user.email,
        data.user.user_metadata as Record<string, unknown>
      );
      if (!profile) {
        throw new Error('Signed in, but no user profile record was found in user_profiles.');
      }
      return profile;
    },
    [hydrateFromSupabase]
  );

  const signOut = useCallback(async () => {
    setActiveSessionUser(null);
    setIsCloudSyncMode(false);
    migratedAdminUidRef.current = null;
    try {
      sessionStorage.removeItem(PREVIEW_SESSION_KEY);
      localStorage.removeItem(PREVIEW_SESSION_KEY);
    } catch {
      // ignore storage errors
    }
    if (isFirebaseConfigured && firebaseAuth.currentUser) {
      await firebaseSignOut(firebaseAuth);
    }
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut();
    }
    setUser(null);
    emitBrowserSync('SESSION');
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!user) return;
    if (isFirebaseConfigured && firebaseAuth.currentUser?.emailVerified) {
      await hydrateFromFirebase(firebaseAuth.currentUser);
      return;
    }
    const latest = await fetchUserProfileById(user.id);
    if (latest) {
      setActiveSessionUser(latest);
      setUser(latest);
    }
  }, [hydrateFromFirebase, user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isSupabaseMode: isSupabaseConfigured,
        isCloudSyncMode,
        signIn,
        signInWithGoogle,
        signOut,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>.');
  }
  return ctx;
}

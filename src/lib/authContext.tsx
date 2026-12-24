import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { formatFirestoreErrorMessage, isFirebaseConfigured } from '@/lib/firebase';
import {
  getActiveCloudSession,
  registerBusinessAccountCloud,
  restoreCentralCloudSession,
  setActiveCloudSession,
  signInCentralCloud,
  subscribePortalAccountCloud,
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
import {
  findLocalRegistrationStatus,
  registerBusinessAccountLocal,
} from '@/lib/registrationStore';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import {
  emitBrowserSync,
  requestPersistentBrowserStorage,
} from '@/lib/browserSync';
import { loginCredentialsSchema, TERMS_VERSION } from '@/lib/validation';
import type { BusinessRegistrationInput, UserProfile } from '@/types/portal';

interface AuthContextValue {
  user: UserProfile | null;
  loading: boolean;
  isSupabaseMode: boolean;
  isCloudSyncMode: boolean;
  cloudAuthError: string | null;
  clearCloudAuthError: () => void;
  signIn: (email: string, password: string) => Promise<UserProfile>;
  registerBusiness: (input: BusinessRegistrationInput) => Promise<UserProfile>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const LEGACY_PREVIEW_SESSION_KEY = 'nasher_portal_preview_session_user_id_v1';

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isCloudSyncMode, setIsCloudSyncMode] = useState<boolean>(false);
  const [cloudAuthError, setCloudAuthError] = useState<string | null>(null);

  const clearCloudAuthError = useCallback(() => {
    setCloudAuthError(null);
  }, []);

  const hydrateFromSupabase = useCallback(
    async (userId: string, fallbackEmail?: string, meta?: Record<string, unknown>) => {
      const profile = await fetchUserProfileById(userId);
      if (profile) {
        setActiveSessionUser(profile);
        setUser(profile);
        return profile;
      }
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

  useEffect(() => {
    let mounted = true;
    void requestPersistentBrowserStorage();

    const initSession = async () => {
      try {
        if (isSupabaseConfigured && supabase) {
          const { data } = await supabase.auth.getSession();
          const sessionUser = data.session?.user;
          if (sessionUser && mounted) {
            await hydrateFromSupabase(
              sessionUser.id,
              sessionUser.email,
              sessionUser.user_metadata as Record<string, unknown>
            );
          }
        } else if (isFirebaseConfigured) {
          const restoredCloudUser = await restoreCentralCloudSession();
          if (restoredCloudUser && mounted) {
            setIsCloudSyncMode(true);
            setActiveSessionUser(restoredCloudUser);
            setUser(restoredCloudUser);
          }
        } else {
          let savedUserId: string | null = null;
          try {
            savedUserId = localStorage.getItem(LEGACY_PREVIEW_SESSION_KEY);
          } catch {
            savedUserId = null;
          }
          if (savedUserId) {
            const restoredPreviewUser = await fetchUserProfileById(savedUserId);
            if (restoredPreviewUser && mounted) {
              setIsCloudSyncMode(false);
              setActiveSessionUser(restoredPreviewUser);
              setUser(restoredPreviewUser);
            }
          }
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    void initSession();

    let unsubSupabase: (() => void) | null = null;
    if (isSupabaseConfigured && supabase) {
      const { data: sub } = supabase.auth.onAuthStateChange(async (event, session) => {
        if (!mounted) return;
        if (isFirebaseConfigured && getActiveCloudSession()) {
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
      unsubSupabase?.();
    };
  }, [hydrateFromSupabase]);

  // Live account listener: immediately enforce revocations or directory updates across devices
  useEffect(() => {
    if (!isCloudSyncMode || !isFirebaseConfigured || !user?.id || (user.status && user.status !== 'active')) return undefined;
    const unsubAccount = subscribePortalAccountCloud(user.id, (status, nextClientDirId) => {
      if (status === 'revoked') {
        setActiveCloudSession(null);
        setActiveSessionUser(null);
        setIsCloudSyncMode(false);
        setUser(null);
        setCloudAuthError('Your account access was revoked by the administrator.');
        return;
      }
      setUser((prev) => {
        if (!prev || prev.role !== 'client' || nextClientDirId === prev.clientDirectoryId) {
          return prev;
        }
        const updatedUser: UserProfile = {
          ...prev,
          clientDirectoryId: nextClientDirId,
        };
        const active = getActiveCloudSession();
        if (active) {
          setActiveCloudSession({ ...active, user: updatedUser });
        }
        setActiveSessionUser(updatedUser);
        return updatedUser;
      });
    });
    return () => unsubAccount();
  }, [isCloudSyncMode, user?.id]);

  const signIn = useCallback(
    async (email: string, password: string): Promise<UserProfile> => {
      const parsed = loginCredentialsSchema.safeParse({ identifier: email, password });
      if (!parsed.success) {
        throw new Error(parsed.error.issues[0]?.message || 'Invalid credentials.');
      }

      setCloudAuthError(null);

      if (isSupabaseConfigured && supabase) {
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
          throw new Error('Signed in, but no user profile record was found.');
        }
        return profile;
      }

      if (isFirebaseConfigured) {
        try {
          const profile = await signInCentralCloud(parsed.data.identifier, parsed.data.password);
          setCloudAuthError(null);
          const isActive = !profile.status || profile.status === 'active';
          setIsCloudSyncMode(isActive);
          setActiveSessionUser(isActive ? profile : null);
          setUser(profile);
          return profile;
        } catch (err) {
          const msg = formatFirestoreErrorMessage(err);
          throw new Error(msg);
        }
      }

      const pendingLocal = await findLocalRegistrationStatus(
        parsed.data.identifier,
        parsed.data.password
      );
      if (pendingLocal) {
        setIsCloudSyncMode(false);
        setActiveSessionUser(null);
        setUser(pendingLocal);
        return pendingLocal;
      }

      const profile = await authenticatePreviewUser(parsed.data.identifier, parsed.data.password);
      setIsCloudSyncMode(false);
      setActiveSessionUser(profile);
      setUser(profile);
      try {
        localStorage.setItem(LEGACY_PREVIEW_SESSION_KEY, profile.id);
      } catch {
        // ignore storage errors
      }
      emitBrowserSync('SESSION');
      return profile;
    },
    [hydrateFromSupabase]
  );

  const registerBusiness = useCallback(
    async (input: BusinessRegistrationInput): Promise<UserProfile> => {
      setCloudAuthError(null);
      if (isSupabaseConfigured && supabase) {
        const cleanEmail = input.email.trim().toLowerCase();
        const authEmail = cleanEmail.includes('@')
          ? cleanEmail
          : `${cleanEmail.replace(/[^a-z0-9._-]/g, '')}@npb-portal.local`;
        const acceptedTermsAt = new Date().toISOString();
        const { data, error } = await supabase.auth.signUp({
          email: authEmail,
          password: input.password,
          options: {
            data: {
              full_name: input.companyName.trim(),
              company_name: input.companyName.trim(),
              trade_name: input.tradeName.trim(),
              tin: input.tin.trim(),
              rdo_code: input.rdoCode.trim(),
              tax_classification: input.taxClassification,
              contact_info: input.contactInfo.trim(),
              accepted_terms_at: acceptedTermsAt,
              accepted_terms_version: TERMS_VERSION,
            },
          },
        });
        if (error || !data.user) {
          throw new Error(error?.message || 'Unable to submit registration.');
        }
        const pendingProfile: UserProfile = {
          id: data.user.id,
          email: cleanEmail,
          fullName: input.companyName.trim(),
          role: 'client',
          status: 'pending',
          clientDirectoryId: null,
          companyName: input.companyName.trim(),
          tradeName: input.tradeName.trim(),
          tin: input.tin.trim(),
          rdoCode: input.rdoCode.trim(),
          taxClassification: input.taxClassification,
          contactInfo: input.contactInfo.trim(),
          acceptedTermsAt,
          acceptedTermsVersion: TERMS_VERSION,
          createdAt: acceptedTermsAt,
          updatedAt: acceptedTermsAt,
        };
        setUser(pendingProfile);
        return pendingProfile;
      }

      if (isFirebaseConfigured) {
        try {
          const pendingProfile = await registerBusinessAccountCloud(input);
          setIsCloudSyncMode(false);
          setActiveSessionUser(null);
          setUser(pendingProfile);
          return pendingProfile;
        } catch (err) {
          throw new Error(formatFirestoreErrorMessage(err));
        }
      }

      const pendingProfile = await registerBusinessAccountLocal(input);
      setIsCloudSyncMode(false);
      setActiveSessionUser(null);
      setUser(pendingProfile);
      return pendingProfile;
    },
    []
  );

  const signOut = useCallback(async () => {
    setUser(null);
    setActiveSessionUser(null);
    setActiveCloudSession(null);
    setIsCloudSyncMode(false);
    setCloudAuthError(null);
    try {
      sessionStorage.removeItem(LEGACY_PREVIEW_SESSION_KEY);
      localStorage.removeItem(LEGACY_PREVIEW_SESSION_KEY);
    } catch {
      // ignore storage errors
    }
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut();
    }
    emitBrowserSync('SESSION');
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!user) return;
    if (isCloudSyncMode) {
      const active = getActiveCloudSession();
      if (active) {
        setActiveSessionUser(active.user);
        setUser(active.user);
      }
      return;
    }
    const latest = await fetchUserProfileById(user.id);
    if (latest) {
      setActiveSessionUser(latest);
      setUser(latest);
    }
  }, [isCloudSyncMode, user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isSupabaseMode: isSupabaseConfigured,
        isCloudSyncMode,
        cloudAuthError,
        clearCloudAuthError,
        signIn,
        registerBusiness,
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

import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { AuthProvider, useAuth } from '@/lib/authContext';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { LoginPage } from '@/pages/LoginPage';
import type { UserRole } from '@/types/portal';

const AdminDashboardPage = lazy(() =>
  import('@/pages/AdminDashboardPage').then((m) => ({ default: m.AdminDashboardPage }))
);
const ClientPortalPage = lazy(() =>
  import('@/pages/ClientPortalPage').then((m) => ({ default: m.ClientPortalPage }))
);
const AccountStatusPage = lazy(() =>
  import('@/pages/AccountStatusPage').then((m) => ({ default: m.AccountStatusPage }))
);
const TermsPage = lazy(() =>
  import('@/pages/TermsPage').then((m) => ({ default: m.TermsPage }))
);
const PrivacyPage = lazy(() =>
  import('@/pages/PrivacyPage').then((m) => ({ default: m.PrivacyPage }))
);

const FullScreenLoader: React.FC<{ label?: string }> = ({ label = 'Verifying access session...' }) => (
  <div className="min-h-screen bg-gradient-to-br from-[#DCEBFB] via-[#EEF5FC] to-[#F8FBFF] flex items-center justify-center p-4">
    <div className="flex items-center gap-2.5 rounded-2xl border border-white/90 bg-white/80 px-5 py-3.5 text-sm font-medium text-slate-700 shadow-sm backdrop-blur-xl">
      <Loader2 className="h-4 w-4 animate-spin text-[#0B4DA2]" />
      {label}
    </div>
  </div>
);

function isAccountActive(status?: string): boolean {
  return !status || status === 'active';
}

const RoleGuard: React.FC<{
  allowedRoles: UserRole[];
  children: React.ReactNode;
}> = ({ allowedRoles, children }) => {
  const { user, loading } = useAuth();

  if (loading) return <FullScreenLoader />;
  if (!user) return <Navigate to="/login" replace />;
  if (!isAccountActive(user.status)) {
    return <Navigate to="/account-status" replace />;
  }
  if (!allowedRoles.includes(user.role)) {
    return <Navigate to={user.role === 'client' ? '/client' : '/admin'} replace />;
  }
  return <ErrorBoundary label="Workspace">{children}</ErrorBoundary>;
};

const AccountStatusGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) return <FullScreenLoader />;
  if (!user) return <Navigate to="/login" replace />;
  if (isAccountActive(user.status)) {
    return <Navigate to={user.role === 'client' ? '/client' : '/admin'} replace />;
  }
  return <>{children}</>;
};

const LoginRoute: React.FC = () => {
  const { user, loading } = useAuth();
  if (loading) return <FullScreenLoader />;
  if (user) {
    if (!isAccountActive(user.status)) {
      return <Navigate to="/account-status" replace />;
    }
    return <Navigate to={user.role === 'client' ? '/client' : '/admin'} replace />;
  }
  return <LoginPage />;
};

const RootRedirect: React.FC = () => {
  const { user, loading } = useAuth();
  if (loading) return <FullScreenLoader />;
  if (!user) return <Navigate to="/login" replace />;
  if (!isAccountActive(user.status)) {
    return <Navigate to="/account-status" replace />;
  }
  return <Navigate to={user.role === 'client' ? '/client' : '/admin'} replace />;
};

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <BrowserRouter>
          <Suspense fallback={<FullScreenLoader label="Loading module..." />}>
            <Routes>
              <Route path="/" element={<RootRedirect />} />
              <Route path="/login" element={<LoginRoute />} />
              <Route
                path="/terms"
                element={
                  <ErrorBoundary label="Terms & Conditions">
                    <TermsPage />
                  </ErrorBoundary>
                }
              />
              <Route
                path="/privacy"
                element={
                  <ErrorBoundary label="Privacy Policy">
                    <PrivacyPage />
                  </ErrorBoundary>
                }
              />
              <Route
                path="/account-status"
                element={
                  <AccountStatusGuard>
                    <AccountStatusPage />
                  </AccountStatusGuard>
                }
              />
              <Route
                path="/admin"
                element={
                  <RoleGuard allowedRoles={['admin', 'staff']}>
                    <AdminDashboardPage />
                  </RoleGuard>
                }
              />
              <Route
                path="/admin/client/:clientId"
                element={
                  <RoleGuard allowedRoles={['admin', 'staff']}>
                    <AdminDashboardPage />
                  </RoleGuard>
                }
              />
              <Route
                path="/client"
                element={
                  <RoleGuard allowedRoles={['client']}>
                    <ClientPortalPage />
                  </RoleGuard>
                }
              />
              <Route path="*" element={<RootRedirect />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}

import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";

import { AuthProvider, useAuth } from "./hooks/useAuth";
import Login from "./pages/Login";

const AccountPage = lazy(() => import("./pages/AccountPage"));
const OnboardingPage = lazy(() => import("./pages/OnboardingPage"));
const SharedPage = lazy(() => import("./pages/SharedPage"));
const TargetsPage = lazy(() => import("./pages/TargetsPage"));
const Workspace = lazy(() => import("./pages/Workspace"));

const loadingScreen = <div className="grid min-h-full place-items-center text-muted">Loading…</div>;

function Gate() {
  const { user, loading } = useAuth();

  if (loading) {
    return loadingScreen;
  }
  if (!user) return <Login />;
  if (!user.account_type) return <OnboardingPage />;

  return (
    <Routes>
      <Route path="/" element={<Navigate to="/app" replace />} />
      <Route path="/app" element={<Workspace />} />
      <Route path="/app/:slug" element={<Workspace />} />
      <Route path="/account" element={<AccountPage />} />
      <Route path="/targets" element={<TargetsPage />} />
      <Route path="*" element={<Navigate to="/app" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <Suspense fallback={loadingScreen}>
    <Routes>
      {/* public: no sign-in, and no lookup of who you are */}
      <Route path="/s/:token" element={<SharedPage />} />
      <Route
        path="*"
        element={
          <AuthProvider>
            <Gate />
          </AuthProvider>
        }
      />
    </Routes>
    </Suspense>
  );
}

import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BrainCircuit,
  FolderKanban,
  Home,
  Logs,
  Network,
  Settings,
  Shield,
  Sparkles,
  Siren,
  Workflow,
} from "lucide-react";
import { Link, Route, Routes, useLocation } from "react-router-dom";
import { Toaster } from "sonner";

import { ApiError, type ConfigResponse } from "@/api";
import { PageSkeleton } from "@/components/feedback/states";
import { InferraRuntimeBanner } from "@/components/inferra/runtime-console";
import { AppShell, type NavItem } from "@/components/layout/app-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { configMode, type Mode, useMode } from "@/lib/experience";
import { formatModeLabel } from "@/lib/format";
import { useApiQuery } from "@/lib/query";
import { useInferraRuntime } from "@/lib/inferra-runtime";
import { useTheme } from "@/lib/theme";

// Route-level code-splitting: each page (and its heavy chart/graph deps) loads
// on demand instead of shipping ~1.2MB of eager JS on first paint.
const OverviewPage = lazy(() => import("@/pages/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const IncidentsPage = lazy(() => import("@/pages/IncidentsPage").then((m) => ({ default: m.IncidentsPage })));
const IncidentDetailPage = lazy(() => import("@/pages/IncidentsPage").then((m) => ({ default: m.IncidentDetailPage })));
const TracePage = lazy(() => import("@/pages/TracePage").then((m) => ({ default: m.TracePage })));
const LearningReviewPage = lazy(() => import("@/pages/LearningReviewPage").then((m) => ({ default: m.LearningReviewPage })));
const SystemsPage = lazy(() => import("@/pages/SystemsPage").then((m) => ({ default: m.SystemsPage })));
const ServiceDetailPage = lazy(() => import("@/pages/SystemsPage").then((m) => ({ default: m.ServiceDetailPage })));
const GraphPage = lazy(() => import("@/pages/GraphPage").then((m) => ({ default: m.GraphPage })));
const EvidencePage = lazy(() => import("@/pages/EvidencePage").then((m) => ({ default: m.EvidencePage })));
const AiInvestigatorPage = lazy(() => import("@/pages/AiInvestigatorPage").then((m) => ({ default: m.AiInvestigatorPage })));
const WorkspacePage = lazy(() => import("@/pages/WorkspacePage").then((m) => ({ default: m.WorkspacePage })));
const WorkspaceAppPage = lazy(() => import("@/pages/WorkspacePage").then((m) => ({ default: m.WorkspaceAppPage })));
const ControlPage = lazy(() => import("@/pages/ControlPage").then((m) => ({ default: m.ControlPage })));
const SettingsPage = lazy(() => import("@/pages/SettingsPage").then((m) => ({ default: m.SettingsPage })));

const NAV_ITEMS: NavItem[] = [
  { to: "/", label: "Overview", icon: Home },
  { to: "/incidents", label: "Incidents", icon: Siren },
  { to: "/systems", label: "Systems", icon: Workflow },
  { to: "/graph", label: "Graph", icon: Network },
  { to: "/evidence", label: "Evidence", icon: Logs },
  { to: "/ai", label: "AI Investigator", icon: BrainCircuit },
  { to: "/workspace", label: "Workspace", icon: FolderKanban },
  { to: "/learning", label: "Learning Review", icon: Sparkles },
  { to: "/control", label: "Control", icon: Shield },
  { to: "/settings", label: "Settings", icon: Settings },
];

export default function App() {
  const [mode, setMode] = useMode();
  const [theme, setTheme] = useTheme();
  const [modeStatus, setModeStatus] = useState("");
  const runtime = useInferraRuntime();
  const configState = useApiQuery<ConfigResponse>("/api/config");
  const authError =
    configState.error instanceof ApiError && [401, 403, 503].includes(configState.error.status)
      ? configState.errorMessage
      : null;
  const location = useLocation();
  const isGraphPage = location.pathname === "/graph";

  useEffect(() => {
    if (!configState.data) return;
    const persisted = configMode(configState.data?.config);
    if (!persisted) return;
    const stored =
      typeof window !== "undefined" ? window.localStorage.getItem("inferra.mode") : null;
    if (!stored && persisted !== mode) {
      setMode(persisted);
    }
  }, [configState.data, mode, setMode]);

  const applyMode = useCallback(
    (nextMode: Mode) => {
      setMode(nextMode);
      setModeStatus(`${formatModeLabel(nextMode)} mode (this browser only).`);
    },
    [setMode],
  );

  return (
    <>
      <AppShell
        navItems={NAV_ITEMS}
        mode={mode}
        onModeChange={applyMode}
        modeStatus={modeStatus}
        theme={theme}
        onThemeChange={setTheme}
        inferraRuntime={runtime}
      >
        {!isGraphPage && configState.isRefreshing ? (
          <div className="mb-4 flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm text-muted-foreground">
            <Activity className="size-4 animate-pulse" />
            Syncing config…
          </div>
        ) : null}
        {!isGraphPage ? <InferraRuntimeBanner runtime={runtime} /> : null}
        {!isGraphPage && authError ? (
          <Alert variant="warning" className="mb-4">
            <AlertTriangle className="size-4" />
            <div className="min-w-0">
              <AlertTitle>API access needs attention</AlertTitle>
              <AlertDescription>{authError}</AlertDescription>
              <div className="mt-3">
                <Button asChild variant="outline" size="sm">
                  <Link to="/settings">Open token settings</Link>
                </Button>
              </div>
            </div>
          </Alert>
        ) : null}
        <Suspense fallback={<PageSkeleton withMetrics={!isGraphPage} />}>
        <Routes>
          <Route path="/" element={<OverviewPage mode={mode} />} />
          <Route path="/incidents" element={<IncidentsPage mode={mode} />} />
          <Route path="/incidents/:incidentId" element={<IncidentDetailPage mode={mode} />} />
          <Route path="/traces/:traceId" element={<TracePage mode={mode} />} />
          <Route path="/learning" element={<LearningReviewPage mode={mode} />} />
          <Route path="/systems" element={<SystemsPage mode={mode} />} />
          <Route path="/systems/:serviceId" element={<ServiceDetailPage mode={mode} />} />
          <Route path="/graph" element={<GraphPage mode={mode} />} />
          <Route path="/evidence" element={<EvidencePage mode={mode} />} />
          <Route path="/ai" element={<AiInvestigatorPage mode={mode} />} />
          <Route path="/workspace" element={<WorkspacePage mode={mode} />} />
          <Route path="/workspace/apps" element={<WorkspaceAppPage mode={mode} />} />
          <Route path="/control" element={<ControlPage mode={mode} />} />
          <Route path="/settings" element={<SettingsPage mode={mode} theme={theme} onThemeChange={setTheme} />} />
          <Route path="*" element={<NotFoundPage mode={mode} />} />
        </Routes>
        </Suspense>
      </AppShell>
      <Toaster theme={theme} richColors position="top-right" />
    </>
  );
}

function NotFoundPage({ mode }: { mode: Mode }) {
  return (
    <div className="space-y-6">
      <div className="rounded-md border border-dashed border-border bg-card p-8 text-center">
        <p className="font-data text-xs text-muted-foreground">{formatModeLabel(mode)}</p>
        <h1 className="mt-2 text-xl font-semibold tracking-tight">Page not found</h1>
        <p className="mx-auto mt-3 max-w-xl text-sm leading-6 text-muted-foreground">
          This route is not part of the Inferra console. Return to the overview or use the sidebar navigation.
        </p>
        <Button asChild className="mt-6">
          <Link to="/">Back to overview</Link>
        </Button>
      </div>
    </div>
  );
}

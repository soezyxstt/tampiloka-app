import { useCallback, useEffect, useRef, useState } from "react";
import { Building2, LogOut } from "lucide-react";
import {
  clearAppSession,
  fetchAppWorkspaces,
  getOAuthRedirectUri,
  handleOAuthCallbackUrl,
  isOAuthCallbackUrl,
  LocalSessionRemovalError,
  loadLastActiveSelection,
  restartPkceFromNativeLink,
  saveLastActiveSelection,
  startPkceSystemBrowserLogin,
  type ActiveWorkspaceSelection,
  type AppWorkspaceContext,
} from "./lib/auth";
import {
  detectAppPlatform,
  dismissNativeAuthBrowser,
  isNativeOAuthRetryUrl,
  watchNativeOAuthLinks,
} from "./lib/bridge";
import { resolveWorkspaceSelection } from "./lib/workspace-selection";
import { ServiceWorkspaceHost } from "./modules/registry";

export function App() {
  const platform = detectAppPlatform();
  const [ctx, setCtx] = useState<AppWorkspaceContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [selection, setSelection] = useState<ActiveWorkspaceSelection | null>(null);
  const initialized = useRef(false);
  const workspaceLoad = useRef<AbortController | null>(null);
  const workspaceScope = useRef(0);
  const loginAttempt = useRef<Promise<boolean | null> | null>(null);
  const callback = useRef<{ url: string; done: Promise<void> } | null>(null);
  const scope = workspaceScope.current;
  const isScopeCurrent = useCallback(() => scope === workspaceScope.current, [scope]);

  const beginWorkspaceLoad = useCallback(() => {
    workspaceScope.current++;
    workspaceLoad.current?.abort();
    const request = new AbortController();
    workspaceLoad.current = request;
    return request;
  }, []);

  const load = useCallback(async (request = beginWorkspaceLoad()) => {
    setLoading(true);
    setError(null);
    setCtx(null);
    try {
      const data = await fetchAppWorkspaces(request.signal);
      if (request.signal.aborted) return;
      setSelection(data ? loadLastActiveSelection(data.user.id) : null);
      setCtx(data);
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : "Gagal memuat aplikasi.");
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [beginWorkspaceLoad]);

  const startLogin = useCallback((retryInNativeBrowser = false) => {
    if (loginAttempt.current) return loginAttempt.current;
    loginAttempt.current = (async () => {
      setError(null);
      setStarting(true);
      try {
        if (retryInNativeBrowser) return await restartPkceFromNativeLink();
        await startPkceSystemBrowserLogin();
        return true;
      } catch {
        setError("Proses masuk tidak dapat dimulai. Coba lagi.");
        return null;
      } finally {
        setStarting(false);
        loginAttempt.current = null;
      }
    })();
    return loginAttempt.current;
  }, []);

  const receiveCallback = useCallback((url: string) => {
    if (callback.current?.url === url) return callback.current.done;
    const request = beginWorkspaceLoad();
    const done = (async () => {
      setLoading(true);
      try {
        await handleOAuthCallbackUrl(url);
        await dismissNativeAuthBrowser().catch(() => undefined);
        if (!request.signal.aborted) await load(request);
      } catch {
        if (!request.signal.aborted) {
          setError("Proses masuk gagal. Coba masuk lagi.");
          setLoading(false);
        }
      }
    })();
    callback.current = { url, done };
    return done;
  }, [beginWorkspaceLoad, load]);

  async function signOut() {
    workspaceScope.current++;
    workspaceLoad.current?.abort();
    setError(null);
    setLoading(false);
    setSigningOut(true);
    try {
      await clearAppSession();
      setSelection(null);
      setCtx(null);
    } catch (error) {
      if (error instanceof LocalSessionRemovalError) {
        setError("Penghapusan sesi di perangkat ini belum terkonfirmasi. Coba keluar lagi.");
      } else {
        setSelection(null);
        setCtx(null);
        setError("Sesi di perangkat ini ditutup, tetapi sesi pusat belum bisa dikonfirmasi.");
      }
    } finally {
      setSigningOut(false);
    }
  }

  useEffect(() => {
    if (platform === "web") {
      if (initialized.current) return;
      initialized.current = true;
      const url = window.location.href;
      if (isOAuthCallbackUrl(url, getOAuthRedirectUri())) {
        window.history.replaceState({}, "", "/");
        void receiveCallback(url);
      } else if (window.location.pathname === "/auth/start") {
        const failed = new URL(url).searchParams.has("error");
        window.history.replaceState({}, "", "/");
        setLoading(false);
        if (failed) setError("Proses masuk gagal. Coba masuk lagi.");
        else void startLogin();
      } else {
        void load();
      }
      return;
    }

    let cancelled = false;
    const redirectUri = getOAuthRedirectUri();
    const listener = watchNativeOAuthLinks((url) => {
      if (isNativeOAuthRetryUrl(url)) {
        return startLogin(true).then((opened) => {
          if (opened !== false && !cancelled && !initialized.current && !callback.current) setLoading(false);
          return opened !== false;
        });
      }
      if (isOAuthCallbackUrl(url, redirectUri)) {
        void receiveCallback(url);
        return true;
      }
    }, !initialized.current);
    void listener.ready.then(async (handledLaunchLink) => {
      if (cancelled || initialized.current) return;
      initialized.current = true;
      if (!handledLaunchLink && !callback.current && !loginAttempt.current) await load();
    }).catch(() => {
      if (cancelled) return;
      setError("Aplikasi tidak dapat menerima hasil masuk dari browser.");
      setLoading(false);
    });
    return () => {
      cancelled = true;
      listener.stop();
    };
  }, [load, platform, receiveCallback, startLogin]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-zinc-500">
        Memuat Tampiloka…
      </div>
    );
  }

  if (!ctx) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4 py-12">
        <div className="w-full max-w-md rounded-3xl border border-zinc-200 bg-white p-8 shadow-sm">
          <span className="text-xl font-bold tracking-tight">tampiloka.</span>
          <h1 className="mt-3 text-2xl font-semibold text-zinc-900">
            Ruang kerja Tampiloka
          </h1>

          {error && (
            <div role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={starting}
            onClick={() => void startLogin()}
            className="mt-5 flex w-full items-center justify-center rounded-full bg-zinc-900 px-4 py-3 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {starting ? "Membuka halaman masuk…" : "Masuk"}
          </button>
        </div>
      </div>
    );
  }

  const { businesses, workspace: activeWs, services, service: activeSvc, outlet: activeOutlet } =
    resolveWorkspaceSelection(ctx, selection);
  const userId = ctx.user.id;

  function select(next: ActiveWorkspaceSelection) {
    workspaceScope.current++;
    setSelection(next);
    saveLastActiveSelection(userId, next);
  }

  return (
    <div className="min-h-screen bg-stone-50">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-5 py-3.5">
          <div className="flex items-center gap-3">
            <span className="text-lg font-bold tracking-tight">tampiloka.</span>
            <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-medium text-zinc-600 uppercase">
              {platform}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-zinc-500">{ctx.user.name}</span>
            <button
              type="button"
              disabled={signingOut}
              onClick={() => void signOut()}
              className="inline-flex items-center gap-1 rounded-full border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
            >
              <LogOut className="h-3.5 w-3.5" /> {signingOut ? "Sedang keluar…" : "Keluar"}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-5 py-6">
        {error && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
            {error}
          </p>
        )}
        <div role="group" aria-label="Bisnis" className="flex flex-wrap items-center gap-2">
          {businesses.map((ws) => (
            <button
              key={ws.organization.id}
              type="button"
              disabled={signingOut}
              aria-pressed={activeWs?.organization.id === ws.organization.id}
              onClick={() => {
                if (activeWs?.organization.id !== ws.organization.id) {
                  select({ organizationId: ws.organization.id });
                }
              }}
              className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition ${
                activeWs?.organization.id === ws.organization.id
                  ? "bg-zinc-900 text-white"
                  : "border border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400"
              }`}
            >
              <Building2 className="h-3.5 w-3.5" /> {ws.organization.name}
            </button>
          ))}
        </div>

        {activeWs && services.length > 1 && (
          <label className="block max-w-xs text-sm font-medium text-zinc-700">
            Layanan
            <select
              className="mt-1 block min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-sm"
              value={activeSvc?.id ?? ""}
              disabled={signingOut}
              onChange={(event) => {
                const service = services.find((entry) => entry.id === event.target.value);
                if (service) select({ organizationId: activeWs.organization.id, serviceId: service.id });
              }}
            >
              <option value="" disabled>Pilih layanan</option>
              {services.map((service) => <option key={service.id} value={service.id}>{service.label}</option>)}
            </select>
          </label>
        )}

        {activeWs && activeSvc && activeSvc.outlets.length > 1 && (
          <label className="block max-w-xs text-sm font-medium text-zinc-700">
            Outlet
            <select
              className="mt-1 block min-h-11 w-full rounded-lg border border-zinc-300 bg-white px-3 text-sm"
              value={activeOutlet?.id ?? ""}
              disabled={signingOut}
              onChange={(event) => {
                const outlet = activeSvc.outlets.find((entry) => entry.id === event.target.value);
                if (outlet) select({ organizationId: activeWs.organization.id, serviceId: activeSvc.id, outletId: outlet.id });
              }}
            >
              <option value="" disabled>Pilih outlet</option>
              {activeSvc.outlets.map((outlet) => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}
            </select>
          </label>
        )}

        {!signingOut && activeWs && activeSvc && activeOutlet && (
          <ServiceWorkspaceHost
            key={JSON.stringify([userId, activeWs.organization.id, activeSvc.id, activeOutlet.id])}
            organizationName={activeWs.organization.name}
            outletId={activeOutlet.id}
            outletSlug={activeOutlet.slug}
            outletName={activeOutlet.name}
            serviceInstanceId={activeSvc.id}
            serviceType={activeSvc.serviceType}
            serviceLabel={activeSvc.label}
            apiBaseUrl={activeSvc.baseUrl}
            roleLabel={activeOutlet.role}
            isScopeCurrent={isScopeCurrent}
          />
        )}
        {!signingOut && (businesses.length === 0 || (activeWs && services.length === 0)) && (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white p-8 text-center text-sm text-zinc-500">
            Belum ada layanan aktif yang terhubung ke bisnis ini.
          </div>
        )}
      </main>
    </div>
  );
}

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  clearAppSession,
  fetchAppWorkspaces,
  getOAuthRedirectUri,
  handleOAuthCallbackUrl,
  isOAuthCallbackUrl,
  LocalSessionRemovalError,
  restartPkceFromNativeLink,
  startPkceSystemBrowserLogin,
  type AppWorkspaceContext,
} from "./lib/auth";
import {
  detectAppPlatform,
  dismissNativeAuthBrowser,
  isNativeOAuthRetryUrl,
  watchNativeOAuthLinks,
} from "./lib/bridge";
import { unregisterMobileOrders } from "./lib/order-notifications";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { authenticateDeviceOwner, clearBiometricUnlock, lockOptedInSession, markDeviceSessionUnlocked } from "./lib/device";

const SignedInWorkspace = lazy(() => import("./components/SignedInWorkspace").then((m) => ({ default: m.SignedInWorkspace })));

const signInFailed = "Proses masuk gagal. Coba masuk lagi.";

export function App() {
  const platform = detectAppPlatform();
  const [ctx, setCtx] = useState<AppWorkspaceContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [locked, setLocked] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const initialized = useRef(false);
  const workspaceLoad = useRef<AbortController | null>(null);
  const workspaceScope = useRef(0);
  const loginAttempt = useRef<Promise<boolean | null> | null>(null);
  const callback = useRef<{ url: string; done: Promise<boolean> } | null>(null);
  const scope = workspaceScope.current;
  const isScopeCurrent = useCallback(() => scope === workspaceScope.current, [scope]);

  const beginWorkspaceLoad = useCallback(() => {
    workspaceScope.current++;
    workspaceLoad.current?.abort();
    const request = new AbortController();
    workspaceLoad.current = request;
    return request;
  }, []);

  const load = useCallback(async (missingSessionError?: string, request = beginWorkspaceLoad()) => {
    setLoading(true);
    setError(null);
    setCtx(null);
    try {
      const data = await fetchAppWorkspaces(request.signal);
      if (request.signal.aborted) return;
      setCtx(data);
      if (!data && missingSessionError) setError(missingSessionError);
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

  const receiveCallback = useCallback((url: string, duringStartup = false) => {
    if (callback.current?.url === url) return callback.current.done;
    const request = beginWorkspaceLoad();
    const done = (async () => {
      setLoading(true);
      try {
        await handleOAuthCallbackUrl(url);
        markDeviceSessionUnlocked();
        setLocked(false);
        await dismissNativeAuthBrowser().catch(() => undefined);
        if (!request.signal.aborted) await load(undefined, request);
        return true;
      } catch {
        if (!duringStartup && !request.signal.aborted) {
          setError(signInFailed);
          setLoading(false);
        }
        return false;
      }
    })();
    callback.current = { url, done };
    return done;
  }, [beginWorkspaceLoad, load]);

  useEffect(() => {
    if (platform === "web") {
      if (initialized.current) return;
      initialized.current = true;
      const url = window.location.href;
      if (isOAuthCallbackUrl(url, getOAuthRedirectUri())) {
        void receiveCallback(url).finally(() => {
          window.history.replaceState({}, "", "/");
        });
      } else if (window.location.pathname === "/auth/start") {
        const failed = new URL(url).searchParams.has("error");
        window.history.replaceState({}, "", "/");
        setLoading(false);
        if (failed) setError(signInFailed);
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
        return receiveCallback(url, !initialized.current);
      }
    }, !initialized.current);
    void listener.ready.then(async (handledLaunchLink) => {
      if (cancelled || initialized.current) return;
      initialized.current = true;
      const launchCallback = callback.current;
      // A rejected callback can fall back to saved-session startup, including the biometric gate.
      if (launchCallback ? await launchCallback.done : handledLaunchLink || loginAttempt.current) return;
      const canRestoreSession = () => !cancelled && callback.current === launchCallback;
      if (!canRestoreSession()) return;
      const needsUnlock = await lockOptedInSession(canRestoreSession);
      if (!canRestoreSession()) return;
      if (needsUnlock) {
        setLocked(true);
        setLoading(false);
      } else await load(launchCallback ? signInFailed : undefined);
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

  async function closeSession() {
    workspaceScope.current++;
    workspaceLoad.current?.abort();
    setError(null);
    setSigningOut(true);
    try {
      let push = true;
      await clearAppSession({ onDisconnectDevice: async deregister => {
        push = await unregisterMobileOrders(deregister).then(() => true, () => false);
      } });
      if (!push) setError("Sesi ditutup. Penghentian notifikasi perangkat belum dapat dikonfirmasi.");
    } catch (failure) {
      if (failure instanceof LocalSessionRemovalError) {
        setError("Penghapusan sesi di perangkat ini belum terkonfirmasi. Coba keluar lagi.");
        return;
      }
      setError("Sesi di perangkat ini ditutup, tetapi sesi pusat belum bisa dikonfirmasi.");
    } finally {
      setSigningOut(false);
    }
    await clearBiometricUnlock().catch(() => undefined);
    setLocked(false);
    setCtx(null);
  }

  async function unlockSession() {
    setStarting(true);
    setError(null);
    try {
      await authenticateDeviceOwner();
      markDeviceSessionUnlocked();
      setLocked(false);
      await load();
    } catch {
      setError("Perangkat belum membuka ruang kerja.");
    } finally {
      setStarting(false);
    }
  }

  const handleLock = useCallback(async () => {
    if (!await lockOptedInSession()) return false;
    workspaceScope.current++;
    workspaceLoad.current?.abort();
    setCtx(null);
    setLocked(true);
    return true;
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-zinc-500">
        Memuat Tampiloka…
      </div>
    );
  }

  if (!ctx || locked) {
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
            disabled={starting || signingOut}
            onClick={() => void (locked ? unlockSession() : startLogin())}
            className="mt-5 flex w-full items-center justify-center rounded-full bg-zinc-900 px-4 py-3 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {starting ? "Mohon tunggu…" : locked ? "Buka dengan biometrik" : "Masuk"}
          </button>
          {locked && <button type="button" disabled={starting || signingOut} onClick={() => void closeSession()}
            className="mt-3 min-h-10 w-full rounded-full border px-4 text-sm">Akhiri sesi di perangkat ini</button>}
        </div>
      </div>
    );
  }

  return (
    <ErrorBoundary fallbackTitle="Ruang kerja mengalami gangguan.">
      <Suspense fallback={
        <div className="flex min-h-screen items-center justify-center text-sm text-zinc-500">
          Memuat ruang kerja…
        </div>
      }>
        <SignedInWorkspace
          key={ctx.user.id}
          context={ctx}
          error={error}
          signingOut={signingOut}
          onSignOut={closeSession}
          isScopeCurrent={isScopeCurrent}
          onLock={handleLock}
        />
      </Suspense>
    </ErrorBoundary>
  );
}

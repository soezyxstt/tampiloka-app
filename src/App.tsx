import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Building2, ExternalLink, LogOut, Smartphone } from "lucide-react";
import {
  clearAppSession,
  fetchAppWorkspaces,
  handleOAuthCallbackUrl,
  loadLastActiveSelection,
  saveLastActiveSelection,
  signInEmailDirect,
  startPkceSystemBrowserLogin,
  type AppWorkspaceContext,
} from "./lib/auth";
import { detectAppPlatform } from "./lib/bridge";
import { ServiceWorkspaceHost } from "./modules/registry";

export function App() {
  const platform = detectAppPlatform();
  const [ctx, setCtx] = useState<AppWorkspaceContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAppWorkspaces();
      setCtx(data);
      if (data && data.workspaces.length > 0) {
        const last = loadLastActiveSelection();
        const matched =
          data.workspaces.find((w) => w.organization.id === last?.organizationId) ??
          data.workspaces[0]!;
        setSelectedOrgId(matched.organization.id);
        setSelectedServiceId(
          last?.serviceId ?? matched.services[0]?.id ?? null,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat aplikasi.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    async function init() {
      // 1. Web OAuth callback via query params
      const params = new URLSearchParams(window.location.search);
      if (params.has("code") && params.has("state")) {
        try {
          await handleOAuthCallbackUrl(window.location.href);
          window.history.replaceState({}, "", "/");
        } catch (err) {
          setError(err instanceof Error ? err.message : "OAuth callback gagal");
          setLoading(false);
          return;
        }
      }

      // 2. Cold-start native deep link (Tauri CLI args / Capacitor launch URL)
      const g = globalThis as unknown as {
        __TAURI_INTERNALS__?: { invoke<T>(cmd: string): Promise<T> };
        Capacitor?: { Plugins?: { App?: { getLaunchUrl?: () => Promise<{ url?: string }> } } };
      };
      try {
        let deepLink: string | null = null;
        if (g.__TAURI_INTERNALS__) {
          deepLink = await g.__TAURI_INTERNALS__.invoke<string | null>(
            "tampiloka_consume_pending_deep_link",
          );
        } else if (g.Capacitor?.Plugins?.App?.getLaunchUrl) {
          const launch = await g.Capacitor.Plugins.App.getLaunchUrl();
          deepLink = launch?.url ?? null;
        }
        if (deepLink && deepLink.startsWith("tampiloka://auth/callback")) {
          await handleOAuthCallbackUrl(deepLink);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Deep link callback gagal");
        setLoading(false);
        return;
      }

      await load();
    }
    void init();
  }, [load]);

  async function handleEmailLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await signInEmailDirect(email, password);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login gagal.");
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-zinc-500">
        Menyiapkan Tampiloka App ({platform})...
      </div>
    );
  }

  if (!ctx) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4 py-12">
        <div className="w-full max-w-md rounded-3xl border border-zinc-200 bg-white p-8 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xl font-bold tracking-tight">tampiloka.</span>
            <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600 uppercase">
              <Smartphone className="h-3 w-3" /> {platform}
            </span>
          </div>
          <h1 className="mt-3 text-2xl font-semibold text-zinc-900">
            Aplikasi Universal Tampiloka
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            Login aman via OAuth 2.1 + PKCE untuk mengakses kasir, stok, dan seluruh bisnis Anda.
          </p>

          {error && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={() => void startPkceSystemBrowserLogin()}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-zinc-900 px-4 py-3 text-sm font-semibold text-white hover:bg-zinc-800"
          >
            Masuk dengan Tampiloka SSO <ExternalLink className="h-4 w-4" />
          </button>

          <div className="my-5 flex items-center gap-3 text-xs text-zinc-400">
            <div className="h-px flex-1 bg-zinc-200" />
            atau masuk langsung (dev)
            <div className="h-px flex-1 bg-zinc-200" />
          </div>

          <form onSubmit={handleEmailLogin} className="space-y-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email"
              className="w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm outline-none focus:border-zinc-900"
            />
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Kata sandi"
              className="w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm outline-none focus:border-zinc-900"
            />
            <button
              type="submit"
              className="w-full rounded-full border border-zinc-200 bg-white px-4 py-2.5 text-sm font-medium text-zinc-900 hover:bg-zinc-50"
            >
              Masuk dengan Email
            </button>
          </form>
        </div>
      </div>
    );
  }

  const activeWs =
    ctx.workspaces.find((w) => w.organization.id === selectedOrgId) ??
    ctx.workspaces[0] ??
    null;
  const activeSvc =
    activeWs?.services.find((s) => s.id === selectedServiceId) ??
    activeWs?.services[0] ??
    null;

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
              onClick={async () => {
                await clearAppSession();
                setCtx(null);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
            >
              <LogOut className="h-3.5 w-3.5" /> Keluar
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-5 py-6">
        <div className="flex flex-wrap items-center gap-2">
          {ctx.workspaces.map((ws) => (
            <button
              key={ws.organization.id}
              type="button"
              onClick={() => {
                setSelectedOrgId(ws.organization.id);
                const firstSvc = ws.services[0]?.id ?? null;
                setSelectedServiceId(firstSvc);
                saveLastActiveSelection({
                  organizationId: ws.organization.id,
                  serviceId: firstSvc ?? undefined,
                });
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

        {activeWs && activeSvc ? (
          <ServiceWorkspaceHost
            organizationName={activeWs.organization.name}
            outletId={activeWs.outlets[0]?.id}
            outletSlug={activeWs.outlets[0]?.slug ?? "utama"}
            outletName={activeWs.outlets[0]?.name ?? "Outlet Utama"}
            serviceInstanceId={activeSvc.id}
            serviceType={activeSvc.serviceType}
            serviceLabel={activeSvc.label}
            apiBaseUrl={activeSvc.baseUrl}
            roleLabel={activeWs.primaryRole}
          />
        ) : (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white p-8 text-center text-sm text-zinc-500">
            Belum ada layanan aktif yang terhubung ke bisnis ini.
          </div>
        )}
      </main>
    </div>
  );
}

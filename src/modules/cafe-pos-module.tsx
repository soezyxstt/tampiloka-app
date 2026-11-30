import { useCallback, useEffect, useMemo, useState } from "react";
import { Bell, Printer, RefreshCw } from "lucide-react";
import { getValidAccessToken } from "../lib/auth";
import { nativeBridge } from "../lib/bridge";

interface MenuItem {
  id: string;
  name: string;
  category: string;
  priceIdr: number;
  available: boolean;
}

interface CafeTable {
  id: string;
  code: string;
  area?: string;
  status: string;
}

interface CafeOrder {
  id: string;
  tableCode?: string;
  customerName?: string;
  status: string;
  items: Array<{ name: string; quantity: number }>;
}

export interface CafePosModuleProps {
  organizationName: string;
  outletSlug: string;
  outletName: string;
  apiBaseUrl: string;
  roleLabel: string;
}

function formatIdr(n: number) {
  return new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(n);
}

/**
 * Embedded Cafe POS / KDS / Table workspace inside `tampiloka-app`.
 * Uses live `/api/snapshot` with Bearer JWT from `getValidAccessToken()`
 * and dispatches receipt printing & alerts through `nativeBridge`.
 */
export function CafePosModule({
  organizationName,
  outletSlug,
  outletName,
  apiBaseUrl,
  roleLabel,
}: CafePosModuleProps) {
  const [tab, setTab] = useState<"kasir" | "dapur" | "meja">("kasir");
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [tables, setTables] = useState<CafeTable[]>([]);
  const [orders, setOrders] = useState<CafeOrder[]>([]);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [tableCode, setTableCode] = useState("TAKEAWAY");
  const [customerName, setCustomerName] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await getValidAccessToken();
      const headers: Record<string, string> = {};
      if (token) headers.authorization = `Bearer ${token}`;
      const res = await fetch(
        `${apiBaseUrl.replace(/\/$/, "")}/api/snapshot?surface=staff&outlet=${encodeURIComponent(outletSlug)}`,
        { headers },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(body?.error?.message || `HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        data?: {
          menuItems?: Array<{
            id: string;
            name: string;
            categoryName?: string;
            priceIdr?: number;
            available?: boolean;
          }>;
          tables?: Array<{
            id: string;
            code?: string;
            name?: string;
            area?: string;
            status?: string;
          }>;
          orders?: Array<{
            id: string;
            tableCode?: string;
            customerName?: string;
            status?: string;
            items?: Array<{ name?: string; itemName?: string; quantity?: number }>;
          }>;
        };
      };
      setMenu(
        (json.data?.menuItems ?? []).map((m) => ({
          id: m.id,
          name: m.name,
          category: m.categoryName ?? "Menu",
          priceIdr: Number(m.priceIdr ?? 0),
          available: m.available !== false,
        })),
      );
      setTables(
        (json.data?.tables ?? []).map((t) => ({
          id: t.id,
          code: t.code || t.name || t.id,
          area: t.area,
          status: t.status ?? "AVAILABLE",
        })),
      );
      setOrders(
        (json.data?.orders ?? []).map((o) => ({
          id: o.id,
          tableCode: o.tableCode,
          customerName: o.customerName,
          status: o.status ?? "NEW",
          items: (o.items ?? []).map((i) => ({
            name: i.name || i.itemName || "Item",
            quantity: Number(i.quantity ?? 1),
          })),
        })),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat data Cafe");
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, outletSlug]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const cartLines = useMemo(
    () =>
      Object.entries(cart)
        .filter(([, q]) => q > 0)
        .map(([id, qty]) => {
          const item = menu.find((m) => m.id === id);
          return item ? { item, qty, lineTotal: item.priceIdr * qty } : null;
        })
        .filter(
          (x): x is { item: MenuItem; qty: number; lineTotal: number } =>
            x !== null,
        ),
    [cart, menu],
  );

  const totalIdr = useMemo(
    () => cartLines.reduce((acc, l) => acc + l.lineTotal, 0),
    [cartLines],
  );

  async function checkout() {
    if (cartLines.length === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const token = await getValidAccessToken();
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      if (token) headers.authorization = `Bearer ${token}`;

      const res = await fetch(`${apiBaseUrl.replace(/\/$/, "")}/api/snapshot`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          surface: "staff",
          command: "POS_CREATE_ORDER",
          payload: {
            outletId: outletSlug,
            tableCode,
            customerName: customerName.trim() || "Tamu Kasir",
            items: cartLines.map((l) => ({
              menuItemId: l.item.id,
              quantity: l.qty,
            })),
          },
        }),
      });
      if (!res.ok) throw new Error(`Gagal membuat pesanan (HTTP ${res.status})`);

      await nativeBridge.printReceipt({
        title: `${organizationName} — ${outletName}`,
        orderId: `POS-${Date.now().toString(36).toUpperCase()}`,
        outletName,
        lines: cartLines.map((l) => ({
          label: `${l.qty}x ${l.item.name}`,
          amountIdr: l.lineTotal,
        })),
        totalIdr,
      });
      await nativeBridge.notify({
        title: `Pesanan Baru (${tableCode})`,
        body: `${cartLines.length} menu · ${formatIdr(totalIdr)}`,
      });
      setCart({});
      setCustomerName("");
      await loadSnapshot();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal checkout");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 pb-4">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">
            {organizationName} · Cafe POS
          </div>
          <h2 className="mt-0.5 text-xl font-bold text-zinc-900">
            {outletName}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            className="inline-flex items-center gap-1 rounded-full border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sinkron
          </button>
          <span className="rounded-full bg-zinc-900 px-3 py-1 text-xs font-semibold text-white capitalize">
            {roleLabel}
          </span>
        </div>
      </div>

      <div className="mt-4 flex gap-2">
        {(["kasir", "dapur", "meja"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold capitalize transition ${
              tab === t
                ? "bg-zinc-900 text-white"
                : "border border-zinc-200 bg-white text-zinc-700"
            }`}
          >
            {t === "kasir"
              ? `Kasir (${menu.length})`
              : t === "dapur"
                ? `Dapur (${orders.length})`
                : `Meja (${tables.length})`}
          </button>
        ))}
      </div>

      {error && (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-8 text-center text-xs text-zinc-500">
          Memuat data outlet...
        </div>
      ) : tab === "kasir" ? (
        <div className="mt-4 grid gap-4 md:grid-cols-[1.5fr_1fr]">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {menu.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={!item.available}
                onClick={() =>
                  setCart((p) => ({ ...p, [item.id]: (p[item.id] ?? 0) + 1 }))
                }
                className="rounded-2xl border border-zinc-200 bg-stone-50 p-3 text-left transition hover:border-zinc-900 disabled:opacity-50"
              >
                <div className="text-[11px] text-zinc-500">{item.category}</div>
                <div className="mt-0.5 text-sm font-semibold text-zinc-900">
                  {item.name}
                </div>
                <div className="mt-1.5 text-xs font-bold text-zinc-900">
                  {formatIdr(item.priceIdr)}
                </div>
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-3 rounded-2xl border border-zinc-200 bg-stone-50 p-4">
            <div className="text-sm font-bold text-zinc-900">Keranjang</div>
            <select
              value={tableCode}
              onChange={(e) => setTableCode(e.target.value)}
              className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs"
            >
              <option value="TAKEAWAY">Takeaway</option>
              {tables.map((t) => (
                <option key={t.id} value={t.code}>
                  Meja {t.code}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Nama pelanggan"
              className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs"
            />
            <div className="space-y-1.5 text-xs">
              {cartLines.map(({ item, qty, lineTotal }) => (
                <div key={item.id} className="flex justify-between">
                  <span>
                    {qty}× {item.name}
                  </span>
                  <span className="font-semibold">{formatIdr(lineTotal)}</span>
                </div>
              ))}
            </div>
            <div className="flex justify-between border-t border-dashed border-zinc-300 pt-2 text-sm font-bold">
              <span>Total</span>
              <span>{formatIdr(totalIdr)}</span>
            </div>
            <button
              type="button"
              disabled={submitting || cartLines.length === 0}
              onClick={() => void checkout()}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" />
              {submitting ? "Memproses..." : "Bayar & Cetak Struk"}
            </button>
          </div>
        </div>
      ) : tab === "dapur" ? (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {orders.map((o) => (
            <div
              key={o.id}
              className="rounded-2xl border border-zinc-200 bg-stone-50 p-4 text-xs"
            >
              <div className="flex justify-between font-bold text-zinc-900">
                <span>
                  {o.tableCode || "Takeaway"} · {o.customerName || "Tamu"}
                </span>
                <span>{o.status}</span>
              </div>
              <ul className="mt-2 list-disc pl-4 text-zinc-700">
                {o.items.map((i, idx) => (
                  <li key={idx}>
                    {i.quantity}× {i.name}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {tables.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTableCode(t.code);
                setTab("kasir");
              }}
              className="rounded-2xl border border-zinc-200 bg-stone-50 p-3 text-left hover:border-zinc-900"
            >
              <div className="text-sm font-bold text-zinc-900">
                Meja {t.code}
              </div>
              <div className="text-[11px] text-zinc-500">
                {t.area || "Utama"} · {t.status}
              </div>
            </button>
          ))}
        </div>
      )}

      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={() =>
            void nativeBridge.notify({
              title: `${organizationName} (${outletName})`,
              body: `Status koneksi POS aktif (${nativeBridge.platform}).`,
            })
          }
          className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-50"
        >
          <Bell className="h-3.5 w-3.5" /> Tes Notifikasi Native
        </button>
      </div>
    </div>
  );
}

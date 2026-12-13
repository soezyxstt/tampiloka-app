import { useEffect, useRef, useState, type FormEvent } from "react";
import { deviceDetails } from "../lib/device";
import { detectAppPlatform } from "../lib/bridge";
import { identityRequest } from "../lib/tenant-api";

const screenshotMaxBytes = 256 * 1024;

async function screenshotData(file: File) {
  if (file.size > screenshotMaxBytes || !["image/png", "image/jpeg"].includes(file.type)) {
    throw new Error("Pilih screenshot PNG atau JPEG maksimal 256 KB.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8_192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8_192));
  }
  return { mimeType: file.type, dataBase64: btoa(binary) };
}

export function FeedbackPanel({ organizationId }: { organizationId: string }) {
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const submitController = useRef<AbortController | null>(null);

  useEffect(() => () => {
    submitController.current?.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!message.trim() || sending) return;
    const form = event.currentTarget;
    submitController.current?.abort();
    const controller = new AbortController();
    submitController.current = controller;
    setError(null);
    setResult(null);
    setSending(true);
    try {
      const [metadata, screenshot] = await Promise.all([
        deviceDetails().catch(() => ({ appVersion: __APP_VERSION__ })),
        file ? screenshotData(file) : undefined,
      ]);
      if (controller.signal.aborted) return;
      const platform = detectAppPlatform();
      const response = await identityRequest(`/v1/organizations/${encodeURIComponent(organizationId)}/feedback`, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: platform === "capacitor" ? "mobile" : platform === "tauri" ? "desktop" : "web",
          message: message.trim(), ...metadata, screenshot,
        }),
      });
      const { id } = await response.json();
      if (controller.signal.aborted) return;
      if (response.status !== 201 || typeof id !== "string" || !id) {
        throw new Error("Penerimaan masukan belum dapat dikonfirmasi.");
      }
      setResult("Masukan terkirim.");
      setMessage("");
      setFile(null);
      form.reset();
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error instanceof Error ? error.message : "Masukan belum dapat dikirim.");
      }
    } finally {
      if (submitController.current === controller) submitController.current = null;
      if (!controller.signal.aborted) setSending(false);
    }
  }

  return (
    <details className="rounded-xl border border-zinc-200 p-4">
      <summary className="cursor-pointer font-semibold">Kirim masukan</summary>
      <form onSubmit={submit} className="mt-3 space-y-3 text-sm">
        <label className="block">
          Bug atau saran
          <textarea value={message} onChange={event => setMessage(event.target.value)} required
            maxLength={2000} rows={4} className="mt-1 block w-full rounded-lg border border-zinc-300 p-2" />
        </label>
        <label className="block">
          Screenshot opsional (PNG/JPEG, maksimal 256 KB)
          <input type="file" accept="image/png,image/jpeg" className="mt-1 block w-full"
            onChange={event => setFile(event.target.files?.[0] ?? null)} aria-describedby="feedback-screenshot" />
        </label>
        <p id="feedback-screenshot" className="text-zinc-600">Hapus data pelanggan atau informasi sensitif sebelum melampirkan gambar.</p>
        <button type="submit" disabled={sending || !message.trim()} className="rounded-lg bg-zinc-900 px-4 py-2 text-white disabled:opacity-50">
          {sending ? "Mengirim…" : "Kirim"}
        </button>
        {error && <p className="text-red-800" role="alert">{error}</p>}
        {result && <p className="text-green-800" role="status">{result}</p>}
      </form>
    </details>
  );
}

import { useEffect, useRef, useState } from "react";
import { captureFrame, encodeJpeg, hasFrontCamera, openCamera, stopCamera } from "@tampiloka/native-bridge";

type CameraDialogProps = {
  onClose: () => void;
} & (
  | { mode: "selfie"; onPhoto: (photo: Blob) => void }
  | { mode: "qr"; onCode: (code: string) => void }
);

export function CameraDialog(props: CameraDialogProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const mode = props.mode;
  const onCodeRef = useRef<((code: string) => void) | null>(mode === "qr" ? props.onCode : null);
  onCodeRef.current = mode === "qr" ? props.onCode : null;

  useEffect(() => {
    const dialog = dialogRef.current;
    const video = videoRef.current;
    if (!dialog || !video) return;
    if (!dialog.open) dialog.showModal();
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    let active = true;
    let decoding = false;
    let lastVideoTime = -1;
    function stop() {
      active = false;
      if (timer !== undefined) window.clearInterval(timer);
      if (stream) stopCamera(stream);
      video!.srcObject = null;
    }
    function leavePage() {
      stop();
      setReady(false);
      setError("Kamera ditutup saat aplikasi berpindah ke latar belakang.");
    }
    function checkVisibility() {
      if (document.hidden) leavePage();
    }
    async function start() {
      try {
        stream = await openCamera(mode === "selfie" ? "front-only" : "rear-preferred");
        if (!active) {
          stopCamera(stream);
          return;
        }
        video!.srcObject = stream;
        await video!.play();
        if (!active) return;
        setReady(true);
        if (mode !== "qr") return;
        const { default: decodeQr } = await import("jsqr");
        if (!active) return;
        timer = window.setInterval(() => {
          if (decoding || video!.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
          if (video!.currentTime === lastVideoTime) return;
          lastVideoTime = video!.currentTime;
          decoding = true;
          try {
            const canvas = captureFrame(video!, 720);
            const pixels = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height);
            if (!pixels) throw new Error();
            const result = decodeQr(pixels.data, pixels.width, pixels.height);
            if (result?.data) {
              stop();
              onCodeRef.current?.(result.data);
            }
          } catch {
            leavePage();
            setError("Gambar kamera tidak dapat dibaca. Buka ulang pemindai.");
          } finally {
            decoding = false;
          }
        }, 220);
      } catch {
        if (!active) return;
        stop();
        setReady(false);
        setError(mode === "selfie" ? "Kamera depan tidak tersedia atau akses kamera ditolak." : "Kamera tidak tersedia atau akses kamera ditolak.");
      }
    }
    document.addEventListener("visibilitychange", checkVisibility);
    window.addEventListener("pagehide", leavePage);
    void start();
    return () => {
      document.removeEventListener("visibilitychange", checkVisibility);
      window.removeEventListener("pagehide", leavePage);
      stop();
      if (dialog.open) dialog.close();
    };
  }, [mode]);

  async function takePhoto() {
    if (props.mode !== "selfie" || !ready || capturing || !videoRef.current) return;
    const video = videoRef.current;
    const stream = video.srcObject;
    setCapturing(true);
    try {
      if (!(stream instanceof MediaStream) || !hasFrontCamera(stream) || document.hidden) {
        throw new Error("Perangkat tidak dapat mengonfirmasi kamera depan.");
      }
      const photo = await encodeJpeg(captureFrame(video));
      if (video.srcObject === stream && hasFrontCamera(stream) && !document.hidden) props.onPhoto(photo);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Foto tidak dapat diambil.");
    } finally {
      setCapturing(false);
    }
  }

  return (
    <dialog ref={dialogRef} aria-label={mode === "selfie" ? "Kamera selfie" : "Pemindai QR"}
      onCancel={props.onClose} className="m-auto w-[min(92vw,30rem)] rounded-2xl bg-white p-4 shadow-xl backdrop:bg-black/65">
      <video ref={videoRef} playsInline muted aria-label="Pratinjau kamera"
        className="aspect-[4/3] w-full rounded-xl bg-zinc-950 object-contain" />
      {error && <p className="mt-3 text-sm text-red-800" role="alert">{error}</p>}
      {!ready && !error && <p className="mt-3 text-sm" role="status">Membuka kamera…</p>}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className="rounded-lg border px-4 py-2" onClick={props.onClose}>Tutup</button>
        {mode === "selfie" && <button type="button" disabled={!ready || capturing || Boolean(error)}
          onClick={() => void takePhoto()} className="rounded-lg bg-zinc-900 px-4 py-2 text-white disabled:opacity-40">
          Ambil selfie
        </button>}
      </div>
    </dialog>
  );
}

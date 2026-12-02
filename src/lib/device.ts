import { detectAppPlatform, nativeBridge } from "./bridge";

const BIOMETRIC_KEY = "tampiloka.app.biometricUnlock";
let sessionLocked = false;
let lockGeneration = 0;

export function isDeviceSessionLocked(): boolean {
  return sessionLocked;
}

export function getDeviceLockGeneration(): number {
  return lockGeneration;
}

export async function lockOptedInSession(canLock: () => boolean = () => true): Promise<boolean> {
  if (detectAppPlatform() !== "capacitor") return false;
  const enabled = (await nativeBridge.getSecret(BIOMETRIC_KEY)) === "enabled";
  if (!canLock()) return false;
  if (enabled && !sessionLocked) {
    sessionLocked = true;
    lockGeneration++;
  }
  return sessionLocked;
}

export function markDeviceSessionUnlocked(): void {
  sessionLocked = false;
}

export async function authenticateDeviceOwner(): Promise<void> {
  if (detectAppPlatform() !== "capacitor") throw new Error("Biometrik hanya tersedia di aplikasi seluler.");
  const { AndroidBiometryStrength, BiometricAuth } = await import("@aparajita/capacitor-biometric-auth");
  const info = await BiometricAuth.checkBiometry();
  if (!info.strongBiometryIsAvailable) throw new Error("Aktifkan sidik jari atau Face ID yang didukung perangkat.");
  await BiometricAuth.authenticate({
    reason: "Buka ruang kerja Tampiloka",
    cancelTitle: "Batal",
    allowDeviceCredential: false,
    iosFallbackTitle: "",
    androidBiometryStrength: AndroidBiometryStrength.strong,
  });
}

export async function enableBiometricUnlock(): Promise<void> {
  await authenticateDeviceOwner();
  await nativeBridge.setSecret(BIOMETRIC_KEY, "enabled");
}

export async function clearBiometricUnlock(): Promise<void> {
  if (detectAppPlatform() === "capacitor") await nativeBridge.removeSecret(BIOMETRIC_KEY);
  sessionLocked = false;
}

export async function pulse(kind: "action" | "order"): Promise<void> {
  if (detectAppPlatform() !== "capacitor") return;
  const { Haptics, ImpactStyle, NotificationType } = await import("@capacitor/haptics");
  if (kind === "order") await Haptics.notification({ type: NotificationType.Success });
  else await Haptics.impact({ style: ImpactStyle.Light });
}

export async function deviceDetails() {
  const platform = detectAppPlatform();
  if (platform === "capacitor") {
    const [{ App }, { Device }] = await Promise.all([import("@capacitor/app"), import("@capacitor/device")]);
    const [app, device] = await Promise.all([App.getInfo(), Device.getInfo()]);
    return {
      appVersion: app.version.slice(0, 64),
      device: {
        os: device.operatingSystem.slice(0, 64),
        osVersion: device.osVersion.slice(0, 64),
        model: device.model.slice(0, 100),
      },
    };
  }
  return { appVersion: __APP_VERSION__, device: { os: platform === "tauri" ? "desktop" : "web" } };
}

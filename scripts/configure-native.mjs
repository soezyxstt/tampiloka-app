import { readFile, writeFile } from "node:fs/promises";

const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const build = process.env.TAMPILOKA_MOBILE_BUILD_NUMBER ?? "1";
if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) || !/^[1-9]\d{0,8}$/.test(build)) {
  throw new Error("Use a three-part app version and a positive native build number.");
}

async function edit(relative, transform) {
  const path = new URL(`../native/${relative}`, import.meta.url);
  const before = await readFile(path, "utf8");
  const after = transform(before);
  if (after !== before) await writeFile(path, after);
}

function requireReplace(text, match, next) {
  if (!match.test(text)) throw new Error("The generated Capacitor project does not match its expected template.");
  return text.replace(match, next);
}

async function android() {
  await import("../android/configure-callback.mjs");
  await edit("android/app/src/main/AndroidManifest.xml", xml => {
    for (const permission of ["CAMERA", "ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION"]) {
      const name = `android.permission.${permission}`;
      if (!xml.includes(`android:name="${name}"`)) {
        xml = requireReplace(xml, /<\/manifest>/, `    <uses-permission android:name="${name}" />\n</manifest>`);
      }
    }
    if (!xml.includes('android:name="firebase_messaging_auto_init_enabled"')) {
      xml = requireReplace(xml, /<\/application>/,
        '<meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />\n    </application>');
    }
    return xml;
  });
  await edit("android/app/build.gradle", gradle => {
    gradle = requireReplace(gradle, /versionName "\d+\.\d+(?:\.\d+)?"/, `versionName "${version}"`);
    return requireReplace(gradle, /versionCode \d+/, `versionCode ${build}`);
  });
}

async function ios() {
  await edit("ios/App/App/Info.plist", plist => {
    const entries = [
      ["NSCameraUsageDescription", "<string>Gunakan kamera untuk memindai QR atau mengambil selfie presensi.</string>"],
      ["NSLocationWhenInUseUsageDescription", "<string>Gunakan lokasi saat mengirim presensi outlet.</string>"],
      ["NSFaceIDUsageDescription", "<string>Gunakan Face ID untuk membuka sesi Tampiloka di perangkat.</string>"],
      ["CFBundleURLTypes", '<array><dict><key>CFBundleURLSchemes</key><array><string>tampiloka</string></array></dict></array>'],
    ];
    for (const [key, value] of entries) {
      if (key === "CFBundleURLTypes" && plist.includes(`<key>${key}</key>`) &&
          !plist.includes("<string>tampiloka</string>")) {
        throw new Error("Add the tampiloka URL scheme to the existing URL types.");
      }
      if (!plist.includes(`<key>${key}</key>`)) {
        plist = requireReplace(plist, /<\/dict>\s*<\/plist>/, `    <key>${key}</key>\n    ${value}\n</dict>\n</plist>`);
      }
    }
    return plist;
  });
  await edit("ios/App/App.xcodeproj/project.pbxproj", project => {
    project = requireReplace(project, /MARKETING_VERSION = \d+\.\d+(?:\.\d+)?;/g, `MARKETING_VERSION = ${version};`);
    return requireReplace(project, /CURRENT_PROJECT_VERSION = \d+;/g, `CURRENT_PROJECT_VERSION = ${build};`);
  });
  await edit("ios/App/App/AppDelegate.swift", swift => {
    if (swift.includes("capacitorDidRegisterForRemoteNotifications")) return swift;
    return requireReplace(swift, /\n}\s*$/, `
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
}
`);
  });
}

if (process.argv[2] === "android") await android();
else if (process.argv[2] === "ios") await ios();
else throw new Error("Choose android or ios.");

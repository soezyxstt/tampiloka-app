import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";

const cafeRequire = createRequire(new URL("../../tampiloka-cafe/packages/cafe-core/package.json", import.meta.url));
const { chromium } = cafeRequire("playwright");
const identity = "http://127.0.0.1:8788";
const server = await createServer({
  define: { "import.meta.env.VITE_IDENTITY_BASE_URL": JSON.stringify(identity) },
  server: { host: "127.0.0.1", port: 0 },
});
const storage = new Map();
const browserOpens = [];
const retryUrl = "tampiloka://auth/start";
let launchUrl = retryUrl;
let startupLinks = 0;
let biometricPrompts = 0;
let tokenReads = 0;
let tokenExchanges = 0;
let workspaceRequests = 0;
let browser;

try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CAFE_E2E_BROWSER,
    args: ["--no-sandbox", "--renderer-process-limit=1"],
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  // The browser runs the real App. This binding stands in for Android's plugins
  // and preserves fixture secrets across a new document.
  await page.exposeFunction("callNativeFixture", (plugin, method, options) => {
    switch (`${plugin}.${method}`) {
      case "App.getLaunchUrl":
        startupLinks++;
        return { url: launchUrl };
      case "Browser.open":
        browserOpens.push(options.url);
        return;
      case "Browser.close": return;
      case "SecureStoragePlugin.getPlatform": return { value: "android" };
      case "SecureStoragePlugin.get":
        if (options.key === "tampiloka.app.tokenBundle") tokenReads++;
        if (!storage.has(options.key)) throw new Error("Item with given key does not exist");
        return { value: storage.get(options.key) };
      case "SecureStoragePlugin.set":
        storage.set(options.key, options.value);
        return { value: true };
      case "SecureStoragePlugin.remove":
        if (!storage.delete(options.key)) throw new Error("Item with given key does not exist");
        return { value: true };
      case "BiometricAuthNative.checkBiometry": return { strongBiometryIsAvailable: true };
      case "BiometricAuthNative.authenticate":
        biometricPrompts++;
        return;
      default: throw new Error(`Unexpected fixture method: ${plugin}.${method}`);
    }
  });
  await page.addInitScript(() => {
    const listeners = new Map();
    let nextListener = 0;
    const headers = [
      { name: "App", methods: [{ name: "getLaunchUrl", rtype: "promise" }, { name: "addListener" }, { name: "removeListener" }] },
      { name: "Browser", methods: ["open", "close"].map(name => ({ name, rtype: "promise" })) },
      { name: "SecureStoragePlugin", methods: ["getPlatform", "get", "set", "remove"].map(name => ({ name, rtype: "promise" })) },
      { name: "BiometricAuthNative", methods: ["checkBiometry", "authenticate"].map(name => ({ name, rtype: "promise" })) },
    ];
    window.androidBridge = {};
    window.deliverFixtureOAuthLink = url => {
      for (const listener of listeners.values()) listener({ url });
    };
    window.Capacitor = {
      PluginHeaders: headers,
      isNativePlatform: () => true,
      nativePromise: (...args) => window.callNativeFixture(...args),
      nativeCallback: async (plugin, method, options, listener) => {
        if (plugin !== "App" || options.eventName !== "appUrlOpen") throw new Error("Unexpected native listener");
        if (method === "removeListener") {
          listeners.delete(options.callbackId);
          return;
        }
        const id = String(++nextListener);
        listeners.set(id, listener);
        return id;
      },
    };
  });

  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  };
  await page.route(`${identity}/api/auth/oauth2/token`, route => {
    if (route.request().method() === "POST") tokenExchanges++;
    return route.fulfill({
      headers: cors,
      json: { access_token: "fixture-saved-access", refresh_token: "fixture-saved-refresh", expires_in: 900 },
    });
  });
  await page.route(`${identity}/v1/me/workspaces`, route => {
    if (route.request().method() !== "OPTIONS") {
      assert.equal(route.request().headers().authorization, "Bearer fixture-saved-access");
      workspaceRequests++;
    }
    return route.fulfill({ headers: cors, json: { user: { id: "fixture-owner", name: "Akun uji" }, workspaces: [] } });
  });

  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
  await page.getByRole("button", { name: "Masuk", exact: true }).waitFor({ timeout: 10_000 }).catch(async error => {
    const view = await page.locator("#root").innerText();
    throw new Error(`Native sign-in did not start (${startupLinks} launch links, ${browserOpens.length} browser opens). UI: ${view}. Errors: ${pageErrors.join(", ")}`, { cause: error });
  });
  assert.equal(browserOpens.length, 1);
  const state = new URL(browserOpens[0]).searchParams.get("state");
  assert.ok(state);
  const callback = `tampiloka://auth/callback?code=fixture-code&state=${encodeURIComponent(state)}`;
  await page.evaluate(url => window.deliverFixtureOAuthLink(url), callback);
  await page.getByText("Akun uji", { exact: true }).waitFor({ timeout: 10_000 });
  await page.getByText("Perangkat dan pembaruan", { exact: true }).click();
  await page.getByRole("button", { name: "Aktifkan biometrik" }).click();
  await page.getByText("Biometrik aktif untuk membuka sesi di perangkat ini.").waitFor({ timeout: 10_000 });
  assert.equal(biometricPrompts, 1);
  assert.equal(workspaceRequests, 1);
  assert.equal(startupLinks, 1);

  await page.reload();
  const unlock = page.getByRole("button", { name: "Buka dengan biometrik" });
  await unlock.waitFor({ timeout: 10_000 });
  assert.equal(startupLinks, 2, "the replay came from the cold launch URL");
  assert.equal(browserOpens.length, 1, "the replay must not open the system browser again");
  assert.equal(workspaceRequests, 1, "startup must not use the saved bearer before unlock");
  assert.equal(await page.getByText("Akun uji", { exact: true }).count(), 0);
  await unlock.click();
  await page.getByText("Akun uji", { exact: true }).waitFor({ timeout: 10_000 });
  assert.equal(biometricPrompts, 2);
  assert.equal(workspaceRequests, 2);
  assert.equal(browserOpens.length, 1);
  assert.equal(tokenExchanges, 1);

  launchUrl = callback;
  const readsBeforeReplay = tokenReads;
  await page.reload();
  await unlock.waitFor({ timeout: 10_000 });
  assert.equal(startupLinks, 3);
  assert.equal(tokenExchanges, 1, "a completed callback must not trigger another exchange");
  assert.equal(tokenReads, readsBeforeReplay, "the saved token must not even be read before unlock");
  assert.equal(workspaceRequests, 2);
  assert.equal(browserOpens.length, 1);
  assert.equal(await page.getByRole("alert").count(), 0);
  if (process.env.COLD_REPLAY_SCREENSHOT) await page.screenshot({ path: process.env.COLD_REPLAY_SCREENSHOT });
  await unlock.click();
  await page.getByText("Akun uji", { exact: true }).waitFor({ timeout: 10_000 });
  assert.equal(biometricPrompts, 3);
  assert.equal(workspaceRequests, 3);
  assert.equal(tokenExchanges, 1);

  storage.clear();
  launchUrl = retryUrl;
  await page.reload();
  const signIn = page.getByRole("button", { name: "Masuk", exact: true });
  await signIn.waitFor({ timeout: 10_000 });
  assert.equal(browserOpens.length, 2);
  const newState = new URL(browserOpens[1]).searchParams.get("state");
  assert.ok(newState && newState !== state);
  launchUrl = `tampiloka://auth/callback?error=access_denied&state=${encodeURIComponent(newState)}`;
  await page.reload();
  await page.getByRole("alert").filter({ hasText: "Proses masuk gagal. Coba masuk lagi." }).waitFor({ timeout: 10_000 });
  assert.equal(await signIn.isEnabled(), true);
  assert.equal(await unlock.count(), 0);
  assert.equal(startupLinks, 5);
  assert.equal(tokenExchanges, 1);
  assert.equal(workspaceRequests, 3);
  assert.deepEqual(pageErrors, []);
  console.log("Native cold reload suppresses a duplicate retry and completed callback, restores a saved session after biometric unlock, and shows genuine sign-in failure.");
} finally {
  await browser?.close();
  await server.close();
}

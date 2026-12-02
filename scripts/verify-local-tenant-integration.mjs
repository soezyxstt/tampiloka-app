import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [core, cafe] = process.argv.slice(2).map(path => resolve(path));
if (!core || !cafe) throw new Error("Pass the built Core and Cafe Phase 5 checkout paths.");
const identity = name => import(pathToFileURL(join(core, "apps/identity/dist", name)));
const cafeCore = join(cafe, "packages/cafe-core");
const attendance = name => import(pathToFileURL(join(cafeCore, "src/plugins/attendance", name)));
const cafeRequire = createRequire(join(cafeCore, "package.json"));
const coreRequire = createRequire(join(core, "apps/identity/package.json"));
const { createIdentityApp } = await identity("app.js");
const { createIdentityAuth } = await identity("auth.js");
const { bootstrapIdentitySchema } = await identity("db/bootstrap.js");
const { createIdentityDb } = await identity("db/index.js");
const { provisionPortal } = await identity("db/provision.js");
const { NATIVE_CLIENT_ID, NATIVE_REDIRECT_URI, PORTAL_SCOPES, getPortalConfig } = await identity("portal.js");
const schema = await identity("db/schema.js");
const { serve } = coreRequire("@hono/node-server");
const { PGlite } = cafeRequire("@electric-sql/pglite");
const { pushSchema } = cafeRequire("drizzle-kit/api");
const { drizzle } = cafeRequire("drizzle-orm/pglite");
const sharp = cafeRequire("sharp");
const { createIdentityAttendanceRuntime } = await attendance("identity-runtime.ts");
const { createEvidenceLinks } = await attendance("evidence-links.ts");
const { createLocalEvidenceStore } = await attendance("storage/index.mjs");
const attendanceSchema = {
  ...await attendance("schema.ts"),
  ...await attendance("evidence-integrity-schema.ts"),
};
const directory = await mkdtemp(join(tmpdir(), "tampiloka-matched-"));
const sql = createIdentityDb({ url: `file:${join(directory, "identity.db")}` });
const postgres = new PGlite();
const origin = "capacitor://localhost";
const webOrigin = "https://portal.test";
const scope = { orgId: "coffee", outletId: "garut", serviceId: "pos" };
const introspectionApiKey = "local-fixture-introspection";
let identityServer;
let cafeServer;

async function listen(fetch) {
  const server = serve({ fetch, port: 0, hostname: "127.0.0.1" });
  await once(server, "listening");
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

try {
  let app;
  const identityHttp = await listen(request => app.fetch(request));
  identityServer = identityHttp.server;
  const issuer = identityHttp.baseUrl;
  const portal = getPortalConfig(issuer, `${webOrigin}/auth/callback`);
  await bootstrapIdentitySchema(sql.client);
  await provisionPortal(sql.db, portal);
  const auth = createIdentityAuth({
    db: sql.db, baseURL: issuer, issuer, secret: "local-fixture-secret-with-at-least-32-characters",
    trustedOrigins: [webOrigin], loginPage: `${webOrigin}/auth/sign-in`,
  });
  app = createIdentityApp({ db: sql.db, auth, portal, trustedOrigins: [webOrigin], introspectionApiKey,
    nativeDelivery: { apnsRegistration: true } });
  const id = (path, init) => fetch(issuer + path, init);
  async function signIn(name) {
    const credentials = { email: `${name}@fixture.test`, password: "fixture-passphrase-1234" };
    const signup = await id("/api/auth/sign-up/email", { method: "POST", headers: {
      "content-type": "application/json", origin: webOrigin,
    }, body: JSON.stringify({ ...credentials, name }) });
    assert.equal(signup.status, 200);
    const { user } = await signup.json();
    const verifier = crypto.randomUUID().repeat(2);
    const authorize = await id("/api/auth/oauth2/authorize?" + new URLSearchParams({
      response_type: "code", client_id: NATIVE_CLIENT_ID, redirect_uri: NATIVE_REDIRECT_URI,
      scope: PORTAL_SCOPES.join(" "), resource: issuer, state: crypto.randomUUID(),
      code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    }), { redirect: "manual", headers: { accept: "text/html" } });
    let location = authorize.headers.get("location");
    if (authorize.status === 200) {
      const continuation = await authorize.json();
      assert.equal(continuation.redirect, true);
      location = continuation.url;
    } else {
      assert.equal(authorize.status, 302);
    }
    const signInUrl = new URL(location);
    assert.equal(signInUrl.origin + signInUrl.pathname, `${webOrigin}/auth/sign-in`);
    const oauth_query = signInUrl.search.slice(1);
    const login = await id("/api/auth/sign-in/email", { method: "POST", headers: {
      origin: webOrigin, "content-type": "application/json", accept: "application/json",
    }, body: JSON.stringify({ ...credentials, oauth_query }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const code = new URL((await login.json()).url).searchParams.get("code");
    const exchange = await id("/api/auth/oauth2/token", { method: "POST", headers: { origin }, body: new URLSearchParams({
      grant_type: "authorization_code", client_id: NATIVE_CLIENT_ID, code, code_verifier: verifier,
      redirect_uri: NATIVE_REDIRECT_URI, resource: issuer,
    }) });
    assert.equal(exchange.status, 200);
    return { userId: user.id, token: (await exchange.json()).access_token, cookie };
  }
  const owner = await signIn("owner");
  const staff = await signIn("staff");
  const now = new Date().toISOString();
  await sql.db.insert(schema.organizations).values({ id: scope.orgId, slug: "coffee", name: "Coffee", createdAt: now, updatedAt: now });
  await sql.db.insert(schema.outlets).values({ id: scope.outletId, organizationId: scope.orgId, slug: "garut", name: "Garut", createdAt: now });
  await sql.db.insert(schema.serviceInstances).values({ id: scope.serviceId, organizationId: scope.orgId, serviceType: "cafe",
    label: "POS", baseUrl: "https://fixture.tampiloka.site", createdAt: now });
  for (const [actor, role] of [[owner, "owner"], [staff, "cashier"]]) {
    await sql.db.insert(schema.memberships).values({ id: crypto.randomUUID(), organizationId: scope.orgId, userId: actor.userId, createdAt: now });
    await sql.db.insert(schema.roleAssignments).values({ id: crypto.randomUUID(), organizationId: scope.orgId, userId: actor.userId,
      outletId: scope.outletId, serviceInstanceId: scope.serviceId, role, createdAt: now });
  }
  await sql.db.insert(schema.outletGeofences).values({ outletId: scope.outletId, latitude: -6, longitude: 107, radiusMeters: 100 });
  await sql.db.insert(schema.outletEntitlements).values({ outletId: scope.outletId, code: "selfie-attendance", enabled: true, updatedAt: now });

  const authHeader = actor => ({ authorization: `Bearer ${actor.token}` });
  const native = async (path, method, actor, body, cookie) => id(path, { method, headers: {
    origin, "sec-fetch-site": "cross-site", "content-type": "application/json",
    ...(actor ? authHeader(actor) : {}), ...(cookie ? { cookie } : {}),
  }, body: body && JSON.stringify(body) });
  const preflight = async (fetch, path, method, headers) => {
    const response = await fetch(path, { method: "OPTIONS", headers: { origin,
      "access-control-request-method": method, "access-control-request-headers": headers }});
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.equal(response.headers.get("access-control-allow-credentials"), null);
  };
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#abcdff" } }).jpeg().toBuffer();
  const feedback = `/v1/organizations/${scope.orgId}/feedback`;
  const submission = { source: "mobile", message: "Matched backend smoke test", screenshot: { mimeType: "image/jpeg", dataBase64: jpeg.toString("base64") } };
  await preflight(id, feedback, "POST", "authorization,content-type");
  assert.equal((await native(feedback, "POST", null, submission, owner.cookie)).status, 401);
  assert.equal((await native(feedback, "POST", owner, submission, owner.cookie)).status, 401);
  const accepted = await native(feedback, "POST", owner, submission);
  assert.equal(accepted.status, 201);
  assert.equal(typeof (await accepted.json()).id, "string");

  const devices = "/v1/native/devices";
  const installationId = crypto.randomUUID();
  const registration = { ...scope, installationId, provider: "apns", token: "c1".repeat(32) };
  await preflight(id, devices, "POST", "authorization,content-type");
  assert.equal((await native(devices, "POST", owner, registration, owner.cookie)).status, 401);
  assert.equal((await native(devices, "POST", owner, registration)).status, 201);
  await preflight(id, `${devices}/${installationId}`, "DELETE", "authorization");
  assert.equal((await native(`${devices}/${installationId}`, "DELETE", owner)).status, 204);

  const database = drizzle(postgres, { schema: attendanceSchema });
  await (await pushSchema(attendanceSchema, drizzle(postgres))).apply();
  const runtime = createIdentityAttendanceRuntime({
    identity: { identityBaseUrl: issuer, organizationId: scope.orgId, coreOutletId: scope.outletId,
      serviceInstanceId: scope.serviceId, introspectionApiKey },
    tenantSlug: "coffee", outletSlug: "garut", timezone: "Asia/Jakarta", businessCutoff: "04:00",
    maxAccuracyMeters: 30, maxLocationAgeMs: 60_000,
    runtime: { database, databaseKind: "pglite", allowedOrigins: [origin],
      store: createLocalEvidenceStore({ directory, retentionSeconds: 3_600 }),
      evidenceLinks: createEvidenceLinks("local-only-fixture-evidence-signing-key"),
    },
  });
  const cafeHttp = await listen(request => runtime.handle(request));
  cafeServer = cafeHttp.server;
  const call = (path, init) => fetch(cafeHttp.baseUrl + "/api/attendance" + path, init);
  await preflight(call, "", "POST", "authorization,content-type,x-tampiloka-outlet-id,x-tampiloka-service-id");
  const scoped = (actor, extra) => ({ ...authHeader(actor), origin, "sec-fetch-site": "cross-site",
    "x-tampiloka-outlet-id": scope.outletId, "x-tampiloka-service-id": scope.serviceId, ...extra });
  const upload = await call("?resource=evidence&outletId=garut", {
    method: "POST", headers: scoped(staff, { "content-type": "image/jpeg" }), body: jpeg,
  });
  assert.equal(upload.status, 201);
  const recorded = await call("", {
    method: "POST", headers: scoped(staff, { "content-type": "application/json" }),
    body: JSON.stringify({ action: "record", outletId: scope.outletId, kind: "IN", idempotencyKey: crypto.randomUUID(),
      evidenceKey: (await upload.json()).evidenceKey,
      location: { latitude: -6, longitude: 107, accuracyMeters: 5, capturedAt: new Date(Date.now() - 1_000).toISOString() } }),
  });
  assert.equal(recorded.status, 200);
  const reviewPath = "?resource=review&outletId=garut";
  assert.equal((await call(reviewPath, { headers: scoped(staff) })).status, 403);
  assert.equal((await call(reviewPath.replace("garut", "other"), { headers: scoped(owner) })).status, 403);
  const review = await call(reviewPath, { headers: scoped(owner) });
  assert.equal(review.status, 200);
  const row = (await review.json()).events[0];
  assert.deepEqual(row.location, { latitude: -6, longitude: 107, accuracyMeters: 5 });
  await preflight(call, row.evidence.readUrl, "GET", "authorization,x-tampiloka-outlet-id,x-tampiloka-service-id");
  const photo = await call(row.evidence.readUrl, { headers: scoped(owner) });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get("access-control-allow-origin"), origin);
  assert.match(photo.headers.get("cache-control"), /private, no-store/);
  assert.equal(photo.headers.get("content-type"), "image/jpeg");
  assert.ok((await photo.arrayBuffer()).byteLength > 0);
  const deniedProof = await call(row.evidence.readUrl, { headers: scoped(staff) });
  assert.ok([403, 404].includes(deniedProof.status), "Staff cannot read an owner’s proof");
  assert.notEqual(deniedProof.headers.get("content-type"), "image/jpeg");
  console.log("Matched Core/Cafe over HTTP: native PKCE; credentialless feedback and push; staff attendance; scoped owner review and JPEG evidence.");
} finally {
  await Promise.all([identityServer, cafeServer].filter(Boolean).map(server => new Promise(done => server.close(done))));
  sql.client.close();
  await postgres.close();
  await rm(directory, { recursive: true, force: true });
}

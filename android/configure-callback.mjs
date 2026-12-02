import { readFile, writeFile } from "node:fs/promises";

const manifestPath = new URL(
  "../native/android/app/src/main/AndroidManifest.xml",
  import.meta.url,
);
const snippetPath = new URL("./deep-link-manifest-snippet.xml", import.meta.url);
const manifest = await readFile(manifestPath, "utf8");
const snippet = (await readFile(snippetPath, "utf8"))
  .replace(/^<!--.*?-->\s*/s, "")
  .trim();

if (!manifest.includes('android:scheme="tampiloka"')) {
  const mainActivity = /(<activity\b[^>]*android:name="\.MainActivity"[^>]*>)/;
  if (!mainActivity.test(manifest)) throw new Error("Android MainActivity is missing.");
  await writeFile(manifestPath, manifest.replace(mainActivity, `$1\n            ${snippet}`));
}

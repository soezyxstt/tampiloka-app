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

const existingScheme = 'android:scheme="tampiloka"';
if (manifest.includes(existingScheme)) {
  const updated = manifest.replace(/<intent-filter\b[^>]*>[\s\S]*?<\/intent-filter>/g, (filter) =>
    filter.includes(existingScheme) ? snippet : filter,
  );
  if (updated !== manifest) await writeFile(manifestPath, updated);
} else {
  const mainActivity = /(<activity\b[^>]*android:name="\.MainActivity"[^>]*>)/;
  if (!mainActivity.test(manifest)) throw new Error("Android MainActivity is missing.");
  await writeFile(manifestPath, manifest.replace(mainActivity, `$1\n            ${snippet}`));
}

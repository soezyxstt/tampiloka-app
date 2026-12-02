import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";

const cafeRequire = createRequire(new URL("../../tampiloka-cafe/packages/cafe-core/package.json", import.meta.url));
const { chromium } = cafeRequire("playwright");
const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  browser = await chromium.launch({
    executablePath: process.env.CAFE_E2E_BROWSER,
    args: ["--no-sandbox", "--renderer-process-limit=1"],
  });
  const page = await browser.newPage({ viewport: { width: 450, height: 500 } });
  await page.goto(`http://127.0.0.1:${address.port}/`);
  const result = await page.evaluate(async () => {
    const { nativeBridge } = await import("/src/lib/bridge.ts");
    const append = document.body.append.bind(document.body);
    let view;
    const payload = {
      title: "<script>window.receiptEscaped=true</script>",
      outletName: "Gula Padi & Kopi",
      orderId: "receipt-fixture",
      lines: [{ label: "2x Es Kopi <panas>", amountIdr: 24000 }, { label: "Roti keju", amountIdr: 12000 }],
      totalIdr: 36000,
    };
    document.body.append = (...nodes) => {
      append(...nodes);
      const [iframe] = nodes;
      if (!(iframe instanceof HTMLIFrameElement)) return;
      iframe.contentWindow.print = () => {
        iframe.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;border:0;background:white;z-index:20;padding:20px";
        const target = iframe.contentDocument;
        view = {
          header: Array.from(target.querySelectorAll("h1,p"), node => node.textContent),
          rows: Array.from(target.querySelectorAll("tr"), row => Array.from(row.cells, cell => cell.textContent.replace(/\u00a0/g, " "))),
          containsScript: target.querySelector("script") !== null,
          lang: target.documentElement.lang,
        };
      };
    };
    await nativeBridge.printReceipt(payload);
    return view;
  });
  assert.deepEqual(result, {
    header: ["<script>window.receiptEscaped=true</script>", "Gula Padi & Kopi", "Pesanan receipt-fixture"],
    rows: [["2x Es Kopi <panas>", "Rp 24.000"], ["Roti keju", "Rp 12.000"], ["Total", "Rp 36.000"]],
    containsScript: false,
    lang: "id",
  });
  if (process.env.RECEIPT_SCREENSHOT) await page.screenshot({ path: process.env.RECEIPT_SCREENSHOT });
  await page.evaluate(() => document.querySelector('iframe[title="Pratinjau cetak struk"]').contentWindow.dispatchEvent(new Event("afterprint")));
  assert.equal(await page.locator('iframe[title="Pratinjau cetak struk"]').count(), 0);
  console.log("Browser receipt fields, literal HTML-looking text, total, and print cleanup passed.");
} finally {
  await browser?.close();
  await server.close();
}

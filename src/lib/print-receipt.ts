import type { ReceiptPrintRequest } from "./bridge";

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency", currency: "IDR", maximumFractionDigits: 0,
});

export function printBrowserReceipt(payload: ReceiptPrintRequest): void {
  const frame = document.createElement("iframe");
  frame.title = "Pratinjau cetak struk";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:1px;height:1px;left:-10000px;top:0;border:0";
  document.body.append(frame);

  let cleanup: number | undefined;
  try {
    const view = frame.contentWindow;
    const receipt = frame.contentDocument;
    if (!receipt || typeof view?.print !== "function") throw new Error("Pencetakan tidak tersedia.");
    receipt.documentElement.lang = "id";
    receipt.title = payload.title;
    const styles = receipt.createElement("style");
    styles.textContent = `
      @page { margin: 4mm; }
      body { margin: 0; font: 12px system-ui, sans-serif; color: #000; }
      main { width: 100%; max-width: 72mm; overflow-wrap: anywhere; }
      h1 { font-size: 16px; margin: 0 0 4px; }
      p { margin: 4px 0; }
      table { width: 100%; border-collapse: collapse; margin-top: 10px; }
      td, th { text-align: start; vertical-align: top; padding: 3px 0; }
      td:last-child { text-align: end; white-space: nowrap; padding-inline-start: 6px; }
      tfoot { border-top: 1px solid; font-weight: bold; }
    `;
    receipt.head.append(styles);

    function append(parent: HTMLElement, tag: string, value: string) {
      const element = receipt!.createElement(tag);
      element.textContent = value;
      parent.append(element);
      return element;
    }

    const main = append(receipt.body, "main", "");
    append(main, "h1", payload.title);
    append(main, "p", payload.outletName);
    append(main, "p", `Pesanan ${payload.orderId}`);
    const table = append(main, "table", "");
    const items = append(table, "tbody", "");
    for (const line of payload.lines) {
      const row = append(items, "tr", "");
      append(row, "td", line.label);
      append(row, "td", rupiah.format(line.amountIdr));
    }
    const total = append(append(table, "tfoot", ""), "tr", "");
    append(total, "th", "Total").setAttribute("scope", "row");
    append(total, "td", rupiah.format(payload.totalIdr));

    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      window.clearTimeout(cleanup);
      window.removeEventListener("focus", handleFocus);
      view.removeEventListener("afterprint", dispose);
      frame.remove();
    };
    const handleFocus = () => {
      window.setTimeout(dispose, 250);
    };

    cleanup = window.setTimeout(dispose, 120_000);
    view.addEventListener("afterprint", dispose, { once: true });
    window.addEventListener("focus", handleFocus, { once: true });
    view.print();
  } catch (error) {
    window.clearTimeout(cleanup);
    frame.remove();
    throw error;
  }
}

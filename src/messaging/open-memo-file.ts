import { browser } from "wxt/browser";
import { isCanvasUrl } from "./ready";

export function memoUrl(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (url.username || url.password) return;
    if (["http:", "https:", "mailto:"].includes(url.protocol)) return url;
    if (!/^file:\/\/\//i.test(value) || url.protocol !== "file:" || url.hostname || url.port) return;
    const path = decodeURIComponent(url.pathname);
    if (path.length > 1 && !path.startsWith("//") && !/[\\\u0000]/.test(path)) return url;
  } catch {
    // Invalid addresses are left as text.
  }
}

export async function openMemoFile(
  href: unknown,
  sender: { id?: string | undefined; url?: string | undefined; tab?: { id?: number | undefined; windowId?: number | undefined } | undefined },
) {
  if (sender.id !== browser.runtime.id || !sender.url || !isCanvasUrl(sender.url) || sender.tab?.id === undefined ||
      typeof href !== "string" || href.length > 8_192) return "failed";
  const url = memoUrl(href);
  if (url?.protocol !== "file:") return "failed";
  try {
    if (!await browser.extension.isAllowedFileSchemeAccess()) return "permission";
    await browser.tabs.create({ url: url.href, windowId: sender.tab.windowId });
    return "opened";
  } catch {
    return "failed";
  }
}

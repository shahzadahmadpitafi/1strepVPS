/**
 * Meta (Facebook / Instagram) Pixel, only for visitors who accepted MARKETING cookies in the cookie banner.
 * The Pixel ID is not in the code: the server returns it from /api/public/meta-pixel (env META_PIXEL_ID). With no ID set,
 * every function here does nothing. Staff pages (admin, tills, reseller areas) are never tracked.
 * Events: PageView, ViewContent (product page), AddToCart, InitiateCheckout, Purchase (with value, GBP).
 */
const CONSENT_KEY = "cookie_consent_1strep";
const SKIP_PREFIXES = ["/admin", "/epos", "/eops", "/store", "/reseller", "/pos", "/vendor"];
let pixelId: string | null = null;
let loaded = false;
let readyPromise: Promise<void> | null = null;

const consented = () => { try { return !!JSON.parse(localStorage.getItem(CONSENT_KEY) || "null")?.preferences?.marketing; } catch { return false; } };
const skipPath = () => SKIP_PREFIXES.some((p) => window.location.pathname === p || window.location.pathname.startsWith(p + "/"));

function loadPixel() {
  if (loaded || !pixelId) return;
  loaded = true;
  const w = window as any;
  if (w.fbq) return;
  const n: any = (w.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); });
  if (!w._fbq) w._fbq = n;
  n.push = n; n.loaded = true; n.version = "2.0"; n.queue = [];
  const s = document.createElement("script"); s.async = true; s.src = "https://connect.facebook.net/en_US/fbevents.js";
  document.head.appendChild(s);
  w.fbq("init", pixelId);
}

export function initMetaPixel(): Promise<void> {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    try {
      const r = await fetch("/api/public/meta-pixel");
      const j = r.ok ? await r.json() : null;
      pixelId = j?.id && /^\d{8,20}$/.test(String(j.id)) ? String(j.id) : null;
    } catch { pixelId = null; }
    if (!pixelId) return;
    if (consented()) loadPixel();
    window.addEventListener("cookieConsentChanged", (e: any) => {
      if (e?.detail?.marketing) { const first = !loaded; loadPixel(); if (first && !skipPath() && (window as any).fbq) (window as any).fbq("track", "PageView"); } // count the page they are on when they accept
      else if (loaded && (window as any).fbq) (window as any).fbq("consent", "revoke");
    });
  })();
  return readyPromise;
}

function track(event: string, data?: Record<string, any>, eventId?: string) {
  initMetaPixel().then(() => {
    if (!pixelId || skipPath() || !consented()) return;
    loadPixel();
    const fbq = (window as any).fbq;
    if (!fbq) return;
    if (event === "PageView") fbq("track", "PageView");
    else fbq("track", event, data || {}, eventId ? { eventID: eventId } : undefined);
  });
}

export type PixelItem = { id: string; name?: string; price?: number; quantity?: number };
const ids = (items: PixelItem[]) => items.map((i) => i.id);

export const trackPageView = () => track("PageView");
export const trackViewContent = (item: PixelItem) => track("ViewContent", { content_type: "product", content_ids: [item.id], content_name: item.name, value: item.price, currency: "GBP" });
export const trackAddToCart = (item: PixelItem) => track("AddToCart", { content_type: "product", content_ids: [item.id], content_name: item.name, value: (item.price || 0) * (item.quantity || 1), currency: "GBP" });
export const trackInitiateCheckout = (items: PixelItem[], value: number) => track("InitiateCheckout", { content_type: "product", content_ids: ids(items), num_items: items.reduce((n, i) => n + (i.quantity || 1), 0), value, currency: "GBP" });
export function trackPurchase(orderNumber: string, items: PixelItem[], value: number) {
  try { const k = `mp_purchase_${orderNumber}`; if (sessionStorage.getItem(k)) return; sessionStorage.setItem(k, "1"); } catch { /* ignore */ }
  track("Purchase", { content_type: "product", content_ids: ids(items), num_items: items.reduce((n, i) => n + (i.quantity || 1), 0), value, currency: "GBP" }, `order_${orderNumber}`);
}

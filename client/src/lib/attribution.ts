/**
 * Remembers which campaign link a visitor arrived on (utm_source etc.), so the order can be tied to it.
 * Only stored when the visitor has accepted analytics cookies in the cookie banner; until they choose, it is held in memory
 * only and is dropped if they reject. See server/orderAttribution.ts.
 */
interface Attr { s: string; m: string; c: string; x: string }
const CONSENT_KEY = "cookie_consent_1strep";
// Coming back from paying is not a new visit: without this, "checkout.square.site" overwrote the ad that brought the buyer.
const PAYMENT_HOSTS = /(^|\.)(square\.site|squareup\.com|square\.link|paypal\.com|stripe\.com|klarna\.com|clearpay\.co\.uk)$/;
let pending: Attr | null = null;

function analyticsAllowed(): boolean {
  try { return !!JSON.parse(localStorage.getItem(CONSENT_KEY) || "null")?.preferences?.analytics; } catch { return false; }
}
function readCampaign(): Attr | null {
  try {
    const p = new URLSearchParams(window.location.search);
    let s = p.get("utm_source") || "", m = p.get("utm_medium") || "", c = p.get("utm_campaign") || "", x = p.get("utm_content") || "";
    if (!s) {
      if (p.get("fbclid")) { s = "facebook"; m = m || "paid_social"; }
      else if (p.get("gclid")) { s = "google"; m = m || "cpc"; }
      else if (p.get("ttclid")) { s = "tiktok"; m = m || "paid_social"; }
      else if (p.get("ref")) { s = "referral_code"; m = "referral"; x = x || p.get("ref") || ""; }
    }
    if (!s && document.referrer) {
      const host = new URL(document.referrer).hostname.replace(/^www\./, "");
      if (host && !PAYMENT_HOSTS.test(host) && !host.endsWith("1strep.com") && host !== window.location.hostname) { s = host; m = "referral"; }
    }
    return s ? { s: s.slice(0, 60), m: m.slice(0, 60), c: c.slice(0, 60), x: x.slice(0, 60) } : null;
  } catch { return null; }
}
function store(a: Attr) {
  try { document.cookie = `onr_attr=${encodeURIComponent(JSON.stringify(a))}; max-age=${30 * 86400}; path=/; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`; } catch { /* ignore */ }
}

export function initAttribution() {
  try {
    pending = readCampaign();
    if (pending && analyticsAllowed()) { store(pending); pending = null; }
    window.addEventListener("cookieConsentChanged", (e: any) => {
      if (e?.detail?.analytics && pending) { store(pending); pending = null; }
      if (e?.detail && !e.detail.analytics) { pending = null; document.cookie = "onr_attr=; max-age=0; path=/"; }
    });
  } catch { /* tracking must never break the site */ }
}

/**
 * One-click PayPal payouts for influencer cash-outs (PayPal Payouts API).
 *
 * Safety rules (this moves real money):
 *  - Only an admin can trigger it, one cash-out at a time, and the cash-out is claimed atomically first (requested -> processing),
 *    so a double click can never send two payments.
 *  - Every attempt uses its own PayPal-Request-Id / sender_batch_id (1strep-cashout-<id>-<attempt>), so PayPal itself also refuses a duplicate.
 *  - If PayPal clearly refuses (bad email, no funds, no permission) nothing moved: the cash-out goes to "failed" and can be retried.
 *  - If we cannot tell (timeout, 5xx), it stays "processing" and an admin must check PayPal before anything else happens.
 *  - PAYPAL_API_BASE can point at a fake server for tests. It defaults to the live PayPal API.
 */
const base = () => (process.env.PAYPAL_API_BASE || "https://api-m.paypal.com").replace(/\/$/, "");

export const payoutsConfigured = () => !!(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET);

let cached: { token: string; until: number } | null = null;
async function getToken(): Promise<string> {
  if (cached && cached.until > Date.now() + 30000) return cached.token;
  const auth = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`).toString("base64");
  const r = await fetch(base() + "/v1/oauth2/token", { method: "POST", headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials", signal: AbortSignal.timeout(20000) });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Object.assign(new Error(j.error_description || `PayPal login failed (${r.status})`), { rejected: true, status: r.status });
  cached = { token: j.access_token, until: Date.now() + (Number(j.expires_in) || 300) * 1000 };
  return cached.token;
}

export type SendResult = { ok: true; batchId: string; batchStatus: string } | { ok: false; kind: "rejected" | "unknown"; message: string; code?: string };

const friendly = (j: any, status: number): string => {
  const d = j?.details?.[0]?.issue || j?.details?.[0]?.description;
  const code = String(j?.name || "");
  if (/INSUFFICIENT_FUNDS/i.test(JSON.stringify(j))) return "The PayPal account does not have enough money to pay this. Top it up and try again.";
  if (/RECEIVER_UNREGISTERED|INVALID_EMAIL|MALFORMED_REQUEST_JSON|RECEIVER/i.test(JSON.stringify(j))) return "PayPal could not use that email address. Check it with the influencer.";
  if (status === 401 || status === 403 || /AUTHORIZATION|PERMISSION/i.test(code)) return "PayPal says this account is not allowed to send payouts. Payouts may need switching on in the PayPal business account.";
  return [j?.message, d].filter(Boolean).join(": ") || `PayPal refused the payment (${status})`;
};

export async function sendPayout(p: { payoutId: number; attempt: number; email: string; amount: number; note: string }): Promise<SendResult> {
  if (!payoutsConfigured()) return { ok: false, kind: "rejected", message: "PayPal is not connected on the server" };
  let token: string;
  try { token = await getToken(); } catch (e: any) { return e?.rejected ? { ok: false, kind: "rejected", message: "Could not log in to PayPal: " + e.message } : { ok: false, kind: "unknown", message: "Could not reach PayPal to log in" }; }
  const id = `1strep-cashout-${p.payoutId}-${p.attempt}`;
  let res: Response;
  try {
    res = await fetch(base() + "/v1/payments/payouts", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "PayPal-Request-Id": id },
      body: JSON.stringify({
        sender_batch_header: { sender_batch_id: id, email_subject: "Your 1stRep influencer payout", email_message: "Thank you for being part of Team 1stRep. Here is your cash-out." },
        items: [{ recipient_type: "EMAIL", receiver: p.email, amount: { value: p.amount.toFixed(2), currency: "GBP" }, note: p.note.slice(0, 160), sender_item_id: `cashout-${p.payoutId}` }],
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (e: any) { return { ok: false, kind: "unknown", message: "No answer from PayPal (" + (e?.name === "TimeoutError" ? "timed out" : e?.message || "network error") + "). Check PayPal before trying again." }; }
  const j: any = await res.json().catch(() => ({}));
  if (res.status === 201 || res.status === 200) {
    const batchId = j?.batch_header?.payout_batch_id;
    if (!batchId) return { ok: false, kind: "unknown", message: "PayPal accepted the request but gave no reference. Check PayPal before trying again." };
    return { ok: true, batchId, batchStatus: String(j?.batch_header?.batch_status || "PENDING") };
  }
  if (res.status >= 500 || res.status === 429) return { ok: false, kind: "unknown", message: `PayPal had a problem (${res.status}). Check PayPal before trying again.` };
  return { ok: false, kind: "rejected", message: friendly(j, res.status), code: j?.name };
}

export type BatchState = { state: "paid" | "processing" | "failed" | "unknown"; message: string; transactionId?: string };

/** What happened to a payout PayPal accepted earlier. */
export async function checkBatch(batchId: string): Promise<BatchState> {
  if (!payoutsConfigured()) return { state: "unknown", message: "PayPal is not connected" };
  try {
    const token = await getToken();
    const r = await fetch(`${base()}/v1/payments/payouts/${encodeURIComponent(batchId)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) return { state: "unknown", message: `PayPal answered ${r.status}` };
    const item = j?.items?.[0];
    const ts = String(item?.transaction_status || "").toUpperCase();
    const bs = String(j?.batch_header?.batch_status || "").toUpperCase();
    if (ts === "SUCCESS") return { state: "paid", message: "PayPal says it has been paid", transactionId: item?.transaction_id || item?.payout_item_id };
    if (["FAILED", "BLOCKED", "RETURNED", "REFUNDED", "REVERSED"].includes(ts) || ["DENIED", "CANCELED"].includes(bs)) {
      const why = item?.errors?.message || item?.errors?.name || ts || bs;
      return { state: "failed", message: `PayPal did not complete it: ${String(why).replace(/_/g, " ").toLowerCase()}` };
    }
    if (ts === "UNCLAIMED") return { state: "processing", message: "Sent. The email has no PayPal account yet, so it is waiting to be claimed (PayPal returns it after 30 days)" };
    if (ts === "ONHOLD") return { state: "processing", message: "PayPal is holding the payment for review" };
    return { state: "processing", message: "PayPal is still processing it" };
  } catch (e: any) { return { state: "unknown", message: "Could not reach PayPal: " + (e?.message || e) }; }
}

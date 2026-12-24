import { useQuery } from "@tanstack/react-query";

/**
 * Spend-more-save-more offer ("Double Knockout"). It only shows while the server says an offer is running
 * (server/doubleKnockout.ts), so nothing has to be switched by hand. The discount itself is worked out by the server.
 */
export interface SpendTier { spend: number; pct: number }
export interface SpendOffer { active: boolean; name?: string; endsAt?: string; tiers?: SpendTier[] }
interface Quote {
  active: boolean; applies?: boolean; tiers?: SpendTier[];
  qualifyingSpend?: number; fullPriceValue?: number; tierPct?: number; discount?: number;
  next?: { spend: number; pct: number; remaining: number } | null;
}
type BasketItem = { productId: string; quantity: number; size?: string | null; color?: string | null; storefrontSlug?: string; resellerId?: string };

export const KNOCKOUT_CODE = "DOUBLEKNOCKOUT";

export function useSpendOffer() {
  const { data } = useQuery<SpendOffer>({ queryKey: ["/api/spend-offer"], refetchInterval: 60_000, staleTime: 30_000 });
  return data;
}

export function useSpendQuote(items: BasketItem[]) {
  const sig = items.map((i) => `${i.productId}|${i.size ?? ""}|${i.color ?? ""}|${i.quantity}|${i.storefrontSlug ?? ""}|${i.resellerId ?? ""}`).join(",");
  const { data } = useQuery<Quote>({
    queryKey: ["/api/spend-offer/quote", sig],
    enabled: items.length > 0,
    staleTime: 15_000,
    queryFn: async () => {
      const r = await fetch("/api/spend-offer/quote", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cartItems: items.map((i) => ({ productId: i.productId, quantity: i.quantity, size: i.size ?? null, color: i.color ?? null, storefrontSlug: i.storefrontSlug ?? null, resellerId: i.resellerId ?? null })) }),
      });
      return r.ok ? r.json() : { active: false };
    },
  });
  return data;
}

/** One short line in the basket: what the customer has unlocked and what the next step is. */
export function SpendOfferNudge({ items }: { items: BasketItem[] }) {
  const q = useSpendQuote(items);
  if (!q?.active || q.applies === false || !q.tiers?.length) return null;
  const unlocked = (q.discount ?? 0) > 0;
  const next = q.next;
  return (
    <div className="rounded-md border border-red-600/40 bg-red-600/5 px-3 py-2 text-xs" data-testid="spend-offer-nudge">
      <div className="font-semibold text-red-600 dark:text-red-400">🥊 Double Knockout</div>
      {unlocked ? (
        <div className="mt-0.5">
          You have unlocked <span className="font-semibold">{q.tierPct}% off</span> your full-price items (saving £{(q.discount ?? 0).toFixed(2)}, applied at checkout).
          {next ? <> Spend £{next.remaining.toFixed(2)} more for {next.pct}% off.</> : <> That is the biggest saving.</>}
        </div>
      ) : next ? (
        <div className="mt-0.5">
          Spend <span className="font-semibold">£{next.remaining.toFixed(2)} more</span> to unlock {next.pct}% off full-price items. Sale items count towards your spend.
        </div>
      ) : (
        <div className="mt-0.5">The extra saving applies to full-price items. Sale items count towards your spend.</div>
      )}
    </div>
  );
}

function fmtEnd(iso?: string) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Europe/London" }); } catch { return ""; }
}

/** The big banner (home page and shop page) while the offer is running. */
export function DoubleKnockoutBanner({ offer, salePct, compact = false }: { offer: SpendOffer; salePct: number; compact?: boolean }) {
  const tiers = offer.tiers || [];
  const top = tiers.length ? Math.max(...tiers.map((t) => t.pct)) : 0;
  // the last second of the offer is 23:59:59 on the last day, so show the day before the midnight end
  const lastDay = offer.endsAt ? fmtEnd(new Date(new Date(offer.endsAt).getTime() - 1000).toISOString()) : "";
  return (
    <section className="w-full bg-black text-white" aria-label="The Double Knockout sale" data-testid="sale-banner">
      <div className={`mx-auto max-w-6xl px-4 text-center ${compact ? "py-8 md:py-10" : "py-12 md:py-20"}`}>
        <div className="text-xs md:text-sm tracking-[0.35em] text-red-500 font-semibold">🥊 BOXING DAY SALE</div>
        <h2 className="mt-2 text-4xl md:text-6xl font-black tracking-tight">THE DOUBLE KNOCKOUT</h2>
        <p className="mt-2 text-sm md:text-base text-white/70">Two ways to save{lastDay ? `. Ends ${lastDay}` : ""}. Online only.</p>

        <div className={`mt-7 grid gap-4 ${salePct > 0 ? "md:grid-cols-2" : "max-w-xl mx-auto"} text-left`}>
          {salePct > 0 && (
            <div className="rounded-lg border border-white/15 bg-white/5 p-5">
              <div className="text-xs tracking-widest text-red-500 font-semibold">KNOCKOUT 1</div>
              <div className="mt-1 text-3xl md:text-4xl font-black">UP TO {Math.round(salePct)}% OFF</div>
              <p className="mt-1 text-sm text-white/70">Selected lines across our men's and women's collections.</p>
            </div>
          )}
          <div className="rounded-lg border border-white/15 bg-white/5 p-5">
            <div className="text-xs tracking-widest text-red-500 font-semibold">{salePct > 0 ? "KNOCKOUT 2" : "SPEND MORE, SAVE MORE"}</div>
            <div className="mt-1 text-3xl md:text-4xl font-black">UP TO {top}% OFF MORE</div>
            <p className="mt-1 text-sm text-white/70">Unlock a discount on all your full-price items.</p>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              {tiers.map((t) => (
                <div key={t.spend} className="rounded-md bg-white text-black py-2">
                  <div className="text-[11px] font-semibold tracking-wide">SPEND £{t.spend}+</div>
                  <div className="text-lg font-black">{t.pct}% OFF</div>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-white/60">Sale items count towards your spend.</p>
          </div>
        </div>

        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <a href="/shop-clean" className="rounded-md bg-red-600 px-6 py-3 text-sm font-bold tracking-wide text-white hover:bg-red-700" data-testid="button-shop-sale">SHOP THE SALE</a>
          <a href="/shop-clean" className="rounded-md border border-white/40 px-6 py-3 text-sm font-bold tracking-wide text-white hover:bg-white/10">SHOP ALL PRODUCTS</a>
        </div>
        <p className="mt-4 text-[11px] text-white/50">No codes needed. Discounts are applied automatically at checkout. The extra saving applies to full-price items only and cannot be combined with other discount codes. Online only. Retail network purchases excluded. T&amp;Cs apply.</p>
      </div>
    </section>
  );
}

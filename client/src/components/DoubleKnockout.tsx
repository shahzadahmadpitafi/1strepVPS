import { useQuery } from "@tanstack/react-query";

/**
 * Spend-more-save-more offer ("Double Knockout"). It only shows while the server says an offer is running
 * (server/doubleKnockout.ts), so nothing has to be switched by hand. The discount itself is worked out by the server.
 *
 * Preview (design check before the offer is switched on): open  https://1strep.com/?knockoutPreview=1  in your browser.
 * Turn it off again with  https://1strep.com/?knockoutPreview=0 . It only changes what THIS browser shows (the banner and a red
 * "preview only" strip); no discount is ever applied by it.
 */
export interface SpendTier { spend: number; pct: number }
export interface SpendOffer { active: boolean; name?: string; startsAt?: string; endsAt?: string; tiers?: SpendTier[]; preview?: boolean }
interface Quote {
  active: boolean; applies?: boolean; tiers?: SpendTier[];
  qualifyingSpend?: number; fullPriceValue?: number; tierPct?: number; discount?: number;
  next?: { spend: number; pct: number; remaining: number } | null;
}
type BasketItem = { productId: string; quantity: number; size?: string | null; color?: string | null; storefrontSlug?: string; resellerId?: string };

export const KNOCKOUT_CODE = "DOUBLEKNOCKOUT";
const GOLD = "#d4a62a";
const ANTON = "'Anton', 'Impact', 'Arial Narrow', sans-serif";
const HEX = "polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)";

export function useSpendOffer(): SpendOffer | undefined {
  const { data } = useQuery<SpendOffer>({ queryKey: ["/api/spend-offer"], refetchInterval: 60_000, staleTime: 30_000 });
  let preview = false;
  try {
    if (typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search).get("knockoutPreview");
      if (q === "1") window.localStorage.setItem("knockoutPreview", "1");
      if (q === "0") window.localStorage.removeItem("knockoutPreview");
      preview = window.localStorage.getItem("knockoutPreview") === "1";
    }
  } catch { /* ignore */ }
  if (!data?.active && preview) {
    return { active: true, preview: true, name: "Preview", startsAt: "2026-12-26T00:00:00Z", endsAt: "2027-01-01T00:00:00Z", tiers: [{ spend: 50, pct: 15 }, { spend: 100, pct: 20 }, { spend: 150, pct: 25 }] };
  }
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

/** The basket message: a progress bar along the three tiers, what is unlocked, and what the next step is. */
export function SpendOfferNudge({ items }: { items: BasketItem[] }) {
  const q = useSpendQuote(items);
  if (!q?.active || q.applies === false || !q.tiers?.length) return null;
  const tiers = [...q.tiers].sort((a, b) => a.spend - b.spend);
  const top = tiers[tiers.length - 1].spend;
  const spend = q.qualifyingSpend ?? 0;
  const fill = Math.min(100, (spend / top) * 100);
  const unlocked = (q.discount ?? 0) > 0;
  const next = q.next;
  return (
    <div className="rounded-lg bg-black p-3.5 text-white" data-testid="spend-offer-nudge" style={{ border: `1px solid ${GOLD}66` }}>
      <div className="flex items-center justify-between">
        <span className="text-base leading-none tracking-wide" style={{ fontFamily: ANTON, color: GOLD }}>THE DOUBLE KNOCKOUT</span>
        {unlocked && <span className="rounded-sm px-1.5 py-0.5 text-[11px] font-bold text-black" style={{ background: GOLD }}>{q.tierPct}% OFF UNLOCKED</span>}
      </div>
      <p className="mt-2 text-xs leading-snug text-white/85">
        {unlocked ? (
          <>You are saving <span className="font-bold text-white">£{(q.discount ?? 0).toFixed(2)}</span> on your full-price items, applied automatically at checkout.
            {next ? <> Spend <span className="font-bold text-white">£{next.remaining.toFixed(2)} more</span> to get {next.pct}% off.</> : <> That is the biggest saving.</>}</>
        ) : next ? (
          <>Spend <span className="font-bold text-white">£{next.remaining.toFixed(2)} more</span> to unlock {next.pct}% off your full-price items. Sale items count towards your spend.</>
        ) : (
          <>The extra saving applies to full-price items. Sale items count towards your spend.</>
        )}
      </p>
      <div className="relative mt-3 mb-5">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
          <div className="h-full rounded-full transition-all duration-500" style={{ width: `${fill}%`, background: GOLD }} />
        </div>
        {tiers.map((t) => {
          const left = (t.spend / top) * 100;
          const reached = spend >= t.spend;
          return (
            <div key={t.spend} className="absolute top-0 -translate-x-1/2 text-center" style={{ left: `${left}%`, marginLeft: left >= 100 ? "-0.5rem" : 0 }}>
              <div className="mx-auto h-1.5 w-0.5" style={{ background: reached ? "#000" : "#ffffff55" }} />
              <div className="mt-1.5 whitespace-nowrap text-[10px] font-semibold leading-tight" style={{ color: reached ? GOLD : "#ffffffaa" }}>
                £{t.spend}<br />{t.pct}% off
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ukDay(iso?: string, shift = 0) {
  if (!iso) return null;
  const d = new Date(new Date(iso).getTime() + shift);
  const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "Europe/London" }).formatToParts(d);
  return { day: parts.find((p) => p.type === "day")!.value, month: parts.find((p) => p.type === "month")!.value.toUpperCase() };
}
/** "26–31 DECEMBER" (or "30 DECEMBER – 2 JANUARY"). The end time is midnight after the last day, so step back one second. */
function dateRange(offer: SpendOffer) {
  const a = ukDay(offer.startsAt), b = ukDay(offer.endsAt, -1000);
  if (!a || !b) return "";
  return a.month === b.month ? `${a.day}–${b.day} ${b.month}` : `${a.day} ${a.month} – ${b.day} ${b.month}`;
}

function Hex({ src, alt, className = "", style }: { src: string; alt: string; className?: string; style?: React.CSSProperties }) {
  return (
    <div className={`absolute ${className}`} style={{ clipPath: HEX, background: GOLD, ...style }}>
      <div className="absolute" style={{ inset: 3, clipPath: HEX, background: "#e8e8e8" }}>
        <img src={src} alt={alt} loading="eager" className="h-full w-full object-cover" />
      </div>
    </div>
  );
}

/** The big banner (home page and shop page) while the offer is running. Brand look: black, gold, Anton, hexagon photos. */
export function DoubleKnockoutBanner({ offer, salePct, compact = false }: { offer: SpendOffer; salePct: number; compact?: boolean }) {
  const tiers = [...(offer.tiers || [])].sort((a, b) => a.spend - b.spend);
  const top = tiers.length ? Math.max(...tiers.map((t) => t.pct)) : 0;
  const range = dateRange(offer);
  const pad = compact ? "py-8 md:py-10" : "py-10 md:py-16";
  return (
    <section className="relative w-full overflow-hidden bg-[#0a0a0a] text-white" aria-label="The Double Knockout Boxing Day sale" data-testid="sale-banner">
      {/* faint hexagon pattern, from the 1stRep logo */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.06]" aria-hidden="true">
        <defs>
          <pattern id="dk-hex" width="56" height="97" patternUnits="userSpaceOnUse" patternTransform="scale(1.1)">
            <path d="M28 2 L54 17 L54 47 L28 62 L2 47 L2 17 Z" fill="none" stroke="#fff" strokeWidth="1" />
            <path d="M28 64 L54 79 L54 109 M28 64 L2 79 L2 109" fill="none" stroke="#fff" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#dk-hex)" />
      </svg>
      {offer.preview && <div className="relative z-10 bg-red-700 py-1 text-center text-xs font-bold tracking-widest">PREVIEW ONLY. NOT LIVE. NOBODY ELSE CAN SEE THIS.</div>}

      <div className={`relative mx-auto grid max-w-7xl items-center gap-6 px-5 md:grid-cols-[1.3fr_0.7fr] md:gap-8 ${pad}`}>
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-bold tracking-[0.22em] md:text-sm" style={{ color: GOLD }}>
            <span>BOXING DAY SALE</span>
            {range && <><span className="text-white/30">|</span><span>{range}</span></>}
            <span className="text-white/30">|</span><span>ONLINE ONLY</span>
          </div>
          <h2 className="mt-3 leading-[0.88]" style={{ fontFamily: ANTON, letterSpacing: "0.01em" }}>
            <span className="block text-[3.4rem] sm:text-7xl md:text-[6.2rem]">THE DOUBLE</span>
            <span className="block text-[3.4rem] sm:text-7xl md:text-[6.2rem]" style={{ color: GOLD }}>KNOCKOUT</span>
          </h2>
          <p className="mt-3 text-sm text-white/75 md:text-base">Two ways to save, in one big sale.</p>

          {/* photos on small screens */}
          <div className="relative mx-auto mt-5 h-44 w-full max-w-xs md:hidden" aria-hidden="true">
            <Hex src="/sale/knockout-duo.jpg" alt="" className="left-0 top-0 h-44 w-[11.4rem]" />
            <Hex src="/sale/knockout-train.jpg" alt="" className="right-0 top-6 h-36 w-[9.4rem]" />
          </div>

          <div className={`mt-6 grid gap-3 ${salePct > 0 ? "sm:grid-cols-2" : ""}`}>
            {salePct > 0 && (
              <div className="rounded-md border border-white/15 bg-white/[0.04] p-4">
                <div className="text-[11px] font-bold tracking-[0.2em]" style={{ color: GOLD }}>KNOCKOUT 1</div>
                <div className="mt-1 text-4xl leading-[0.95] md:text-[2.6rem]" style={{ fontFamily: ANTON }}>UP TO {Math.round(salePct)}% OFF</div>
                <p className="mt-2 text-xs text-white/70 md:text-sm">Selected lines across our men's and women's collections.</p>
              </div>
            )}
            <div className="rounded-md border border-white/15 bg-white/[0.04] p-4">
              <div className="text-[11px] font-bold tracking-[0.2em]" style={{ color: GOLD }}>{salePct > 0 ? "KNOCKOUT 2" : `UP TO ${top}% OFF EVERYTHING ELSE`}</div>
              <div className="mt-1 text-4xl leading-[0.95] md:text-[2.6rem]" style={{ fontFamily: ANTON }}>SPEND MORE.<br />SAVE MORE.</div>
              <p className="mt-2 text-xs text-white/70 md:text-sm">Unlock up to {top}% off all your full-price items.</p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                {tiers.map((t) => (
                  <div key={t.spend} className="rounded-sm py-2 text-center text-black" style={{ background: GOLD }}>
                    <div className="text-[10px] font-bold tracking-wider md:text-[11px]">SPEND £{t.spend}+</div>
                    <div className="text-[2rem] leading-none md:text-4xl" style={{ fontFamily: ANTON }}>{t.pct}%</div>
                    <div className="text-[10px] font-bold tracking-[0.25em]">OFF</div>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-white/60">Your sale items count towards your spend.</p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <a href="/shop-clean" className="rounded-sm px-7 py-3.5 text-base tracking-wider text-black hover:brightness-110" style={{ background: GOLD, fontFamily: ANTON }} data-testid="button-shop-sale">SHOP THE SALE</a>
            <a href="/shop-clean" className="rounded-sm border border-white/50 px-7 py-3.5 text-base tracking-wider text-white hover:bg-white/10" style={{ fontFamily: ANTON }}>SHOP ALL PRODUCTS</a>
          </div>
          <p className="mt-4 max-w-2xl text-[11px] leading-snug text-white/45">No codes needed. Discounts are applied automatically at checkout. The extra saving applies to full-price items only and cannot be combined with other discount codes. Online only. Retail network purchases excluded. T&amp;Cs apply.</p>
        </div>

        {/* photos on large screens */}
        <div className="relative hidden h-[28rem] md:block lg:h-[32rem]" aria-hidden="true">
          <Hex src="/sale/knockout-duo.jpg" alt="" className="left-0 top-0 aspect-[0.866/1] w-[78%]" style={{ height: "auto" }} />
          <Hex src="/sale/knockout-train.jpg" alt="" className="bottom-0 right-0 aspect-[0.866/1] w-[52%]" style={{ height: "auto" }} />
        </div>
      </div>
    </section>
  );
}

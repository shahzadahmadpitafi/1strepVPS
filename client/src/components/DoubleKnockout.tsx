import { useEffect, useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";

/**
 * Spend-more-save-more offer (the Boxing Day sale; internal name "Double Knockout"). It only shows while the server says an offer is running
 * (server/doubleKnockout.ts), or about to start (a "starts at midnight" countdown). The discount itself is worked out by the server.
 *
 * Preview (design check): open  https://1strep.com/?knockoutPreview=1  in your browser (turn off with ?knockoutPreview=0).
 * It only changes what THIS browser shows (the banner and a "preview only" strip); no discount is ever applied by it.
 */
export interface SpendTier { spend: number; pct: number }
export interface SpendOffer { active: boolean; upcoming?: boolean; name?: string; startsAt?: string; endsAt?: string; tiers?: SpendTier[]; preview?: boolean }
interface Quote {
  active: boolean; applies?: boolean; tiers?: SpendTier[];
  qualifyingSpend?: number; fullPriceValue?: number; tierPct?: number; discount?: number;
  next?: { spend: number; pct: number; remaining: number } | null;
}
type BasketItem = { productId: string; quantity: number; size?: string | null; color?: string | null; storefrontSlug?: string; resellerId?: string };

export const KNOCKOUT_CODE = "DOUBLEKNOCKOUT";
// 1stRep brand: black and white only; Anton for headlines, Inter for everything else. (GOLD* names kept to limit the change; they are white now.)
const BLACK = "#0a0a0a", OFFWHITE = "#f0eeeb", GOLD = "#ffffff", GOLD_L = "#ffffff", GOLD_D = "#bdbdbd";
const ANTON = "'Anton', 'Impact', 'Arial Narrow', sans-serif";
const BOX_NAMES = ["SMALL BOX", "MEDIUM BOX", "BIG BOX"];
export const SALE_NAME = "BOXING DAY SALE";

// The last answer from the server is remembered in this browser, so on a repeat visit the banner is there on the very first
// paint (no flash of the old homepage banner). It is always re-checked with the server straight away.
const OFFER_CACHE_KEY = "dk_offer_v1";
function readOfferCache(): { data: SpendOffer; at: number } | undefined {
  try {
    if (typeof window === "undefined") return undefined;
    const j = JSON.parse(window.localStorage.getItem(OFFER_CACHE_KEY) || "null");
    if (!j?.data || typeof j.at !== "number" || Date.now() - j.at > 6 * 3600 * 1000) return undefined;
    return j;
  } catch { return undefined; }
}
/** Poll quickly around the start and end moments so the page flips by itself within a few seconds of midnight. */
function offerRefetchMs(d?: SpendOffer): number {
  const now = Date.now();
  const near = (iso?: string) => !!iso && Math.abs(new Date(iso).getTime() - now) < 150_000;
  return near(d?.startsAt) || near(d?.endsAt) ? 4_000 : 60_000;
}
function useSpendOfferQuery() {
  const cached = useMemo(readOfferCache, []);
  const q = useQuery<SpendOffer>({
    queryKey: ["/api/spend-offer"], staleTime: 20_000,
    initialData: cached?.data, initialDataUpdatedAt: cached?.at,
    refetchInterval: (query: any) => offerRefetchMs(query?.state?.data),
  });
  useEffect(() => {
    if (q.data && q.isFetched) { try { window.localStorage.setItem(OFFER_CACHE_KEY, JSON.stringify({ data: q.data, at: Date.now() })); } catch { /* ignore */ } }
  }, [q.data, q.isFetched]);
  return q;
}
/** True until the very first answer has arrived (only when nothing is remembered). */
export function useSpendOfferLoading() { return useSpendOfferQuery().isLoading; }
export function useSpendOffer(): SpendOffer | undefined {
  const { data } = useSpendOfferQuery();
  let preview = false;
  try {
    if (typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search).get("knockoutPreview");
      if (q === "1") window.localStorage.setItem("knockoutPreview", "1");
      if (q === "0") window.localStorage.removeItem("knockoutPreview");
      preview = window.localStorage.getItem("knockoutPreview") === "1";
    }
  } catch { /* ignore */ }
  if (!data?.active && !data?.upcoming && preview) {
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

/** How much the Boxing Day sale takes off this basket right now (0 when the offer is off or nothing qualifies). The server prices it. */
export function useSpendSaving(items: BasketItem[]): number {
  const q = useSpendQuote(items);
  return q?.active && q.applies !== false ? Math.max(0, q.discount ?? 0) : 0;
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
    <div className="rounded-lg p-3.5 text-white" data-testid="spend-offer-nudge" style={{ border: `1px solid ${GOLD}`, background: BLACK }}>
      <div className="flex items-center justify-between">
        <span className="text-base leading-none tracking-wide" style={{ fontFamily: ANTON, color: GOLD }}>{SALE_NAME}</span>
        {unlocked && <span className="rounded-sm px-1.5 py-0.5 text-[11px] font-bold text-black" style={{ background: GOLD }}>{q.tierPct}% OFF UNLOCKED</span>}
      </div>
      <p className="mt-2 text-xs leading-snug text-white/90">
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
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
          <div className="h-full rounded-full transition-all duration-500" style={{ width: `${fill}%`, background: GOLD }} />
        </div>
        {tiers.map((t) => {
          const left = (t.spend / top) * 100;
          const reached = spend >= t.spend;
          return (
            <div key={t.spend} className="absolute top-0 -translate-x-1/2 text-center" style={{ left: `${left}%`, marginLeft: left >= 100 ? "-0.5rem" : 0 }}>
              <div className="mx-auto h-1.5 w-0.5" style={{ background: reached ? GOLD : "#ffffff66" }} />
              <div className="mt-1.5 whitespace-nowrap text-[10px] font-semibold leading-tight" style={{ color: reached ? GOLD : "#ffffffb0" }}>
                £{t.spend}<br />{t.pct}% off
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}


/* ───────────────────────── gift-wrap details (black satin ribbon + bow) ───────────────────────── */
const SATIN_V = "linear-gradient(90deg,#050505 0%,#1f1f1f 18%,#5a5a5a 38%,#262626 55%,#121212 80%,#000 100%)";
const SATIN_H = "linear-gradient(180deg,#050505 0%,#1f1f1f 18%,#5a5a5a 38%,#262626 55%,#121212 80%,#000 100%)";
const EDGE = "0 0 0 1px rgba(255,255,255,.4)";

function GiftBow({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  const u = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <svg viewBox="0 0 200 124" className={className} style={{ overflow: "visible", filter: "drop-shadow(0 8px 10px rgba(0,0,0,.45))", ...style }} aria-hidden="true">
      <defs>
        <linearGradient id={`${u}a`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6a6a6a" /><stop offset=".5" stopColor="#262626" /><stop offset="1" stopColor="#000" /></linearGradient>
        <linearGradient id={`${u}b`} x1="1" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#6a6a6a" /><stop offset=".5" stopColor="#262626" /><stop offset="1" stopColor="#000" /></linearGradient>
      </defs>
      <path d="M98 66 C74 4 8 -2 12 52 C15 92 70 96 98 66Z" fill={`url(#${u}a)`} stroke="#fff" strokeOpacity=".85" strokeWidth="3" />
      <path d="M102 66 C126 4 192 -2 188 52 C185 92 130 96 102 66Z" fill={`url(#${u}b)`} stroke="#fff" strokeOpacity=".85" strokeWidth="3" />
      <path d="M92 68 C70 22 32 18 28 50" fill="none" stroke="#fff" strokeOpacity=".3" strokeWidth="3" /><path d="M108 68 C130 22 168 18 172 50" fill="none" stroke="#fff" strokeOpacity=".3" strokeWidth="3" />
      <path d="M92 84 L66 122 L90 112 L102 86Z" fill={`url(#${u}a)`} stroke="#fff" strokeOpacity=".85" strokeWidth="2.5" /><path d="M108 84 L134 122 L110 112 L98 86Z" fill={`url(#${u}b)`} stroke="#fff" strokeOpacity=".85" strokeWidth="2.5" />
      <rect x="84" y="50" width="32" height="40" rx="10" fill="#1a1a1a" stroke="#fff" strokeOpacity=".85" strokeWidth="3" />
    </svg>
  );
}

/** The model photo "gift wrapped" in a black satin ribbon with a white-edged bow (same look as the Instagram posts). */
function WrappedPhoto({ src, className = "", pos = "50% 12%" }: { src: string; className?: string; pos?: string }) {
  return (
    <div className={`relative ${className}`} aria-hidden="true">
      <img src={src} alt="" loading="eager" className="h-full w-full object-cover" style={{ objectPosition: pos }} />
      <div className="absolute top-0 h-full" style={{ left: "7%", width: "7%", maxWidth: "3.6rem", background: SATIN_V, boxShadow: `${EDGE}, 0 0 18px rgba(0,0,0,.35)` }} />
      <div className="absolute left-0 w-full" style={{ bottom: "11%", height: "6%", maxHeight: "3.2rem", background: SATIN_H, boxShadow: `${EDGE}, 0 6px 16px rgba(0,0,0,.4)` }} />
      <GiftBow className="absolute w-[28%] max-w-[11rem]" style={{ left: "9.5%", bottom: "calc(11% + 0.4rem)", transform: "translate(-50%, 0)" }} />
    </div>
  );
}

const CSS = `
@keyframes dk-tick{from{transform:translateX(0)}to{transform:translateX(-50%)}}
.dk-ticker{animation:dk-tick 28s linear infinite}
@media (prefers-reduced-motion: reduce){.dk-ticker{animation:none!important}}
`;

function useCountdown(targetIso?: string) {
  const target = targetIso ? new Date(targetIso).getTime() : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!target) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [target]);
  const left = Math.max(0, target - now);
  const done = !!target && left === 0;
  useEffect(() => {
    // when the clock reaches zero, ask the server straight away so the live sale appears without a page refresh
    if (done) queryClient.invalidateQueries({ queryKey: ["/api/spend-offer"] });
  }, [done]);
  const s = Math.floor(left / 1000);
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

function ukDay(iso?: string, shift = 0) {
  if (!iso) return null;
  const d = new Date(new Date(iso).getTime() + shift);
  const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "Europe/London" }).formatToParts(d);
  return { day: parts.find((p) => p.type === "day")!.value, month: parts.find((p) => p.type === "month")!.value.toUpperCase() };
}
/** "26–31 DECEMBER". The end time is midnight after the last day, so step back one second. */
function dateRange(offer: SpendOffer) {
  const a = ukDay(offer.startsAt), b = ukDay(offer.endsAt, -1000);
  if (!a || !b) return "";
  return a.month === b.month ? `${a.day}–${b.day} ${b.month}` : `${a.day} ${a.month} – ${b.day} ${b.month}`;
}

/** The three boxes: SMALL / MEDIUM / BIG with what you spend and what you save (same layout as the Instagram posts). */
function TierCols({ tiers, size = "lg" }: { tiers: SpendTier[]; size?: "sm" | "lg" }) {
  const last = tiers.length - 1;
  return (
    <div className="grid grid-cols-3" data-testid="spend-tiers">
      {tiers.map((t, i) => (
        <div key={t.spend} className={`text-center ${i ? "border-l border-white/25" : ""} ${size === "lg" ? "px-1.5 md:px-3" : "px-1"}`}>
          <div className={`font-bold tracking-[0.18em] ${size === "lg" ? "text-[9px] md:text-[11px]" : "text-[8px] md:text-[9px]"}`} style={{ color: GOLD }}>{BOX_NAMES[i] || `BOX ${i + 1}`}</div>
          <div className={`mt-1 font-bold tracking-[0.14em] text-white/70 ${size === "lg" ? "text-[9px] md:text-[11px]" : "text-[8px] md:text-[9px]"}`}>SPEND £{t.spend}+</div>
          <div className={`leading-none ${size === "lg" ? "mt-1.5 text-[2.3rem] md:text-[3.2rem]" : "mt-1 text-[1.7rem] md:text-3xl"}`} style={{ fontFamily: ANTON, color: i === last ? "#fff" : "#cfcfcf" }}>{t.pct}%</div>
          <div className={`mt-0.5 font-bold tracking-[0.25em] text-white/70 ${size === "lg" ? "text-[9px] md:text-[11px]" : "text-[8px]"}`}>OFF</div>
        </div>
      ))}
    </div>
  );
}

function CountdownBoxes({ cd, small = false }: { cd: { d: number; h: number; m: number; s: number }; small?: boolean }) {
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    <div className="flex gap-1.5 md:gap-2" data-testid="knockout-countdown">
      {([["DAYS", cd.d], ["HRS", cd.h], ["MINS", cd.m], ["SECS", cd.s]] as [string, number][]).map(([l, v]) => (
        <div key={l} className={`rounded-sm text-center ${small ? "w-11 py-1" : "w-[3.4rem] py-1.5 md:w-[4rem]"}`} style={{ background: BLACK, color: "#fff", border: `1.5px solid ${GOLD}` }}>
          <div className={`leading-none ${small ? "text-xl" : "text-2xl md:text-3xl"}`} style={{ fontFamily: ANTON, color: GOLD_L }}>{two(v)}</div>
          <div className={`mt-0.5 font-bold tracking-[0.18em] text-white/70 ${small ? "text-[8px]" : "text-[8px]"}`}>{small ? l[0] : l}</div>
        </div>
      ))}
    </div>
  );
}

/** Time left, as text: "1d 00h 58m" or "12:03:09". */
function fmtLeft(c: { d: number; h: number; m: number; s: number }) {
  const t = (n: number) => String(n).padStart(2, "0");
  return c.d > 0 ? `${c.d}d ${t(c.h)}h ${t(c.m)}m` : `${t(c.h)}:${t(c.m)}:${t(c.s)}`;
}

/** A slim bar at the very top of every page while the offer is on, or about to start. */
export function SpendOfferPromoBar() {
  const offer = useSpendOffer();
  const live = !!offer?.active, upcoming = !!offer?.upcoming && !live;
  const cd = useCountdown(live ? offer?.endsAt : upcoming ? offer?.startsAt : undefined);
  if (!offer || (!live && !upcoming) || !offer.tiers?.length) return null;
  const tiers = [...offer.tiers].sort((a, b) => a.spend - b.spend);
  const msg = (
    <>
      <span className="font-bold" style={{ color: GOLD }}>{SALE_NAME}</span>
      <span className="mx-3 opacity-40">|</span>
      <span>{tiers.map((t) => `SPEND £${t.spend}+ SAVE ${t.pct}%`).join("  ·  ")}</span>
      <span className="mx-3 opacity-40">|</span>
      <span className="rounded-sm px-2 py-0.5 font-bold text-black" style={{ background: GOLD }}>{upcoming ? "STARTS IN " : "ENDS IN "}{fmtLeft(cd)}</span>
    </>
  );
  return (
    <a href="/shop-clean" data-testid="spend-offer-promo-bar" className="block w-full overflow-hidden text-white no-underline hover:brightness-110"
      style={{ background: BLACK, borderBottom: `1px solid ${GOLD}` }}>
      <style>{CSS}</style>
      {/* wide screens: centred; small screens: scrolling ticker */}
      <div className="hidden items-center justify-center whitespace-nowrap py-2 text-[11px] tracking-[0.12em] lg:flex xl:text-xs xl:tracking-[0.14em]">{msg}</div>
      <div className="lg:hidden">
        <div className="dk-ticker flex w-max items-center whitespace-nowrap py-2 text-[11px] tracking-[0.12em]">
          <span className="inline-flex items-center pr-12">{msg}</span><span className="inline-flex items-center pr-12" aria-hidden="true">{msg}</span>
        </div>
      </div>
    </a>
  );
}

/** A small tag on product cards: how this item takes part in the offer. */
export function SpendOfferChip({ onSale }: { onSale: boolean }) {
  const offer = useSpendOffer();
  if (!offer || (!offer.active && !offer.upcoming) || !offer.tiers?.length) return null;
  const top = Math.max(...offer.tiers.map((t) => t.pct));
  const first = Math.min(...offer.tiers.map((t) => t.spend));
  const live = !!offer.active;
  return (
    <span className="absolute bottom-2 left-2 right-2 rounded-sm px-1.5 py-1 text-center text-[9px] font-bold leading-tight tracking-wide sm:text-[10px]" data-testid="spend-offer-chip"
      style={{ background: BLACK, color: GOLD, border: `1px solid ${GOLD}` }}>
      {onSale ? (live ? "SALE ITEM · COUNTS TOWARDS YOUR SPEND" : "COUNTS TOWARDS YOUR SPEND FROM 26 DEC") : (live ? `SPEND £${first}+ · SAVE UP TO ${top}%` : `FROM 26 DEC · SAVE UP TO ${top}%`)}
    </span>
  );
}

/** A small note under the price on a product page: how this item takes part in the offer. */
export function SpendOfferProductNote({ onSale }: { onSale: boolean }) {
  const offer = useSpendOffer();
  if (!offer || (!offer.active && !offer.upcoming) || !offer.tiers?.length) return null;
  const live = !!offer.active;
  const tiers = [...offer.tiers].sort((a, b) => a.spend - b.spend);
  return (
    <div className="mt-3 rounded-md px-3 py-2.5" data-testid="spend-offer-product-note" style={{ border: `1px solid ${GOLD}`, background: BLACK, color: "#fff" }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-base leading-none tracking-wide" style={{ fontFamily: ANTON, color: GOLD }}>{SALE_NAME}</span>
        <span className="rounded-sm px-1.5 py-0.5 text-[10px] font-bold text-black" style={{ background: GOLD }}>{live ? "LIVE NOW" : "FROM 26 DEC"}</span>
      </div>
      <p className="mt-1.5 text-xs leading-snug text-white/90">
        {onSale
          ? "This is a sale item. It still counts towards your spend, so it helps you unlock the saving on your full-price items."
          : `Spend more, save more on this and your other full-price items${live ? "" : " from midnight on 26 December"}.`}
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {tiers.map((t) => (
          <span key={t.spend} className="rounded-sm px-2 py-1 text-[11px] font-bold" style={{ border: `1px solid ${GOLD}`, color: GOLD }}>SPEND £{t.spend}+ · {t.pct}% OFF</span>
        ))}
      </div>
    </div>
  );
}

/** Slim version of the banner (shop page etc.): products stay visible straight away. */
export function DoubleKnockoutStrip({ offer, salePct }: { offer: SpendOffer; salePct: number }) {
  const tiers = [...(offer.tiers || [])].sort((a, b) => a.spend - b.spend);
  const range = dateRange(offer);
  const upcoming = !!offer.upcoming && !offer.active;
  const cd = useCountdown(upcoming ? offer.startsAt : undefined);
  return (
    <section className="relative w-full overflow-hidden text-white" aria-label="The Boxing Day sale" data-testid="sale-banner" style={{ background: BLACK, borderBottom: `3px solid ${GOLD}` }}>
      <style>{CSS}</style>
      <div className="absolute left-0 top-0 h-full w-2 md:w-3" style={{ background: "#fff" }} aria-hidden="true" />
      {offer.preview && <div className="relative z-20 bg-white/10 py-1 text-center text-xs font-bold tracking-widest" style={{ color: GOLD }}>PREVIEW ONLY. NOT LIVE. NOBODY ELSE CAN SEE THIS.</div>}
      <div className="relative z-10 mx-auto flex max-w-7xl flex-col items-center gap-4 py-5 pl-9 pr-5 lg:flex-row lg:justify-between lg:gap-8 lg:py-6">
        <div className="text-center lg:text-left">
          <div className="mb-1.5 text-[10px] font-bold tracking-[0.22em] md:text-xs" style={{ color: GOLD }}>{upcoming ? "STARTS AT MIDNIGHT" : range || SALE_NAME} · ONLINE ONLY</div>
          <div className="whitespace-nowrap text-[1.9rem] leading-none sm:text-4xl" style={{ fontFamily: ANTON }}>SPEND MORE. <span style={{ color: "transparent", WebkitTextStroke: "1.5px #fff" }}>SAVE MORE.</span></div>
          <div className="mt-1.5 text-xs text-white/80">{salePct > 0 ? `Up to ${Math.round(salePct)}% off selected lines, plus ` : ""}Sale items count towards your spend.</div>
        </div>
        <div className="w-full max-w-md lg:w-[26rem] lg:max-w-none"><TierCols tiers={tiers} size="sm" /></div>
        <div className="flex items-center">
          {upcoming ? <CountdownBoxes cd={cd} small /> : <div className="text-center text-[11px] font-bold tracking-[0.14em] text-white/80">NO CODES NEEDED<br /><span style={{ color: GOLD }}>APPLIED AT CHECKOUT</span></div>}
        </div>
      </div>
    </section>
  );
}

/** The big banner (home page): live sale, or a countdown to the start. Kept short so the boxes and buttons show without scrolling. */
export function DoubleKnockoutBanner({ offer, salePct, compact = false }: { offer: SpendOffer; salePct: number; compact?: boolean }) {
  if (compact) return <DoubleKnockoutStrip offer={offer} salePct={salePct} />;
  const tiers = [...(offer.tiers || [])].sort((a, b) => a.spend - b.spend);
  const range = dateRange(offer);
  const upcoming = !!offer.upcoming && !offer.active;
  const cd = useCountdown(upcoming ? offer.startsAt : undefined);
  return (
    <section className="relative w-full overflow-hidden text-white" aria-label="The Boxing Day sale" data-testid="sale-banner" style={{ background: BLACK }}>
      <style>{CSS}</style>
      {offer.preview && <div className="relative z-20 bg-white/10 py-1 text-center text-xs font-bold tracking-widest" style={{ color: GOLD }}>PREVIEW ONLY. NOT LIVE. NOBODY ELSE CAN SEE THIS.</div>}
      <div className="relative z-10 mx-auto grid max-w-7xl items-center gap-6 px-5 py-8 md:grid-cols-[1.15fr_0.85fr] md:gap-10 md:py-12">
        <div>
          <div className="mb-3 text-[11px] font-bold tracking-[0.22em] md:mb-4 md:text-xs" style={{ color: GOLD }}>
            THE BOXING DAY SALE<span className="mx-2 text-white/30">·</span>{upcoming ? "STARTS AT MIDNIGHT" : range || "ONLINE"}<span className="mx-2 text-white/30">·</span>ONLINE ONLY
          </div>
          <h2 className="leading-[0.92]" style={{ fontFamily: ANTON, letterSpacing: "0.005em" }}>
            <span className="block text-[3rem] sm:text-6xl md:text-[4.6rem]">SPEND MORE.</span>
            <span className="block text-[3rem] sm:text-6xl md:text-[4.6rem]" style={{ color: "transparent", WebkitTextStroke: "2px #fff" }}>SAVE MORE.</span>
          </h2>

          {upcoming && (
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <div className="text-xs font-bold tracking-[0.2em] text-white/80">SALE STARTS IN</div>
              <CountdownBoxes cd={cd} />
            </div>
          )}

          {/* photo on small screens */}
          <WrappedPhoto src="/sale/boxing-day-duo.jpg" className="mx-auto mt-6 h-56 w-full max-w-sm overflow-visible md:hidden" pos="50% 10%" />

          <div className="mt-6 max-w-xl"><TierCols tiers={tiers} /></div>
          <p className="mt-3 text-xs text-white/70">Off all your full-price items. Your sale items count towards your spend.</p>

          {salePct > 0 && (
            <div className="mt-4 flex max-w-xl items-center gap-3 rounded-sm px-4 py-2.5" style={{ background: OFFWHITE, color: BLACK, borderLeft: `6px solid ${GOLD}` }}>
              <div className="text-[10px] font-bold tracking-[0.2em]" style={{ color: "#555" }}>SELECTED LINES</div>
              <div className="text-2xl leading-none" style={{ fontFamily: ANTON }}>UP TO {Math.round(salePct)}% OFF</div>
              <div className="hidden text-xs text-black/60 sm:block">Men's and women's</div>
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <a href="/shop-clean" className="rounded-sm px-7 py-3 text-base tracking-wider text-black hover:brightness-110" style={{ background: GOLD, fontFamily: ANTON }} data-testid="button-shop-sale">{upcoming ? "SHOP NOW" : "SHOP THE SALE"}</a>
            <a href="/shop-clean" className="rounded-sm border px-7 py-3 text-base tracking-wider hover:bg-white/10" style={{ borderColor: OFFWHITE, color: OFFWHITE, fontFamily: ANTON }}>SHOP ALL PRODUCTS</a>
          </div>
          <p className="mt-3 max-w-2xl text-[10px] leading-snug text-white/55">{upcoming ? "Starts at midnight on Boxing Day. " : ""}No codes needed. Discounts are applied automatically at checkout. The extra saving applies to full-price items only and cannot be combined with other discount codes. Online only. Retail network purchases excluded. T&amp;Cs apply.</p>
        </div>

        {/* photo on large screens */}
        <div className="hidden md:block">
          <WrappedPhoto src="/sale/boxing-day-duo.jpg" className="mx-auto aspect-[4/5] w-full max-w-[26rem] lg:max-w-[28rem]" pos="50% 10%" />
        </div>
      </div>
    </section>
  );
}

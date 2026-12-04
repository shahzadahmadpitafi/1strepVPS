import { useEffect, useMemo, useState } from "react";
import HeaderClean from "@/components/HeaderClean";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Loader2, Gift, Mail, CalendarDays, ShieldCheck } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

const AMOUNTS = [10, 25, 50, 100];
const DESIGNS = [
  { key: "christmas", label: "Christmas", accent: "#b3202a" },
  { key: "birthday", label: "Birthday", accent: "#c9971c" },
  { key: "thanks", label: "Thank you", accent: "#2f7d5b" },
  { key: "congrats", label: "Congratulations", accent: "#6b4bd6" },
  { key: "classic", label: "Just because", accent: "#111111" },
];
const field = "bg-white text-gray-900 border-gray-300 placeholder:text-gray-400";
const todayIso = () => new Date().toISOString().slice(0, 10);
const christmasIso = () => { const d = new Date(); const y = d.getMonth() === 11 && d.getDate() > 25 ? d.getFullYear() + 1 : d.getFullYear(); return `${y}-12-25`; };

export default function GiftVouchers() {
  const { toast } = useToast();
  const [amount, setAmount] = useState<number>(50);
  const [custom, setCustom] = useState("");
  const [design, setDesign] = useState("christmas");
  const [forSelf, setForSelf] = useState(false);
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [message, setMessage] = useState("");
  const [sendOn, setSendOn] = useState("");
  const [sendTime, setSendTime] = useState("08:00");
  const [purchaserName, setPurchaserName] = useState("");
  const [purchaserEmail, setPurchaserEmail] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => { window.scrollTo(0, 0); }, []);

  const finalAmount = useMemo(() => (custom ? Math.floor(Number(custom)) || 0 : amount), [amount, custom]);
  const amountOk = finalAmount >= 10 && finalAmount <= 250;
  const accent = DESIGNS.find((d) => d.key === design)?.accent || "#111";

  const submit = async () => {
    if (!amountOk) { toast({ title: "Choose an amount between £10 and £250", variant: "destructive" }); return; }
    if (!agreed) { toast({ title: "Please tick the box to accept the voucher terms", variant: "destructive" }); return; }
    setBusy(true);
    try {
      const res = await fetch("/api/vouchers/start", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: finalAmount, design, forSelf, purchaserName, purchaserEmail, recipientName, recipientEmail, message, sendOn: sendOn || null, sendTime }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.checkoutUrl) throw new Error(j.error || "Something went wrong. Please try again.");
      window.location.href = j.checkoutUrl;
    } catch (e: any) {
      toast({ title: "We could not continue", description: String(e?.message || e), variant: "destructive" });
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-white text-gray-900">
      <HeaderClean />
      <div className="voucher-light min-h-[70vh] bg-white text-gray-900">
      <section className="relative bg-black text-white">
        <img src="/vouchers/hero.jpg" alt="" className="absolute inset-0 w-full h-full object-cover object-top opacity-60" />
        <div className="relative max-w-6xl mx-auto px-4 py-16 md:py-24 text-center">
          <p className="tracking-[0.35em] text-xs md:text-sm text-gray-300 mb-3">THE PERFECT GIFT</p>
          <h1 className="text-5xl md:text-7xl font-bold leading-tight" data-testid="voucher-title">1stRep Gift Voucher</h1>
          <p className="mt-4 text-lg md:text-xl text-gray-200 max-w-2xl mx-auto">Give the gift of a new PB. Delivered by email in seconds, or on the day you choose.</p>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-10 grid lg:grid-cols-2 gap-10">
        <div className="space-y-8">
          <div>
            <h2 className="text-xl font-bold mb-3">1. Choose a design</h2>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
              {DESIGNS.map((d) => (
                <button key={d.key} type="button" onClick={() => setDesign(d.key)} aria-pressed={design === d.key}
                  className={`rounded-md overflow-hidden border-2 text-xs font-medium bg-white text-gray-900 ${design === d.key ? "border-black" : "border-gray-200 hover:border-gray-400"}`} data-testid={`voucher-design-${d.key}`}>
                  <img src={`/vouchers/design-${d.key}.jpg`} alt="" className="w-full h-auto aspect-[1200/420] object-cover" loading="lazy" />
                  <span className="block py-1 px-0.5 text-[11px] sm:text-xs leading-tight">{d.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <h2 className="text-xl font-bold mb-3">2. Choose an amount</h2>
            <div className="grid grid-cols-4 gap-3">
              {AMOUNTS.map((a) => (
                <button key={a} type="button" onClick={() => { setAmount(a); setCustom(""); }}
                  className={`py-4 rounded-md border text-lg font-bold ${!custom && amount === a ? "bg-black text-white border-black" : "bg-white text-gray-900 border-gray-300 hover:border-black"}`} data-testid={`voucher-amount-${a}`}>£{a}</button>
              ))}
            </div>
            <div className="mt-3 flex items-center gap-2">
              <Label htmlFor="custom" className="text-sm text-gray-600 whitespace-nowrap">Or your own amount (£10 to £250)</Label>
              <Input id="custom" inputMode="numeric" className={`w-28 ${field}`} placeholder="e.g. 35" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^0-9]/g, "").slice(0, 3))} data-testid="voucher-custom" />
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-xl font-bold">3. Who is it for?</h2>
            <div className="flex gap-2">
              <button type="button" onClick={() => setForSelf(false)} className={`px-4 py-2 rounded-full border text-sm ${!forSelf ? "bg-black text-white border-black" : "bg-white text-gray-900 border-gray-300"}`} data-testid="voucher-for-someone">Someone else</button>
              <button type="button" onClick={() => setForSelf(true)} className={`px-4 py-2 rounded-full border text-sm ${forSelf ? "bg-black text-white border-black" : "bg-white text-gray-900 border-gray-300"}`} data-testid="voucher-for-me">Myself</button>
            </div>
            {!forSelf && (
              <div className="grid sm:grid-cols-2 gap-3">
                <div><Label className="text-gray-800">Their name</Label><Input className={field} value={recipientName} onChange={(e) => setRecipientName(e.target.value)} placeholder="First name" data-testid="voucher-recipient-name" /></div>
                <div><Label className="text-gray-800">Their email</Label><Input className={field} type="email" value={recipientEmail} onChange={(e) => setRecipientEmail(e.target.value)} placeholder="name@email.com" data-testid="voucher-recipient-email" /></div>
              </div>
            )}
            <div><Label className="text-gray-800">Your message (optional)</Label><Textarea className={field} rows={3} maxLength={400} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Merry Christmas! Get yourself something nice." data-testid="voucher-message" /><div className="text-xs text-gray-400 text-right">{message.length}/400</div></div>
          </div>

          <div className="space-y-3">
            <h2 className="text-xl font-bold flex items-center gap-2"><CalendarDays className="h-5 w-5" />4. When should it arrive?</h2>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm"><input type="radio" checked={!sendOn} onChange={() => setSendOn("")} />Send it straight away</label>
              <label className="flex items-center gap-2 text-sm"><input type="radio" checked={!!sendOn} onChange={() => setSendOn(christmasIso())} />Pick a date</label>
              {sendOn && <Input type="date" className={`w-44 ${field}`} min={todayIso()} value={sendOn} onChange={(e) => setSendOn(e.target.value)} />}
              {sendOn && (
                <select aria-label="Time to send" className={`h-10 rounded-md border px-2 text-sm ${field}`} value={sendTime} onChange={(e) => setSendTime(e.target.value)} data-testid="voucher-send-time">
                  {Array.from({ length: 17 }, (_, i) => i + 6).map((h) => { const t = `${String(h).padStart(2, "0")}:00`; return <option key={t} value={t}>{t}</option>; })}
                </select>
              )}
              {sendOn && <Button type="button" variant="outline" size="sm" className="bg-white text-gray-900 border-gray-300" onClick={() => setSendOn(christmasIso())}>Christmas Day</Button>}
            </div>
            {sendOn && <p className="text-xs text-gray-500">We email it at {sendTime} UK time on that day. {forSelf ? "" : "You get a receipt straight away."}</p>}
          </div>

          <div className="space-y-3">
            <h2 className="text-xl font-bold">5. Your details</h2>
            <div className="grid sm:grid-cols-2 gap-3">
              <div><Label className="text-gray-800">Your name</Label><Input className={field} value={purchaserName} onChange={(e) => setPurchaserName(e.target.value)} data-testid="voucher-purchaser-name" /></div>
              <div><Label className="text-gray-800">{forSelf ? "Your email (we send the voucher here)" : "Your email (for your receipt)"}</Label><Input className={field} type="email" value={purchaserEmail} onChange={(e) => setPurchaserEmail(e.target.value)} data-testid="voucher-purchaser-email" /></div>
            </div>
            <label className="flex items-start gap-2 text-sm cursor-pointer">
              <Checkbox checked={agreed} onCheckedChange={(v) => setAgreed(!!v)} className="mt-0.5" data-testid="voucher-terms" />
              <span>I agree to the voucher terms below.</span>
            </label>
          </div>

          <Button size="lg" className="w-full text-base bg-black text-white hover:bg-gray-800" disabled={busy} onClick={submit} data-testid="voucher-pay">
            {busy ? <><Loader2 className="h-5 w-5 animate-spin mr-2" />Taking you to secure payment...</> : <><Gift className="h-5 w-5 mr-2" />Continue to payment {amountOk ? `· £${finalAmount}` : ""}</>}
          </Button>
          <p className="text-xs text-center text-gray-500 flex items-center justify-center gap-1"><ShieldCheck className="h-3.5 w-3.5" />Secure payment by card, Apple Pay or Google Pay</p>
        </div>

        <div>
          <div className="lg:sticky lg:top-28 space-y-6">
            <div className="rounded-lg overflow-hidden shadow-xl bg-black text-white" data-testid="voucher-preview">
              <img src={`/vouchers/design-${design}.jpg`} alt="" className="w-full block" />
              <div className="text-center p-6" style={{ borderTop: `5px solid ${accent === "#111111" ? "#444" : accent}` }}>
                <div className="text-xs tracking-[0.4em] text-gray-400">1STREP GIFT VOUCHER</div>
                <div className="text-6xl font-bold my-4">£{amountOk ? finalAmount : "--"}</div>
                <div className="inline-block bg-white text-black font-bold tracking-[0.2em] px-4 py-2 rounded">1R-XXXX-XXXX</div>
                {!forSelf && recipientName && <div className="mt-5 text-sm text-gray-300">For {recipientName}</div>}
                {message && <div className="mt-3 text-sm text-gray-400 italic whitespace-pre-wrap">“{message}”</div>}
              </div>
            </div>
            <div className="text-sm text-gray-700 space-y-2">
              <p className="font-bold flex items-center gap-2"><Mail className="h-4 w-4" />How it works</p>
              <ol className="list-decimal ml-5 space-y-1"><li>You pay securely and we email the voucher {forSelf ? "to you" : "to them"}.</li><li>{forSelf ? "You" : "They"} choose your kit at 1strep.com.</li><li>At checkout, type the code into the <b>Gift voucher</b> box.</li><li>Anything left over stays on the code for next time. You can use more than one voucher on an order.</li></ol>
              <p className="text-xs text-gray-500">Already have a voucher? <a className="underline" href="/gift-vouchers/balance" data-testid="link-check-balance">Check your balance</a></p>
            </div>
            <div className="text-xs text-gray-500 space-y-1 border-t pt-4">
              <p className="font-bold text-gray-700">Voucher terms</p>
              <p>Vouchers are valid for 12 months from the date of purchase and can be used online at 1strep.com, in one or more orders, until the balance is used up. They cannot be exchanged for cash, used to buy another voucher, or replaced if lost or shared. Anyone with the code can spend it, so please keep it safe. Vouchers are non-refundable once sent, except where the law says otherwise. Questions? Email info@1strep.com.</p>
            </div>
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}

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
const todayIso = () => new Date().toISOString().slice(0, 10);
const christmasIso = () => { const d = new Date(); const y = d.getMonth() === 11 && d.getDate() > 25 ? d.getFullYear() + 1 : d.getFullYear(); return `${y}-12-25`; };

export default function GiftVouchers() {
  const { toast } = useToast();
  const [amount, setAmount] = useState<number>(50);
  const [custom, setCustom] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [message, setMessage] = useState("");
  const [sendOn, setSendOn] = useState("");
  const [purchaserName, setPurchaserName] = useState("");
  const [purchaserEmail, setPurchaserEmail] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => { window.scrollTo(0, 0); }, []);

  const finalAmount = useMemo(() => (custom ? Math.floor(Number(custom)) || 0 : amount), [amount, custom]);
  const amountOk = finalAmount >= 10 && finalAmount <= 250;

  const submit = async () => {
    if (!amountOk) { toast({ title: "Choose an amount between £10 and £250", variant: "destructive" }); return; }
    if (!agreed) { toast({ title: "Please tick the box to accept the voucher terms", variant: "destructive" }); return; }
    setBusy(true);
    try {
      const res = await fetch("/api/vouchers/start", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: finalAmount, purchaserName, purchaserEmail, recipientName, recipientEmail, message, sendOn: sendOn || null }),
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
      <section className="relative bg-black text-white">
        <img src="/vouchers/hero.jpg" alt="" className="absolute inset-0 w-full h-full object-cover object-top opacity-60" />
        <div className="relative max-w-6xl mx-auto px-4 py-16 md:py-24 text-center">
          <p className="tracking-[0.35em] text-xs md:text-sm text-gray-300 mb-3">THE PERFECT CHRISTMAS GIFT</p>
          <h1 className="text-5xl md:text-7xl font-bold leading-tight" data-testid="voucher-title">1stRep Gift Voucher</h1>
          <p className="mt-4 text-lg md:text-xl text-gray-200 max-w-2xl mx-auto">Give the gift of a new PB. Delivered by email in seconds, or on the day you choose.</p>
        </div>
      </section>

      <div className="max-w-6xl mx-auto px-4 py-10 grid lg:grid-cols-2 gap-10">
        <div className="space-y-8">
          <div>
            <h2 className="text-xl font-bold mb-3">1. Choose an amount</h2>
            <div className="grid grid-cols-4 gap-3">
              {AMOUNTS.map((a) => (
                <button key={a} type="button" onClick={() => { setAmount(a); setCustom(""); }}
                  className={`py-4 rounded-md border text-lg font-bold ${!custom && amount === a ? "bg-black text-white border-black" : "bg-white text-gray-900 border-gray-300 hover:border-black"}`} data-testid={`voucher-amount-${a}`}>£{a}</button>
              ))}
            </div>
            <div className="mt-3 flex items-center gap-2">
              <Label htmlFor="custom" className="text-sm text-gray-600 whitespace-nowrap">Or your own amount (£10 to £250)</Label>
              <Input id="custom" inputMode="numeric" className="w-28 bg-white text-gray-900 border-gray-300 placeholder:text-gray-400" placeholder="e.g. 35" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^0-9]/g, "").slice(0, 3))} />
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-xl font-bold">2. Who is it for?</h2>
            <div className="grid sm:grid-cols-2 gap-3">
              <div><Label className="text-gray-800">Their name</Label><Input className="bg-white text-gray-900 border-gray-300 placeholder:text-gray-400" value={recipientName} onChange={(e) => setRecipientName(e.target.value)} placeholder="First name" data-testid="voucher-recipient-name" /></div>
              <div><Label className="text-gray-800">Their email</Label><Input className="bg-white text-gray-900 border-gray-300 placeholder:text-gray-400" type="email" value={recipientEmail} onChange={(e) => setRecipientEmail(e.target.value)} placeholder="name@email.com" data-testid="voucher-recipient-email" /></div>
            </div>
            <div><Label className="text-gray-800">Your message (optional)</Label><Textarea className="bg-white text-gray-900 border-gray-300 placeholder:text-gray-400" rows={3} maxLength={400} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Merry Christmas! Get yourself something nice." data-testid="voucher-message" /></div>
          </div>

          <div className="space-y-3">
            <h2 className="text-xl font-bold flex items-center gap-2"><CalendarDays className="h-5 w-5" />3. When should it arrive?</h2>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm"><input type="radio" checked={!sendOn} onChange={() => setSendOn("")} />Send it straight away</label>
              <label className="flex items-center gap-2 text-sm"><input type="radio" checked={!!sendOn} onChange={() => setSendOn(christmasIso())} />Pick a date</label>
              {sendOn && <Input type="date" className="w-44 bg-white text-gray-900 border-gray-300 placeholder:text-gray-400" min={todayIso()} value={sendOn} onChange={(e) => setSendOn(e.target.value)} />}
              {sendOn && <Button type="button" variant="outline" size="sm" className="bg-white text-gray-900 border-gray-300" onClick={() => setSendOn(christmasIso())}>Christmas Day</Button>}
            </div>
            {sendOn && <p className="text-xs text-gray-500">We email it to them at 8am on that day. You get a receipt straight away.</p>}
          </div>

          <div className="space-y-3">
            <h2 className="text-xl font-bold">4. Your details</h2>
            <div className="grid sm:grid-cols-2 gap-3">
              <div><Label className="text-gray-800">Your name</Label><Input className="bg-white text-gray-900 border-gray-300 placeholder:text-gray-400" value={purchaserName} onChange={(e) => setPurchaserName(e.target.value)} data-testid="voucher-purchaser-name" /></div>
              <div><Label className="text-gray-800">Your email (for your receipt)</Label><Input className="bg-white text-gray-900 border-gray-300 placeholder:text-gray-400" type="email" value={purchaserEmail} onChange={(e) => setPurchaserEmail(e.target.value)} data-testid="voucher-purchaser-email" /></div>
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
            <div className="bg-black text-white rounded-lg p-8 text-center shadow-xl" data-testid="voucher-preview">
              <div className="text-xs tracking-[0.4em] text-gray-400">1STREP</div>
              <div className="tracking-[0.35em] mt-2 text-sm">GIFT VOUCHER</div>
              <div className="text-6xl font-bold my-5">£{amountOk ? finalAmount : "--"}</div>
              <div className="inline-block bg-white text-black font-bold tracking-[0.2em] px-4 py-2 rounded">1R-XXXX-XXXX</div>
              {recipientName && <div className="mt-5 text-sm text-gray-300">For {recipientName}</div>}
              {message && <div className="mt-3 text-sm text-gray-400 italic whitespace-pre-wrap">“{message}”</div>}
            </div>
            <div className="text-sm text-gray-700 space-y-2">
              <p className="font-bold flex items-center gap-2"><Mail className="h-4 w-4" />How it works</p>
              <ol className="list-decimal ml-5 space-y-1"><li>You pay securely and we email the voucher to them.</li><li>They choose their kit at 1strep.com.</li><li>At checkout they type the code into the discount code box.</li><li>Anything left over stays on the code for next time.</li></ol>
            </div>
            <div className="text-xs text-gray-500 space-y-1 border-t pt-4">
              <p className="font-bold text-gray-700">Voucher terms</p>
              <p>Vouchers are valid for 12 months from the date of purchase and can be used online at 1strep.com, in one or more orders, until the balance is used up. They cannot be exchanged for cash, used to buy another voucher, or replaced if lost or shared. Anyone with the code can spend it, so please keep it safe. Vouchers are non-refundable once sent, except where the law says otherwise. Questions? Email info@1strep.com.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

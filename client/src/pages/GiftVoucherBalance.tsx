import { useEffect, useState } from "react";
import HeaderClean from "@/components/HeaderClean";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";

type Result = { valid: boolean; error?: string; code?: string; balance?: number; initialAmount?: number; expiresAt?: string | null; expired?: boolean };

/** Anyone with a code can see what is left on it and when it runs out. */
export default function GiftVoucherBalance() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<Result | null>(null);
  useEffect(() => { window.scrollTo(0, 0); }, []);

  const check = async () => {
    if (!code.trim()) return;
    setBusy(true); setR(null);
    try {
      const res = await fetch("/api/vouchers/balance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
      setR(await res.json());
    } catch { setR({ valid: false, error: "Could not check that code. Please try again." }); }
    setBusy(false);
  };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <HeaderClean />
      <div className="voucher-light min-h-[70vh] bg-gray-50 text-gray-900">
      <div className="max-w-xl mx-auto px-4 py-14">
        <h1 className="text-3xl md:text-4xl font-bold text-center" data-testid="balance-title">Check your gift voucher</h1>
        <p className="text-center text-gray-600 mt-2">Enter your code to see how much is left to spend.</p>
        <div className="bg-white rounded-lg shadow-sm p-6 mt-8 space-y-4">
          <Label htmlFor="vcode" className="text-gray-800">Voucher code</Label>
          <div className="flex gap-2">
            <Input id="vcode" className="bg-white text-gray-900 border-gray-300 placeholder:text-gray-400 tracking-widest" placeholder="1R-XXXX-XXXX" value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())} onKeyDown={(e) => e.key === "Enter" && check()} data-testid="balance-input" />
            <Button className="bg-black text-white hover:bg-gray-800" disabled={busy || !code.trim()} onClick={check} data-testid="balance-button">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Check"}
            </Button>
          </div>
          {r && !r.valid && <p className="text-sm text-red-600" role="alert" data-testid="balance-error">{r.error}</p>}
          {r?.valid && (
            <div className="rounded-lg bg-black text-white text-center p-6" data-testid="balance-result">
              <div className="text-xs tracking-[0.4em] text-gray-400">1STREP GIFT VOUCHER</div>
              <div className="text-5xl font-bold my-3">£{(r.balance ?? 0).toFixed(2)}</div>
              <div className="text-sm text-gray-300">{r.expired ? "This voucher has expired." : <>left of £{(r.initialAmount ?? 0).toFixed(2)}{r.expiresAt ? <> · valid until {new Date(r.expiresAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</> : null}</>}</div>
              {!r.expired && (r.balance ?? 0) > 0 && <Button className="mt-5 bg-white text-black hover:bg-gray-200" onClick={() => (window.location.href = "/shop-clean")}>Shop now</Button>}
            </div>
          )}
        </div>
        <p className="text-center text-sm text-gray-500 mt-6">Want to give one? <a className="underline" href="/gift-vouchers">Buy a gift voucher</a></p>
      </div>
      </div>
    </div>
  );
}

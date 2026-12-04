import { useEffect, useState } from "react";
import HeaderClean from "@/components/HeaderClean";
import { Button } from "@/components/ui/button";
import { CheckCircle, Loader2 } from "lucide-react";

interface Status { state: "active" | "pending" | "missing" | "void"; amount?: number; recipientName?: string; sendAt?: string | null; sent?: boolean }

export default function GiftVoucherThanks() {
  const id = new URLSearchParams(window.location.search).get("v") || "";
  const [s, setS] = useState<Status | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    let stop = false;
    const poll = async (n: number) => {
      try {
        const r = await fetch(`/api/vouchers/status/${encodeURIComponent(id)}`);
        const j: Status = await r.json();
        if (stop) return;
        setS(j); setTries(n);
        if (j.state === "pending" && n < 25) setTimeout(() => poll(n + 1), 2500);
      } catch { if (!stop && n < 25) setTimeout(() => poll(n + 1), 3000); }
    };
    if (id) poll(0);
    return () => { stop = true; };
  }, [id]);

  const later = s?.sendAt && new Date(s.sendAt).getTime() > Date.now() + 10 * 60 * 1000;
  return (
    <div className="min-h-screen bg-gray-50">
      <HeaderClean />
      <div className="max-w-xl mx-auto px-4 py-16 text-center">
        {!s || (s.state === "pending" && tries < 25) ? (
          <div className="bg-white text-gray-900 rounded-lg p-10 shadow-sm"><Loader2 className="h-10 w-10 animate-spin mx-auto text-gray-400" /><h1 className="text-2xl font-bold mt-4">Confirming your payment...</h1><p className="text-gray-600 mt-2">This only takes a moment. Please don't close this page.</p></div>
        ) : s.state === "active" ? (
          <div className="bg-white text-gray-900 rounded-lg p-10 shadow-sm" data-testid="voucher-thanks">
            <CheckCircle className="h-14 w-14 mx-auto text-green-600" />
            <h1 className="text-3xl font-bold mt-4">Thank you!</h1>
            <p className="text-gray-700 mt-3">Your £{s.amount?.toFixed(2)} gift voucher is paid for. {later ? <>We will email it to {s.recipientName || "them"} on the date you chose.</> : <>We have emailed it to {s.recipientName || "them"}.</>}</p>
            <p className="text-gray-500 text-sm mt-3">A receipt is on its way to your email.</p>
            <Button className="mt-6 bg-black text-white hover:bg-gray-800" onClick={() => (window.location.href = "/shop-clean")}>Keep shopping</Button>
          </div>
        ) : s.state === "pending" ? (
          <div className="bg-white text-gray-900 rounded-lg p-10 shadow-sm"><h1 className="text-2xl font-bold">We are still confirming your payment</h1><p className="text-gray-700 mt-3">If you completed the payment, your voucher will be emailed automatically within a few minutes. If you don't receive it, email info@1strep.com and we'll sort it out.</p></div>
        ) : (
          <div className="bg-white text-gray-900 rounded-lg p-10 shadow-sm"><h1 className="text-2xl font-bold">We couldn't find that voucher</h1><p className="text-gray-700 mt-3">If you've paid, please email info@1strep.com and we'll help straight away.</p><Button className="mt-6 bg-black text-white hover:bg-gray-800" onClick={() => (window.location.href = "/gift-vouchers")}>Back to gift vouchers</Button></div>
        )}
      </div>
    </div>
  );
}

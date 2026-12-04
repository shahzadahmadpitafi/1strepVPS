import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Check, Gift, X } from "lucide-react";

export type AppliedVoucher = { code: string; balance: number; amount: number };

/** Looks like a gift voucher code (1R-XXXX-XXXX, with or without dashes/spaces). */
export const looksLikeVoucher = (s: string) => /^1R[-\s]?[A-Z0-9]{4}[-\s]?[A-Z0-9]{4}$/i.test((s || "").trim());

/** Checkout "Gift voucher" box: several vouchers can be added. The parent works out how much each one covers. */
export default function GiftVoucherBox({
  vouchers, onAdd, onRemove, compact = false, idSuffix = "",
}: {
  vouchers: AppliedVoucher[];
  onAdd: (code: string) => Promise<string | null>; // returns an error message, or null when added
  onRemove: (code: string) => void;
  compact?: boolean;
  idSuffix?: string;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const add = async () => {
    if (!code.trim() || busy) return;
    setBusy(true); setError("");
    const err = await onAdd(code.trim());
    setBusy(false);
    if (err) setError(err); else setCode("");
  };

  return (
    <div className="space-y-2" data-testid={`gift-voucher-box${idSuffix}`}>
      <Label className={`flex items-center gap-2 ${compact ? "text-sm" : "text-sm md:text-base"}`}>
        <Gift className={compact ? "h-3.5 w-3.5" : "h-4 w-4"} />
        Gift voucher
      </Label>
      {vouchers.map((v) => (
        <div key={v.code} className="flex items-center justify-between p-2.5 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg" data-testid={`voucher-applied-${v.code}`}>
          <div className="flex items-center gap-2 min-w-0">
            <Check className="h-4 w-4 shrink-0 text-green-600 dark:text-green-400" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-green-700 dark:text-green-300 truncate">{v.code}</div>
              <div className="text-xs text-green-700/80 dark:text-green-300/80">
                {v.amount > 0 ? `£${v.amount.toFixed(2)} used` : "Not needed for this order"}
                {v.balance - v.amount > 0.004 ? ` · £${(v.balance - v.amount).toFixed(2)} stays on the voucher` : ""}
              </div>
            </div>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={() => onRemove(v.code)} className="h-8 w-8 shrink-0" aria-label="Remove gift voucher">
            <X className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Input
          placeholder={vouchers.length ? "Add another voucher" : "1R-XXXX-XXXX"}
          value={code}
          onChange={(e) => { setCode(e.target.value.toUpperCase()); setError(""); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
          className={compact ? "min-h-10" : "min-h-11"}
          data-testid={`input-gift-voucher${idSuffix}`}
        />
        <Button type="button" variant="outline" onClick={add} disabled={busy || !code.trim()} className={`whitespace-nowrap ${compact ? "min-h-10 px-3" : "min-h-11 px-4"}`} data-testid={`button-apply-gift-voucher${idSuffix}`}>
          {busy ? "Checking..." : "Apply"}
        </Button>
      </div>
      {error && <p className="text-xs text-red-600" role="alert" data-testid={`gift-voucher-error${idSuffix}`}>{error}</p>}
    </div>
  );
}

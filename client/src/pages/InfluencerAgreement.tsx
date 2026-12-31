import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, CheckCircle2 } from "lucide-react";

interface Payload {
  state: "none" | "unavailable" | "awaiting" | "signed" | "approved";
  application?: { fullName: string; email: string; accounts: { instagram?: string; tiktok?: string; youtube?: string } };
  agreement?: { id: number; label: string; entity: string; contactEmail: string; body: string; confirmations: string[] };
  signature?: { version_label: string; typed_name: string; signed_at: string } | null;
}

export default function InfluencerAgreement() {
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const { data: me, isLoading: meLoading } = useQuery<{ id: string } | null>({
    queryKey: ["/api/auth/me"],
    queryFn: async () => { const r = await fetch("/api/auth/me", { credentials: "include" }); return r.ok ? r.json() : null; },
  });
  const { data, isLoading } = useQuery<Payload>({
    queryKey: ["/api/influencer/agreement"],
    queryFn: async () => { const r = await fetch("/api/influencer/agreement", { credentials: "include" }); if (!r.ok) throw new Error("load"); return r.json(); },
    enabled: !!me?.id,
  });
  const [ticks, setTicks] = useState<boolean[]>([false, false, false, false, false]);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (meLoading || (me?.id && isLoading)) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin" /></div>;

  if (!me?.id) {
    return (
      <Shell>
        <Card><CardHeader><CardTitle>Please log in</CardTitle><CardDescription>Log in with the email you applied with, to review and sign your agreement.</CardDescription></CardHeader>
          <CardContent><Button onClick={() => navigate(`/influencer-login?redirect=${encodeURIComponent("/influencer-agreement")}`)}>Log in</Button></CardContent></Card>
      </Shell>
    );
  }

  if (!data || data.state === "none") return <Shell><Card><CardHeader><CardTitle>Nothing to sign</CardTitle><CardDescription>We could not find an agreement waiting for this account. If you have just been pre-approved, make sure you are logged in with the email you applied with.</CardDescription></CardHeader>
    <CardContent><Button onClick={() => navigate(`/influencer-login?redirect=${encodeURIComponent("/influencer-agreement")}`)}>Log in with a different email</Button></CardContent></Card></Shell>;
  if (data.state === "unavailable") return <Shell><Card><CardHeader><CardTitle>Agreement not available yet</CardTitle><CardDescription>Please try again shortly or contact us at info@1strep.com.</CardDescription></CardHeader></Card></Shell>;
  if (data.state === "signed" || data.state === "approved") {
    return (
      <Shell>
        <Card><CardHeader><div className="flex items-center gap-2"><CheckCircle2 className="h-6 w-6" /><CardTitle>{data.state === "approved" ? "You are approved" : "Thank you, we have your signature"}</CardTitle></div>
          <CardDescription>{data.state === "approved" ? "Your influencer account is live." : "We will review it and email you when your approval is complete. Your £100 credit and personal code are released at that point."}</CardDescription></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {data.signature && <p className="text-muted-foreground">Signed by {data.signature.typed_name} on {new Date(data.signature.signed_at).toLocaleString("en-GB")} (version {data.signature.version_label}).</p>}
            {data.state === "approved" && <Link href="/athlete/dashboard"><Button>Go to my dashboard</Button></Link>}
          </CardContent></Card>
      </Shell>
    );
  }

  const ag = data.agreement!;
  const allTicked = ticks.slice(0, ag.confirmations.length).every(Boolean);
  const sign = async () => {
    setError(""); setBusy(true);
    try {
      const r = await fetch("/api/influencer/agreement/sign", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: ag.id, confirmations: ticks.slice(0, ag.confirmations.length), typedName: typed }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error || "Something went wrong. Please try again."); return; }
      await qc.invalidateQueries({ queryKey: ["/api/influencer/agreement"] });
    } catch { setError("Something went wrong. Please try again."); } finally { setBusy(false); }
  };

  const acc = data.application!.accounts;
  const blocker = !allTicked ? "Tick all the confirmations above to sign." : typed.trim().length < 3 ? "Type your full name to sign." : "";
  return (
    <Shell>
      <h1 className="text-3xl font-bold mb-1">Your influencer agreement</h1>
      <p className="text-muted-foreground mb-6">Hi {data.application!.fullName.split(" ")[0]}, please read the agreement below, tick the confirmations and sign. Contracting business: <strong>{ag.entity}</strong>. Questions: <a className="underline" href={`mailto:${ag.contactEmail}`}>{ag.contactEmail}</a>. See our <a className="underline" href="/privacy-policy" target="_blank" rel="noreferrer">privacy notice</a>.</p>
      <Card className="mb-6"><CardContent className="pt-6"><div className="max-h-[420px] overflow-y-auto whitespace-pre-wrap break-words text-sm leading-relaxed pr-2" data-testid="agreement-text">{ag.body}</div>
        <p className="text-xs text-muted-foreground mt-3">Version {ag.label}</p></CardContent></Card>
      <Card className="mb-6"><CardHeader><CardTitle className="text-lg">Your confirmations</CardTitle><CardDescription>All of these must be ticked. Accounts on your application: {[acc.instagram && `Instagram ${acc.instagram}`, acc.tiktok && `TikTok ${acc.tiktok}`, acc.youtube && `YouTube ${acc.youtube}`].filter(Boolean).join(", ") || "none listed"}.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          {ag.confirmations.map((c, i) => (
            <div key={i} className="flex items-start gap-3"><Checkbox id={`c${i}`} checked={ticks[i]} onCheckedChange={(v) => setTicks((t) => t.map((x, j) => (j === i ? v === true : x)))} data-testid={`confirm-${i}`} />
              <Label htmlFor={`c${i}`} className="text-sm font-normal leading-snug cursor-pointer">{c}</Label></div>
          ))}
        </CardContent></Card>
      <Card><CardHeader><CardTitle className="text-lg">Sign</CardTitle><CardDescription>Type your full name exactly as in your application: <strong>{data.application!.fullName}</strong></CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Your full name" autoComplete="name" data-testid="input-signature" />
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <Button onClick={sign} disabled={busy || !!blocker} data-testid="button-sign">{busy ? "Signing…" : "Sign the agreement"}</Button>
          {blocker && <p className="text-sm text-amber-600 dark:text-amber-400">{blocker}</p>}
          <p className="text-xs text-muted-foreground">Typing your name and pressing the button is your electronic signature. We record the time and your connection details and email you a copy.</p>
        </CardContent></Card>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-background"><div className="container mx-auto px-4 py-10 max-w-3xl">{children}</div></div>;
}

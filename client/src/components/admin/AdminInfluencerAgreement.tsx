import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";

export interface AgreementInfo {
  active: { id: number; version_label: string; contracting_entity: string; contact_email: string; body: string; confirmations: string[] } | null;
  versions: { id: number; version_label: string; active: boolean; created_at: string }[];
  unfinished?: string[];
  areas: { key: string; label: string }[];
  passMark: number;
  defaults: { body: string; confirmations: string[]; contactEmail: string };
}

export function useAgreementInfo() {
  return useQuery<AgreementInfo>({
    queryKey: ["/api/admin/influencer-agreement"],
    queryFn: async () => { const r = await fetch("/api/admin/influencer-agreement", { credentials: "include" }); if (!r.ok) throw new Error("load"); return r.json(); },
  });
}

async function send(method: string, url: string, body?: any) {
  const r = await fetch(url, { method, credentials: "include", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json: j };
}

/** The agreement text, its five confirmations and the on/off switch. */
export function AgreementEditor() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data } = useAgreementInfo();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [entity, setEntity] = useState("");
  const [email, setEmail] = useState("");
  const [body, setBody] = useState("");
  const [conf, setConf] = useState<string[]>([]);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    const a = data.active;
    setLabel(a ? a.version_label : "v1");
    setEntity(a ? a.contracting_entity : "1st Rep Ltd");
    setEmail(a ? a.contact_email : data.defaults.contactEmail);
    setBody(a ? a.body : data.defaults.body);
    setConf(a ? a.confirmations : data.defaults.confirmations);
    setLive(!a);
  }, [data?.active?.id, !!data]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["/api/admin/influencer-agreement"] });
  const save = async () => {
    setBusy(true);
    const r = await send("PUT", "/api/admin/influencer-agreement", { versionLabel: label, contractingEntity: entity, contactEmail: email, body, confirmations: conf, makeLive: live });
    setBusy(false);
    if (!r.ok) return toast({ title: "Not saved", description: r.json.error || "Check the fields.", variant: "destructive" });
    toast({ title: live ? "Agreement saved and LIVE" : "Agreement saved (not live)", description: live ? "Pre-approval and signing are now switched on." : "Tick 'make live' when it is ready." });
    refresh();
  };
  const switchOff = async () => {
    if (!window.confirm("Switch the agreement off? Approvals will go back to a single step with no signing.")) return;
    const r = await send("POST", "/api/admin/influencer-agreement/switch-off");
    if (r.ok) { toast({ title: "Agreement switched off" }); refresh(); }
  };

  return (
    <Card data-testid="agreement-editor">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-lg">Influencer agreement</CardTitle>
            <CardDescription>{data?.active ? `LIVE: version ${data.active.version_label}. New applicants are pre-approved, sign, then you approve fully.` : "Not live. Approvals work in one step until you save an agreement and make it live."}</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {data?.active ? <Badge className="bg-green-500/20 text-green-600 border-green-500/30">Live</Badge> : <Badge variant="secondary">Off</Badge>}
            <Button size="sm" variant="outline" onClick={() => setOpen(!open)} data-testid="toggle-agreement-editor">{open ? "Close" : "Edit agreement"}</Button>
          </div>
        </div>
      </CardHeader>
      {open && (
        <CardContent className="space-y-4">
          {/\[[^\]\n]{3,}\]/.test(body) && <p className="text-sm text-destructive">The text still has notes in [square brackets]. Applicants will see them: replace each one with the real wording.</p>}
          <p className="text-xs text-amber-600 dark:text-amber-400">The starting text is a draft, not legal advice. Have a UK solicitor review it (worker status, minimum pay, tax, cancellation rights) and fill in the [bracketed] points before you make it live.</p>
          <div className="grid md:grid-cols-3 gap-3">
            <div><Label>Version name</Label><Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="v1" /></div>
            <div><Label>Contracting business</Label><Input value={entity} onChange={(e) => setEntity(e.target.value)} placeholder="1st Rep Ltd, company number, address" /></div>
            <div><Label>Monitored contact email</Label><Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@1strep.com" /></div>
          </div>
          <div><Label>Agreement text</Label><Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={18} className="font-mono text-xs" /></div>
          <div className="space-y-2"><Label>The five confirmations the applicant must tick</Label>
            {conf.map((c, i) => <Input key={i} value={c} onChange={(e) => setConf((p) => p.map((x, j) => (j === i ? e.target.value : x)))} />)}</div>
          <div className="flex items-center gap-2"><Checkbox id="make-live" checked={live} onCheckedChange={(v) => setLive(v === true)} /><Label htmlFor="make-live" className="font-normal cursor-pointer">Make this version live (turns on pre-approval and signing; earlier signatures keep the text they signed)</Label></div>
          <div className="flex gap-2 flex-wrap">
            <Button onClick={save} disabled={busy} data-testid="save-agreement">{busy ? "Saving…" : "Save agreement"}</Button>
            {data?.active && <Button variant="outline" onClick={switchOff}>Switch agreement off</Button>}
          </div>
        </CardContent>
      )}
    </Card>
  );
}

/** Step 1: score the five areas, record the evidence, pre-approve. */
export function PreApproveDialog({ app, onClose, onDone }: { app: any | null; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const { data } = useAgreementInfo();
  const areas = data?.areas || [];
  const [scores, setScores] = useState<Record<string, number>>({});
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [sendUnfinished, setSendUnfinished] = useState(false);
  useEffect(() => { setScores({}); setEvidence({}); setNotes(""); setOverrideReason(""); setSendUnfinished(false); }, [app?.id]);

  const picked = areas.every((a) => scores[a.key] !== undefined);
  const total = areas.reduce((t, a) => t + (scores[a.key] ?? 0), 0);
  const anyZero = areas.some((a) => scores[a.key] === 0);
  const passes = picked && total >= (data?.passMark || 7) && !anyZero;
  const missingEvidence = areas.filter((a) => (evidence[a.key] || "").trim().length < 2).map((a) => a.label);
  const unfinished = data?.unfinished || [];
  // Say why the button is off instead of leaving it greyed out with no explanation.
  const blocker = !picked ? "Score all five areas."
    : missingEvidence.length ? `Write what you saw (at least 2 letters) for: ${missingEvidence.join(", ")}.`
    : !passes && overrideReason.trim().length < 5 ? "Below the pass mark: give a reason (at least 5 letters)."
    : unfinished.length && !sendUnfinished ? "Finish the agreement text, or tick the box above to send it anyway."
    : "";

  const submit = async () => {
    setBusy(true);
    const r = await send("POST", `/api/admin/athlete-applications/${app.id}/pre-approve`, { scores, evidence, notes, overrideReason, sendUnfinished });
    setBusy(false);
    if (!r.ok) return toast({ title: "Not pre-approved", description: r.json.error || "Try again.", variant: "destructive" });
    if (r.json.emailed === false) toast({ title: "Pre-approved, but the email did not send", description: "Use 'Send email again' on their card in a few minutes.", variant: "destructive" });
    else toast({ title: "Pre-approved", description: `${app.full_name} has been emailed to review and sign the agreement.` });
    onDone();
  };

  return (
    <Dialog open={!!app} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Pre-approve {app?.full_name}</DialogTitle>
          <DialogDescription>Score each area 0 (insufficient), 1 (adequate) or 2 (strong) and note your evidence. Pass mark {data?.passMark || 7}/10 with no zero. They are then emailed to review and sign; nothing is released until you approve fully.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          {areas.map((a) => (
            <div key={a.key} className="grid grid-cols-[170px_90px_1fr] gap-2 items-center">
              <Label>{a.label}</Label>
              <select className="border rounded h-9 px-2 bg-background text-sm" value={scores[a.key] ?? ""} onChange={(e) => setScores((s) => ({ ...s, [a.key]: Number(e.target.value) }))} data-testid={`score-${a.key}`}>
                <option value="" disabled>Score</option><option value={0}>0</option><option value={1}>1</option><option value={2}>2</option>
              </select>
              <Input placeholder="Evidence (what you saw)" value={evidence[a.key] || ""} onChange={(e) => setEvidence((s) => ({ ...s, [a.key]: e.target.value }))} />
            </div>
          ))}
          <p className={`text-sm font-medium ${picked ? (passes ? "text-green-600" : "text-amber-600") : "text-muted-foreground"}`}>{picked ? `Total ${total}/10 ${passes ? "(passes)" : anyZero ? "(has a zero)" : "(below pass mark)"}` : "Score all five areas"}</p>
          {picked && !passes && <div><Label>Why pre-approve anyway?</Label><Input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} placeholder="Reason (recorded)" /></div>}
          <div><Label>Notes (optional)</Label><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
          {unfinished.length > 0 && (
            <div className="border border-amber-500/40 rounded p-3 text-sm space-y-2">
              <p className="text-amber-600 dark:text-amber-400 font-medium">The agreement is not finished. They would see these notes:</p>
              <ul className="list-disc pl-5 text-xs text-muted-foreground">{unfinished.map((n, i) => <li key={i}>{n}</li>)}</ul>
              <div className="flex items-center gap-2"><Checkbox id="send-unfinished" checked={sendUnfinished} onCheckedChange={(v) => setSendUnfinished(v === true)} /><Label htmlFor="send-unfinished" className="font-normal cursor-pointer">Send it anyway</Label></div>
            </div>
          )}
          {blocker && <p className="text-sm text-amber-600 dark:text-amber-400" data-testid="preapprove-blocker">{blocker}</p>}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={busy || !!blocker} data-testid="confirm-preapprove">{busy ? "Sending…" : "Pre-approve and email them"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The fixed copy of what the applicant signed. */
export function SignedCopyDialog({ appId, onClose }: { appId: string | null; onClose: () => void }) {
  const { data } = useQuery<any>({
    queryKey: ["/api/admin/athlete-applications", appId, "agreement"], enabled: !!appId,
    queryFn: async () => { const r = await fetch(`/api/admin/athlete-applications/${appId}/agreement`, { credentials: "include" }); return r.ok ? r.json() : null; },
  });
  return (
    <Dialog open={!!appId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Signed agreement</DialogTitle>
          <DialogDescription>{data ? `Signed by ${data.typed_name} on ${new Date(data.signed_at).toLocaleString("en-GB")} · version ${data.version_label} · ${data.contracting_entity} · IP ${data.ip || "unknown"}` : "Loading…"}</DialogDescription></DialogHeader>
        {data && (<>
          <div className="text-xs space-y-1">{(data.confirmations || []).map((c: any, i: number) => <p key={i}>✓ {c.text}</p>)}</div>
          <div className="whitespace-pre-wrap text-sm border rounded p-3 bg-muted/30">{data.agreement_body}</div>
        </>)}
      </DialogContent>
    </Dialog>
  );
}

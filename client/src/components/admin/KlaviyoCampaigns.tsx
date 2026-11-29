import { useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Send, Plus, ExternalLink } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { format } from "date-fns";

interface KStatus { connected: boolean; account?: string; timezone?: string; senderEmail?: string; senderName?: string; error?: string }
interface KTemplate { id: string; name: string; editorType: string; updated: string }
interface KAudience { id: string; name: string; kind: "list" | "segment"; profiles: number }
interface KCampaign {
  id: number; klaviyoCampaignId: string; name: string; subject: string; templateName: string; audienceSize: number;
  audiences: Array<{ id: string; name: string }>; scheduleAt: string | null; status: string; createdBy: string; createdAt: string;
  stats: Record<string, number> | null;
}

const TEST_AUDIENCE_NAME = "CRM Test (staff)";
const pct = (a?: number, b?: number) => (b && a !== undefined ? `${Math.round((a / b) * 1000) / 10}%` : "-");

/**
 * Sends campaigns through Klaviyo. Templates and audiences come straight from the Klaviyo account (Dan builds the
 * templates in Klaviyo's editor); everything sent here also shows up in Klaviyo, and Klaviyo can still be used directly.
 */
export default function KlaviyoCampaigns() {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [audienceIds, setAudienceIds] = useState<string[]>([]);
  const [subject, setSubject] = useState("");
  const [previewText, setPreviewText] = useState("");
  const [name, setName] = useState("");
  const [when, setWhen] = useState<"now" | "later">("now");
  const [scheduleLocal, setScheduleLocal] = useState("");
  const [force, setForce] = useState(false);

  const { data: status } = useQuery<KStatus>({ queryKey: ["/api/admin/klaviyo/status"], staleTime: 60_000 });
  const connected = !!status?.connected;
  const { data: templates = [] } = useQuery<KTemplate[]>({ queryKey: ["/api/admin/klaviyo/templates"], enabled: connected && open, staleTime: 60_000 });
  const { data: audiences = [] } = useQuery<KAudience[]>({ queryKey: ["/api/admin/klaviyo/audiences"], enabled: connected && open, staleTime: 30_000 });
  const { data: campaigns = [] } = useQuery<KCampaign[]>({ queryKey: ["/api/admin/klaviyo/campaigns"], enabled: connected, refetchInterval: 60_000 });

  const testAudience = audiences.find((a) => a.name === TEST_AUDIENCE_NAME);
  const chosen = audiences.filter((a) => audienceIds.includes(a.id));
  const total = chosen.reduce((n, a) => n + a.profiles, 0);
  const isTestOnly = chosen.length > 0 && chosen.every((a) => a.name === TEST_AUDIENCE_NAME);
  const template = useMemo(() => templates.find((t) => t.id === templateId), [templates, templateId]);

  const reset = () => { setTemplateId(""); setAudienceIds([]); setSubject(""); setPreviewText(""); setName(""); setWhen("now"); setScheduleLocal(""); setForce(false); };

  const launch = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/klaviyo/campaigns", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, subject, previewText, templateId, audienceIds, scheduleLocalUk: when === "later" ? scheduleLocal : null, force }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Could not send");
      return j;
    },
    onSuccess: (j: any) => {
      toast({ title: when === "later" ? "Campaign scheduled" : "Campaign is sending", description: `${j.size} people. You can also see it in Klaviyo.` });
      setOpen(false); reset();
      queryClient.invalidateQueries({ queryKey: ["/api/admin/klaviyo/campaigns"] });
    },
    onError: (e: any) => toast({ title: "Not sent", description: String(e?.message || e), variant: "destructive" }),
  });

  const cancel = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`/api/admin/klaviyo/campaigns/${id}/cancel`, { method: "POST", credentials: "include" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Could not cancel");
    },
    onSuccess: () => { toast({ title: "Campaign cancelled" }); queryClient.invalidateQueries({ queryKey: ["/api/admin/klaviyo/campaigns"] }); },
    onError: (e: any) => toast({ title: "Could not cancel", description: String(e?.message || e), variant: "destructive" }),
  });

  const submit = () => {
    if (!templateId || !audienceIds.length || !subject.trim()) { toast({ title: "Please choose a template, an audience and write a subject", variant: "destructive" }); return; }
    if (when === "later" && !scheduleLocal) { toast({ title: "Pick the date and time to send (UK time)", variant: "destructive" }); return; }
    const where = when === "later" ? `scheduled for ${scheduleLocal.replace("T", " ")} UK time` : "now";
    const msg = isTestOnly
      ? `Send a TEST of "${template?.name}" to the staff test list (${total} people) ${where}?`
      : `Send "${template?.name}" to ${total} people ${where}?\n\nThis cannot be undone once it starts. Did you test it on the staff test list first?`;
    if (window.confirm(msg)) launch.mutate();
  };

  if (!status) return null;
  if (!connected) {
    return (
      <Card className="mb-4">
        <CardHeader><CardTitle>Klaviyo</CardTitle><CardDescription>Klaviyo is not connected yet{status.error ? `: ${status.error}` : "."}</CardDescription></CardHeader>
      </Card>
    );
  }

  const statusColor = (s: string) => s === "Sent" ? "default" : s === "Cancelled" || s.includes("Deleted") ? "outline" : "secondary";
  const cancellable = (s: string) => ["Scheduled", "Preparing to schedule", "Draft", "Queued without Recipient Smart Sending"].includes(s) || s.startsWith("Queued");

  return (
    <Card className="mb-4" data-testid="klaviyo-campaigns">
      <CardHeader className="flex flex-row items-center justify-between gap-4">
        <div>
          <CardTitle className="flex items-center gap-2">Send with Klaviyo <Badge variant="secondary">{status.account}</Badge></CardTitle>
          <CardDescription>
            Pick a Klaviyo template and audience, then send or schedule it from here. It also shows up in Klaviyo, where you can still use everything else.
          </CardDescription>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" asChild><a href="https://www.klaviyo.com/login" target="_blank" rel="noreferrer"><ExternalLink className="h-4 w-4 mr-2" />Open Klaviyo</a></Button>
          <Button onClick={() => { reset(); setOpen(true); }} data-testid="button-new-klaviyo-campaign"><Plus className="h-4 w-4 mr-2" />New campaign</Button>
        </div>
      </CardHeader>
      <CardContent>
        {campaigns.length === 0 ? (
          <p className="text-sm text-muted-foreground">No campaigns sent from here yet. Tip: send your first one to the "{TEST_AUDIENCE_NAME}" audience.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-muted-foreground border-b"><th className="py-2 pr-3">Campaign</th><th className="pr-3">Audience</th><th className="pr-3">Status</th><th className="pr-3">When</th><th className="pr-3">Opened</th><th className="pr-3">Clicked</th><th className="pr-3">Orders</th><th></th></tr></thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={c.id} className="border-b align-top" data-testid={`klaviyo-campaign-${c.id}`}>
                    <td className="py-2 pr-3"><div className="font-medium">{c.name}</div><div className="text-xs text-muted-foreground">{c.subject}</div></td>
                    <td className="pr-3">{c.audiences?.map((a) => a.name).join(", ")}<div className="text-xs text-muted-foreground">{c.audienceSize} people</div></td>
                    <td className="pr-3"><Badge variant={statusColor(c.status) as any}>{c.status}</Badge></td>
                    <td className="pr-3 whitespace-nowrap">{format(new Date(c.scheduleAt || c.createdAt), "MMM dd, HH:mm")}</td>
                    <td className="pr-3">{c.stats ? pct(c.stats.opens_unique, c.stats.delivered || c.stats.recipients) : "-"}</td>
                    <td className="pr-3">{c.stats ? pct(c.stats.clicks_unique, c.stats.delivered || c.stats.recipients) : "-"}</td>
                    <td className="pr-3">{c.stats && c.stats.conversion_uniques !== undefined ? `${c.stats.conversion_uniques}${c.stats.conversion_value ? ` (£${Math.round(c.stats.conversion_value)})` : ""}` : "-"}</td>
                    <td>{cancellable(c.status) && <Button size="sm" variant="outline" onClick={() => window.confirm("Cancel this scheduled campaign?") && cancel.mutate(c.klaviyoCampaignId)}>Cancel</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New Klaviyo campaign</DialogTitle>
            <DialogDescription>Choose a template, who it goes to, write the subject, then send or schedule.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>Template (made in Klaviyo)</Label>
              <Select value={templateId} onValueChange={(v) => { setTemplateId(v); if (!name) setName(""); }}>
                <SelectTrigger data-testid="select-klaviyo-template"><SelectValue placeholder="Choose a template" /></SelectTrigger>
                <SelectContent>{templates.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label>Who gets it</Label>
              <div className="rounded-md border p-2 space-y-1 max-h-44 overflow-y-auto">
                {audiences.map((a) => (
                  <label key={a.id} className="flex items-center gap-2 text-sm cursor-pointer">
                    <Checkbox checked={audienceIds.includes(a.id)} onCheckedChange={(v) => setAudienceIds((cur) => v ? [...cur, a.id] : cur.filter((x) => x !== a.id))} />
                    <span>{a.name}</span><span className="text-muted-foreground">({a.profiles} people, {a.kind})</span>
                    {a.name === TEST_AUDIENCE_NAME && <Badge variant="outline">test</Badge>}
                  </label>
                ))}
                {audiences.length === 0 && <p className="text-sm text-muted-foreground">Loading audiences...</p>}
              </div>
              {testAudience && !audienceIds.length && (
                <Button variant="ghost" size="sm" className="mt-1" onClick={() => setAudienceIds([testAudience.id])}>Pick the staff test list</Button>
              )}
              <p className="text-xs text-muted-foreground mt-1">Total: {total} people. People who unsubscribed are skipped automatically by Klaviyo.</p>
            </div>
            <div><Label>Subject line</Label><Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="What customers see in their inbox" data-testid="input-klaviyo-subject" /></div>
            <div><Label>Preview text (optional)</Label><Input value={previewText} onChange={(e) => setPreviewText(e.target.value)} placeholder="The grey text next to the subject" /></div>
            <div><Label>Campaign name (optional, only for us)</Label><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Winter sale launch" /></div>
            <div>
              <Label>When</Label>
              <div className="flex gap-4 mt-1 text-sm">
                <label className="flex items-center gap-2"><input type="radio" checked={when === "now"} onChange={() => setWhen("now")} />Send now</label>
                <label className="flex items-center gap-2"><input type="radio" checked={when === "later"} onChange={() => setWhen("later")} />Schedule</label>
              </div>
              {when === "later" && (
                <div className="mt-2"><Input type="datetime-local" value={scheduleLocal} onChange={(e) => setScheduleLocal(e.target.value)} /><p className="text-xs text-muted-foreground mt-1">This is UK time, whatever time your computer is set to.</p></div>
              )}
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground"><Checkbox checked={force} onCheckedChange={(v) => setForce(!!v)} />Send again even if this template already went to this audience recently</label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Close</Button>
            <Button onClick={submit} disabled={launch.isPending} data-testid="button-send-klaviyo"><Send className="h-4 w-4 mr-2" />{launch.isPending ? "Working..." : when === "later" ? "Schedule" : "Send"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

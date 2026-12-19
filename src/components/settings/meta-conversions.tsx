'use client';
import { useEffect, useState } from 'react';
import { ChartNoAxesCombined, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from '@/components/ui/dialog';
type Settings = { dataset: string; test_code: string | null; enabled: boolean };
type Delivery = {
  id: string;
  dataset: string;
  event_name: string;
  state: string;
  detail: string;
  attempts: number;
  created_at: string;
  test: string | null;
};
const url = '/api/meta-conversions';
export function MetaConversions() {
  const [data, setData] = useState<{
    cronConfigured: boolean;
    destination: Settings | null;
    events: Delivery[];
  }>();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function refresh(body?: object) {
    setBusy(true);
    setError('');
    try {
      if (body) {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok)
          throw Error(
            (await response.json()).error || 'Could not save changes.'
          );
        setOpen(false);
      }
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw Error('Could not load Meta conversions.');
      setData(await response.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  const dest = data?.destination;
  const alert = error && (
    <p className="text-destructive px-5 pb-3" role="alert">
      {error}
    </p>
  );
  return (
    <section className="bg-card rounded-xl border">
      <div className="flex flex-wrap items-center gap-4 p-5">
        <div className="grid size-11 place-items-center rounded-xl bg-blue-500/10 text-blue-500">
          <ChartNoAxesCombined />
        </div>
        <div className="min-w-48 flex-1">
          <h3 className="font-semibold">Meta Conversions API</h3>
          <p className="text-muted-foreground mt-1">
            {dest
              ? (dest.enabled ? 'Configured' : 'Paused') +
                ' · Dataset ' +
                dest.dataset
              : 'Report outcomes from Instant Form leads through automations.'}
          </p>
        </div>
        <Button
          disabled={busy || !data}
          variant="outline"
          onClick={() => {
            setError('');
            setOpen(true);
          }}
        >
          {dest ? 'Manage' : 'Configure'}
        </Button>
      </div>
      {!open && alert}
      {data && !data.cronConfigured && (
        <p className="text-muted-foreground px-5 pb-4 text-sm">
          Pipeline triggers and conversion delivery require
          AUTOMATION_CRON_SECRET and a scheduled request to
          /api/automations/cron every minute.
        </p>
      )}
      {(dest || error) && (
        <div className="border-t px-5 pb-3">
          <div className="flex items-center justify-between py-2">
            <h4 className="font-medium">Recent deliveries</h4>
            <Button variant="ghost" disabled={busy} onClick={() => refresh()}>
              <RefreshCw />
              Refresh
            </Button>
          </div>
          {!data?.events.length && (
            <p className="text-muted-foreground">
              Add Send Meta conversion to an automation to start reporting
              outcomes.
            </p>
          )}
          {data?.events.map((event) => (
            <div
              key={event.id}
              className="flex flex-wrap items-start gap-3 border-t py-3"
            >
              <details className="min-w-40 flex-1">
                <summary className="cursor-pointer">
                  {event.event_name} · {event.test ? 'Test' : 'Live'} ·{' '}
                  {event.state}
                </summary>
                <p className="text-muted-foreground mt-2 text-xs break-all">
                  Dataset {event.dataset} · {event.attempts} attempts ·{' '}
                  {event.id}
                </p>
                <p>{event.detail}</p>
              </details>
              <time className="text-muted-foreground text-xs">
                {new Date(event.created_at).toLocaleString()}
              </time>
              {event.state === 'failed' && (
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() => refresh({ retry: event.id })}
                >
                  Retry
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Meta Conversions API</DialogTitle>
            <DialogDescription>
              Use the dataset and token from Meta Events Manager. Start with a
              test event before selecting live delivery in your automation.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              void refresh({
                ...Object.fromEntries(form),
                enabled: form.has('enabled'),
              });
            }}
          >
            <label className="block space-y-2">
              Dataset ID
              <Input
                required
                name="dataset"
                pattern="[0-9]+"
                inputMode="numeric"
                defaultValue={dest?.dataset}
              />
            </label>
            <label className="block space-y-2">
              Access token
              <Input
                required={!dest}
                type="password"
                autoComplete="new-password"
                name="token"
                placeholder={
                  dest ? 'Leave blank to keep this dataset’s token' : ''
                }
              />
            </label>
            <label className="block space-y-2">
              Test event code
              <Input
                name="test_code"
                defaultValue={dest?.test_code ?? ''}
                placeholder="TEST12345"
              />
            </label>
            <label className="flex min-h-10 items-center gap-3">
              <input
                name="enabled"
                type="checkbox"
                className="accent-primary size-5"
                defaultChecked={dest?.enabled ?? true}
              />
              Enable delivery
            </label>
            {open && alert}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Cancel
              </Button>
              <Button disabled={busy} type="submit">
                Save changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

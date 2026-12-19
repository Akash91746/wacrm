'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  FileText,
  RefreshCw,
  PanelsTopLeft,
  SlidersHorizontal,
  ArrowRight,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { MetaConversions } from './meta-conversions';
import { SettingsPanelHead } from './settings-panel-head';

type Form = {
  form_id: string;
  name: string;
  questions: { key: string; label: string; type: string }[];
  enabled: boolean;
  mapping: Record<string, string>;
};
type Page = { page_id: string; name: string; meta_forms: Form[] };
type Data = {
  pages: Page[];
  configured: boolean;
  available: { id: string; name: string }[] | null;
  discoveryError: boolean;
  fields: { id: string; field_name: string }[];
  history: {
    lead_id: string;
    page_id: string;
    form_id: string;
    received_at: string;
    error: string | null;
    submission: Record<string, unknown> | null;
  }[];
};
const endpoint = '/api/meta-leads';
const selectClass =
  'min-h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring';
async function request(body?: object) {
  const response = await fetch(
    endpoint,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' }
  );
  const result = await response.json();
  if (!response.ok)
    throw Error(result.error || 'Could not load the integration.');
  return result;
}
export function Integrations() {
  const params = useSearchParams();
  const [data, setData] = useState<Data>();
  const [error, setError] = useState(
    params.get('meta') === 'failed'
      ? 'Facebook connection interrupted. Please try again.'
      : ''
  );
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<{ page: Page; form: Form }>();
  const [disconnect, setDisconnect] = useState<Page>();
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    request()
      .then((result) => {
        if (active) setData(result);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  async function act(body?: object) {
    setBusy(true);
    setError('');
    try {
      if (body) {
        const result = await request(body);
        if (result.url) {
          window.location.assign(result.url);
          return;
        }
        setEditor(undefined);
        setDisconnect(undefined);
      }
      setData(await request());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Please retry.');
    } finally {
      setBusy(false);
    }
  }
  function edit(page: Page, form: Form) {
    setError('');
    const defaults: Record<string, string> = {
      full_name: 'name',
      phone_number: 'phone',
      email: 'email',
      company_name: 'company',
    };
    const next: Record<string, string> = {};
    for (const q of form.questions) {
      const target = Object.keys(form.mapping).length
        ? form.mapping[q.key]
        : defaults[q.type?.toLowerCase()] || defaults[q.key];
      if (typeof target === 'string' && !Object.values(next).includes(target))
        next[q.key] = target;
    }
    setMapping(next);
    setEnabled(form.enabled);
    setEditor({ page, form });
  }
  const targets = [
    ['phone', 'Phone number'],
    ['name', 'Name'],
    ['email', 'Email'],
    ['company', 'Company'],
    ...(data?.fields || []).map((f) => [f.id, f.field_name]),
  ];
  const alert = error && (
    <p role="alert" className="text-destructive text-sm">
      {error}
    </p>
  );
  const missing = enabled && !Object.values(mapping).includes('phone');
  return (
    <div className="space-y-5 text-sm" aria-busy={busy}>
      <SettingsPanelHead
        title="Integrations"
        description="Connect lead sources to your workspace."
      />
      {!editor && !disconnect && alert}
      {!data ? (
        error ? (
          <Button variant="outline" onClick={() => act()}>
            Retry
          </Button>
        ) : (
          <p role="status">Loading integrations…</p>
        )
      ) : (
        <>
          <section className="bg-card divide-y rounded-xl border">
            <div className="flex flex-wrap items-center gap-4 p-5">
              <div className="grid size-11 place-items-center rounded-xl bg-blue-500/10 text-blue-500">
                <PanelsTopLeft />
              </div>
              <div className="min-w-48 flex-1">
                <h3 className="font-semibold">Meta Lead Ads</h3>
                <p className="text-muted-foreground mt-1">
                  Sync Facebook and Instagram Instant Forms to contacts in real
                  time.
                </p>
              </div>
              {data.configured && (
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => act({ action: 'login' })}
                >
                  Connect with Facebook
                </Button>
              )}
            </div>
            {!data.configured && (
              <details className="p-5" open={!data.pages.length}>
                <summary className="cursor-pointer font-medium">
                  Set up Meta Lead Ads
                </summary>
                <p className="text-muted-foreground mt-3">
                  Set the following variables on the server, then restart WACRM.
                  Use a public HTTPS address for live delivery.
                </p>
                <code className="bg-muted mt-3 block rounded-lg p-3 text-xs leading-6 break-all">
                  META_LEADS_APP_ID
                  <br />
                  META_LEADS_APP_SECRET
                  <br />
                  META_LEADS_VERIFY_TOKEN
                  <br />
                  NEXT_PUBLIC_SITE_URL
                </code>
                <p className="mt-4 font-medium">Register these URLs in Meta</p>
                <dl className="mt-4 grid gap-2 text-xs">
                  {[
                    ['Facebook login redirect', '/api/meta-leads'],
                    ['Page webhook · leadgen', '/api/meta-leads/webhook'],
                  ].map(([title, path]) => (
                    <div key={path}>
                      <dt className="text-muted-foreground">{title}</dt>
                      <dd className="mt-1 font-mono break-all">
                        {process.env.NEXT_PUBLIC_SITE_URL}
                        {path}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
            {data.discoveryError && (
              <p role="alert" className="p-4">
                Could not retrieve Pages. Reconnect with Facebook.
              </p>
            )}
            {data.available && (
              <div className="space-y-2 p-5">
                <div className="flex items-center justify-between">
                  <h4 className="font-medium">Choose Facebook Pages</h4>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => act({ action: 'close' })}
                  >
                    Done
                  </Button>
                </div>
                {!data.available.length && (
                  <p>No Pages found. Check your Facebook Page permissions.</p>
                )}
                {data.available.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-2"
                  >
                    <span>{p.name}</span>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => act({ action: 'connect', pageId: p.id })}
                    >
                      {data.pages.some((page) => page.page_id === p.id)
                        ? 'Reconnect'
                        : 'Connect'}
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {data.pages.map((page) => (
              <div key={page.page_id}>
                <div className="bg-muted/30 flex flex-wrap items-center gap-2 px-5 py-3">
                  <h4 className="mr-auto font-semibold">{page.name}</h4>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      act({ action: 'refresh', pageId: page.page_id })
                    }
                  >
                    <RefreshCw />
                    Refresh forms
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setError('');
                      setDisconnect(page);
                    }}
                  >
                    Disconnect
                  </Button>
                </div>
                {!page.meta_forms.length && (
                  <p className="text-muted-foreground p-5">
                    No forms loaded. Refresh after publishing a form or updating
                    Page access.
                  </p>
                )}
                <div className="divide-y px-5">
                  {page.meta_forms.map((form) => (
                    <div
                      key={form.form_id}
                      className="flex flex-wrap items-center gap-3 py-4"
                    >
                      <FileText className="text-muted-foreground size-5" />
                      <div className="min-w-32 flex-1">
                        <p className="font-medium break-words">{form.name}</p>
                        <p className="text-muted-foreground text-xs">
                          {form.questions.length} questions ·{' '}
                          {Object.keys(form.mapping).length} mapped
                        </p>
                      </div>
                      <span
                        className={
                          form.enabled
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-muted-foreground'
                        }
                      >
                        {form.enabled ? 'Sync on' : 'Paused'}
                      </span>
                      <Button
                        className="min-h-10"
                        variant="outline"
                        disabled={busy}
                        onClick={() => edit(page, form)}
                      >
                        <SlidersHorizontal />
                        Map fields
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </section>
          <MetaConversions />
          <section className="bg-card rounded-xl border px-5">
            <div className="flex items-center justify-between py-4">
              <h3 className="font-semibold">Recent submissions</h3>
              <Button variant="ghost" disabled={busy} onClick={() => act()}>
                <RefreshCw className={busy ? 'animate-spin' : ''} />
                Refresh
              </Button>
            </div>
            {!data.history.length && (
              <p className="text-muted-foreground pb-5">
                New submissions will appear here once you enable sync for a
                form.
              </p>
            )}
            {data.history.map((row) => (
              <div
                key={row.lead_id}
                className="flex flex-wrap items-start gap-3 border-t py-4"
              >
                <details className="min-w-0 flex-1">
                  <summary className="cursor-pointer font-medium">
                    {data.pages
                      .find((p) => p.page_id === row.page_id)
                      ?.meta_forms.find((f) => f.form_id === row.form_id)
                      ?.name || row.form_id}{' '}
                    ·{' '}
                    {row.submission
                      ? 'Imported'
                      : row.error
                        ? 'Needs attention'
                        : 'Pending'}
                  </summary>
                  <p className="text-muted-foreground my-2 text-xs">
                    Lead {row.lead_id}
                  </p>
                  {row.submission &&
                    Object.entries({
                      ...row.submission,
                      ...(row.submission.answers as object),
                    })
                      .filter(([key]) => key !== 'answers')
                      .map(([key, value]) => (
                        <p className="break-words" key={key}>
                          <span className="text-muted-foreground">
                            {key} ·{' '}
                          </span>
                          {String(value)}
                        </p>
                      ))}
                </details>
                {row.error && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      act({ action: 'retry', leadId: row.lead_id })
                    }
                  >
                    Retry
                  </Button>
                )}
                <time className="text-muted-foreground text-xs">
                  {new Date(row.received_at).toLocaleString()}
                </time>
                {row.error && (
                  <p className="text-destructive basis-full">{row.error}</p>
                )}
              </div>
            ))}
          </section>
        </>
      )}
      <Dialog
        open={!!editor}
        onOpenChange={(open) => {
          if (!open && !busy) setEditor(undefined);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Map fields</DialogTitle>
            <DialogDescription>
              {editor?.page.name} · {editor?.form.name}
            </DialogDescription>
          </DialogHeader>
          <p className="text-muted-foreground text-sm">
            Match each question to a contact field. Include the country code in
            phone numbers. Unmapped answers stay in sync history.
          </p>
          {editor?.form.questions.map((q) => (
            <label
              key={q.key}
              className="grid items-center gap-2 text-sm sm:grid-cols-[1fr_auto_1fr]"
            >
              <span className="break-words">{q.label || q.key}</span>
              <ArrowRight className="text-muted-foreground hidden size-4 sm:block" />
              <select
                className={selectClass}
                value={mapping[q.key] || ''}
                onChange={(e) => {
                  const next = { ...mapping };
                  if (e.target.value) next[q.key] = e.target.value;
                  else delete next[q.key];
                  setMapping(next);
                }}
              >
                <option value="">Skip field</option>
                {targets.map(([id, name]) => (
                  <option
                    key={id}
                    value={id}
                    disabled={
                      mapping[q.key] !== id &&
                      Object.values(mapping).includes(id)
                    }
                  >
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="flex min-h-11 items-center gap-3 border-t pt-3 text-sm font-medium">
            <input
              className="accent-primary size-5"
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
            />
            Sync new submissions
          </label>
          {missing && (
            <p role="alert" className="text-destructive text-sm">
              Map a phone number to enable sync.
            </p>
          )}
          {alert}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setEditor(undefined)}
            >
              Cancel
            </Button>
            <Button
              disabled={busy || missing}
              onClick={() =>
                act({
                  action: 'save',
                  pageId: editor?.page.page_id,
                  formId: editor?.form.form_id,
                  mapping,
                  enabled,
                })
              }
            >
              {busy ? 'Saving…' : 'Save changes'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!disconnect}
        onOpenChange={(open) => {
          if (!open) setDisconnect(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect {disconnect?.name}?</DialogTitle>
            <DialogDescription>
              This stops new imports and removes Page credentials and field
              mappings. Imported contacts and sync history stay in WACRM.
            </DialogDescription>
          </DialogHeader>
          {alert}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDisconnect(undefined)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                act({ action: 'disconnect', pageId: disconnect?.page_id })
              }
            >
              Disconnect
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import {
  launchSignup,
  loadFacebook,
  type SignupConfig,
  type SignupMode,
} from '@/lib/whatsapp/signup-client';

type Selection = { state: string; display: string; needsPin: boolean };

async function submit<T>(
  payload: object,
  signal: AbortSignal,
  path = 'signup'
): Promise<T> {
  const response = await fetch('/api/whatsapp/' + path, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-wa-signup': '1' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw Error('Connection failed');
  return response.json();
}

export function WhatsAppSignup({
  manual,
  toggleManual,
  connected,
  onSaved,
}: {
  manual: boolean;
  toggleManual: () => void;
  connected: boolean;
  onSaved: () => Promise<void>;
}) {
  const t = useTranslations('Settings.whatsapp.signup');
  const [config, setConfig] = useState<SignupConfig>();
  const [selection, setSelection] = useState<Selection>();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'loading' | 'popup' | 'saving'>();
  const controller = useRef<AbortController | null>(null);
  const close = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      close.current?.();
      controller.current?.abort();
    },
    []
  );

  function reset() {
    close.current?.();
    controller.current?.abort();
    setConfig(undefined);
    setSelection(undefined);
    setBusy(undefined);
    setError('');
    setPin('');
  }

  async function prepare() {
    reset();
    const request = new AbortController();
    controller.current = request;
    setBusy('loading');
    try {
      const setup = await submit<SignupConfig>(
        { action: 'begin' },
        request.signal
      );
      if (!setup.state) {
        setError(t('unavailable'));
        return;
      }
      await loadFacebook(setup);
      if (!request.signal.aborted) setConfig(setup);
    } catch {
      if (!request.signal.aborted) setError(t('failed'));
    } finally {
      if (!request.signal.aborted) setBusy(undefined);
    }
  }

  function start(mode: SignupMode) {
    const signal = controller.current?.signal;
    if (!config || !signal) return;
    setBusy('popup');
    const fail = () => {
      if (signal.aborted) return;
      reset();
      setError(t('failed'));
    };
    close.current = launchSignup(
      config,
      async (code, assets) => {
        setBusy('loading');
        try {
          const number = await submit<Selection>(
            { action: 'authorize', state: config.state, code, ...assets },
            signal
          );
          if (signal.aborted) return;
          setSelection(number);
          setBusy(undefined);
        } catch {
          fail();
        }
      },
      fail,
      mode
    );
  }

  async function confirm() {
    const signal = controller.current?.signal;
    if (!selection || !signal) return;
    setBusy('saving');
    try {
      const result = await submit<{ success: boolean }>(
        { signup_state: selection.state, pin },
        signal,
        'config'
      );
      if (!result.success) throw Error('Save failed');
      reset();
      await onSaved();
    } catch {
      if (!signal.aborted) {
        reset();
        setError(t('failed'));
      }
    }
  }

  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex items-start gap-3">
          <MessageCircle
            className="text-primary mt-1 size-5 shrink-0"
            aria-hidden
          />
          <div className="space-y-1">
            <h3 className="font-medium">
              {selection ? selection.display : t('title')}
            </h3>
            <p className="text-muted-foreground text-sm" aria-live="polite">
              {busy === 'popup'
                ? t('waiting')
                : selection
                  ? t(connected ? 'replace' : 'confirm')
                  : config
                    ? t('choose')
                    : t('hint')}
            </p>
          </div>
        </div>
        {selection?.needsPin && (
          <label className="block space-y-2 text-sm">
            <span>{t('pin')}</span>
            <Input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
          </label>
        )}
        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {busy ? (
            <Loader2
              aria-label={t('waiting')}
              className="size-5 animate-spin"
            />
          ) : selection ? (
            <Button
              disabled={selection.needsPin && pin.length !== 6}
              onClick={confirm}
            >
              {t('connect')}
            </Button>
          ) : config ? (
            <>
              <Button onClick={() => start('cloud_api')}>
                WhatsApp Cloud API
              </Button>
              {config.coexistence_enabled && (
                <Button variant="outline" onClick={() => start('coexistence')}>
                  WhatsApp Business App
                </Button>
              )}
            </>
          ) : (
            <Button onClick={prepare}>
              {t(connected ? 'reconnect' : 'start')}
            </Button>
          )}
          {config || busy ? (
            <Button
              variant="ghost"
              disabled={busy === 'saving'}
              onClick={reset}
            >
              {t('cancel')}
            </Button>
          ) : (
            <Button
              variant="ghost"
              aria-expanded={manual}
              onClick={toggleManual}
            >
              {t(manual ? 'hide' : 'manual')}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

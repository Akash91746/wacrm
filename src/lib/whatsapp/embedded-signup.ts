import { cookies } from 'next/headers';
import { encrypt, decrypt } from './encryption';
import { metaApiBase, metaApiVersion } from './meta-version';

const id = /^\d{1,40}$/;
const cookieName = 'wa_signup';
const permissions = [
  'whatsapp_business_management',
  'whatsapp_business_messaging',
];

export function signupConfig() {
  const app_id = process.env.META_APP_ID?.trim();
  const config_id = process.env.META_SIGNUP_CONFIG_ID?.trim();
  const secret = process.env.META_APP_SECRET?.trim();
  if (
    !app_id ||
    !config_id ||
    !id.test(app_id) ||
    !id.test(config_id) ||
    !secret ||
    secret.includes(',') ||
    !process.env.META_SIGNUP_VERIFY_TOKEN
  )
    return null;
  return {
    app_id,
    config_id,
    api_version: metaApiVersion(),
    coexistence_enabled: process.env.META_SIGNUP_COEXISTENCE === 'true',
  };
}

type Credentials = {
  phone_number_id: string;
  waba_id: string;
  access_token: string;
  needsPin: boolean;
};

export async function signupSession(accountId: string, userId: string) {
  const jar = await cookies();
  const config = signupConfig();
  const binding = JSON.stringify([accountId, userId, config]);
  const options = {
    httpOnly: true,
    sameSite: 'strict' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/api/whatsapp',
  };
  return {
    save(credentials?: Credentials) {
      const state = crypto.randomUUID();
      const sealed = encrypt(
        JSON.stringify({
          binding,
          state,
          credentials,
          expires: Date.now() + 600000,
        })
      );
      if (sealed.length > 3900) throw Error('Signup session too large');
      jar.set(cookieName, sealed, { ...options, maxAge: 600 });
      return state;
    },
    read(state: unknown): { credentials?: Credentials } | null {
      const value = jar.get(cookieName)?.value;
      if (!config || !value || typeof state !== 'string') return null;
      try {
        const data = JSON.parse(decrypt(value));
        return data.binding === binding &&
          data.state === state &&
          data.expires > Date.now()
          ? data
          : null;
      } catch {
        return null;
      }
    },
    clear() {
      jar.set(cookieName, '', { ...options, maxAge: 0 });
    },
  };
}

type Phone = {
  id: string;
  status: string;
  platform_type: string;
  is_on_biz_app?: boolean;
  display_phone_number?: string;
};
type Grant = {
  is_valid: boolean;
  app_id: string;
  scopes: string[];
  expires_at?: number;
  data_access_expires_at?: number;
  granular_scopes?: { scope: string; target_ids?: string[] }[];
};

async function graph<T>(
  path: string,
  query: Record<string, string>,
  token?: string
): Promise<T> {
  const response = await fetch(
    metaApiBase() + '/' + path + '?' + new URLSearchParams(query),
    {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    }
  );
  if (!response.ok) throw Error('Meta authorization failed');
  return response.json();
}

export async function authorizeSignup(body: Record<string, unknown>) {
  const config = signupConfig();
  const { code, waba_id, phone_number_id, signup_event } = body;
  const coexist = signup_event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING';
  if (
    !config ||
    typeof code !== 'string' ||
    !code ||
    code.length > 4096 ||
    typeof waba_id !== 'string' ||
    !id.test(waba_id) ||
    (coexist
      ? !config.coexistence_enabled
      : signup_event !== undefined && signup_event !== 'FINISH') ||
    ((!coexist || phone_number_id !== undefined) &&
      (typeof phone_number_id !== 'string' || !id.test(phone_number_id)))
  ) {
    throw Error('Invalid selection');
  }
  const secret = process.env.META_APP_SECRET!.trim();
  const { access_token } = await graph<{ access_token: string }>(
    'oauth/access_token',
    {
      client_id: config.app_id,
      client_secret: secret,
      code,
    }
  );
  if (!access_token || typeof access_token !== 'string')
    throw Error('Missing token');
  const { data: grant } = await graph<{ data: Grant }>(
    'debug_token',
    { input_token: access_token },
    config.app_id + '|' + secret
  );
  const expired = [grant.expires_at, grant.data_access_expires_at].some(
    (time) =>
      time !== undefined &&
      (!Number.isInteger(time) || (time !== 0 && time <= Date.now() / 1000))
  );
  if (
    grant.is_valid !== true ||
    expired ||
    grant.app_id !== config.app_id ||
    !permissions.every((scope) => grant.scopes.includes(scope)) ||
    grant.granular_scopes?.some(
      (scope) =>
        permissions.includes(scope.scope) &&
        scope.target_ids?.length &&
        !scope.target_ids.includes(waba_id)
    )
  )
    throw Error('Invalid grant');

  const query: Record<string, string> = {
    fields: 'id,status,platform_type,is_on_biz_app,display_phone_number',
    limit: '100',
  };
  const matches: Phone[] = [];
  for (let page = 0; page < 5; page++) {
    const result = await graph<{
      data: Phone[];
      paging?: { next?: string; cursors?: { after?: string } };
    }>(waba_id + '/phone_numbers', query, access_token);
    matches.push(
      ...result.data.filter((phone) =>
        phone_number_id
          ? phone.id === phone_number_id
          : phone.is_on_biz_app && phone.platform_type === 'CLOUD_API'
      )
    );
    if ((phone_number_id && matches.length) || !result.paging?.next) break;
    const after = result.paging.cursors?.after;
    if (!after || page === 4) throw Error('Incomplete number list');
    query.after = after;
  }
  const phone = matches[0];
  if (
    matches.length !== 1 ||
    !id.test(phone.id) ||
    (coexist && phone.is_on_biz_app !== true) ||
    (phone.is_on_biz_app && !config.coexistence_enabled) ||
    (phone.platform_type !== 'CLOUD_API' &&
      !(
        phone.platform_type === 'NOT_APPLICABLE' &&
        phone.status === 'PENDING' &&
        !phone.is_on_biz_app
      )) ||
    (!phone.is_on_biz_app && !['CONNECTED', 'PENDING'].includes(phone.status))
  )
    throw Error('Check phone status');
  return {
    display: phone.display_phone_number || phone.id,
    credentials: {
      phone_number_id: phone.id,
      waba_id,
      access_token,
      needsPin: !phone.is_on_biz_app && phone.status === 'PENDING',
    },
  };
}

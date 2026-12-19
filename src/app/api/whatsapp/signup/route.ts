import {
  requireRole,
  UnauthorizedError,
  ForbiddenError,
  toErrorResponse,
} from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import {
  authorizeSignup,
  signupConfig,
  signupSession,
} from '@/lib/whatsapp/embedded-signup';

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    if (request.headers.get('x-wa-signup') !== '1')
      return new Response(null, { status: 403 });
    const limit = checkRateLimit(
      'wa-signup:' + userId,
      RATE_LIMITS.whatsappAdmin
    );
    if (!limit.success) return rateLimitResponse(limit);
    const config = signupConfig();
    if (!config) return Response.json({ enabled: false });
    const body = await request.json();
    const session = await signupSession(accountId, userId);
    if (body.action === 'begin')
      return Response.json({ ...config, state: session.save() });
    const current = session.read(body.state);
    if (body.action !== 'authorize' || !current || current.credentials)
      return new Response(null, { status: 403 });
    session.clear();
    const { credentials, display } = await authorizeSignup(body);
    return Response.json({
      display,
      needsPin: credentials.needsPin,
      state: session.save(credentials),
    });
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError)
      return toErrorResponse(error);
    return Response.json(
      {
        error:
          'Check your Meta permissions and selected phone number, then reconnect.',
      },
      { status: 400 }
    );
  }
}

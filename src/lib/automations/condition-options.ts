export const MAX_RULES = 10;
export const contactFields = ['name', 'email', 'phone', 'company'];
export const windowChecks = ['windowOpen', 'windowClosed', 'windowExpiring', 'neverMessaged'] as const;
export const replyScopes = ['workflow', 'after_send', 'latest', 'captured'] as const;
export const replyOperators = [
  'exists',
  'missing',
  'contains',
  'equals',
  'starts_with',
  'excludes',
  'choice',
  'type',
] as const;
export const replyTypes = [
  'text',
  'interactive',
  'image',
  'video',
  'audio',
  'document',
  'location',
];
export const needsReplyValue = (operator: unknown) =>
  operator !== 'exists' && operator !== 'missing';

// Preserve saved rules from the old free-text field picker without accepting
// PostgREST expressions or embedded relations.
export const readableContactFields = [
  ...contactFields,
  'id',
  'user_id',
  'avatar_url',
  'created_at',
  'updated_at',
  'account_id',
  'phone_normalized',
  'wa_user_id',
  'wa_parent_user_id',
  'wa_username',
  'referral_source',
  'referral_received_at',
];

import { expect, it } from 'vitest';
import { matchesReply } from './reply-condition';
import { validateStepsForActivation } from './validate';

const reply = {
  content_text: '  YES please ',
  interactive_reply_id: 'Buy',
  content_type: 'interactive',
};
it.each([
  ['equals', 'yes please', true],
  ['equals', 'yes', false],
  ['contains', 'PLEASE', true],
  ['starts_with', 'yes', true],
  ['excludes', 'no', true],
  ['choice', 'buy', false],
  ['choice', 'Buy', true],
  ['type', 'interactive', true],
  ['missing', '', false],
  ['exists', '', true],
] as const)('checks %s with "%s"', (operator, value, result) => {
  expect(matchesReply({ subject: 'reply', operator, value }, reply)).toBe(
    result
  );
});

it('never treats silence or a textless attachment as a negative text match', () => {
  const cfg = {
    subject: 'reply',
    operator: 'excludes',
    value: 'stop',
  } as const;
  expect(matchesReply(cfg, null)).toBe(false);
  expect(matchesReply(cfg, { content_type: 'image' })).toBe(false);
});

it('rejects malformed rules, unsafe fields, oversized and nested groups before activation', () => {
  const valid = { subject: 'reply', scope: 'latest', operator: 'exists' };
  for (const rules of [
    [],
    [null],
    [{ subject: 'group' }],
    [Array(2)],
    Array(11).fill(valid),
    [{ subject: 'unknown' }],
    [{ ...valid, scope: 'bad' }],
    [{ ...valid, operator: 'unknown' }],
    [{ ...valid, operator: 'contains', value: ' ' }],
    [{ ...valid, operator: 'type', value: 'unknown' }],
    [{ subject: 'contact_field', operand: '*,accounts(*)', value: 'x' }],
    [{ subject: 'deal', stage_id: 's' }],
  ]) {
    expect(
      validateStepsForActivation([
        {
          step_type: 'condition',
          step_config: { subject: 'group', match: 'all', rules },
        },
      ])
    ).not.toHaveLength(0);
  }
});

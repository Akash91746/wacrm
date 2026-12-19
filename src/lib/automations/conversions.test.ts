import { describe, expect, it } from 'vitest';
import { buildConversion, type Conversion } from './conversions';
import { validateStepsForActivation } from './validate';
const source = {
  time: Math.floor(Date.now() / 1000),
  id: 'stage-event',
  lead_id: '9007199254740993',
  value: 0,
  currency: 'INR',
};
const dest = { dataset: '123', account_id: 'first', test_code: 'TEST123' };
const config: Conversion = {
  event_name: 'Purchase',
  money: 'deal',
  mode: 'test',
};
describe('CRM conversion events', () => {
  it('retains lead precision and zero amount without contact data', () => {
    const payload = buildConversion(config, source, dest);
    expect(payload.test_event_code).toBe('TEST123');
    expect(payload.data[0].user_data).toEqual({ lead_id: '9007199254740993' });
    expect(payload.data[0].custom_data).toMatchObject({
      value: 0,
      currency: 'INR',
    });
  });
  it('separates live events, tenants and distinct transitions', () => {
    const event = buildConversion(config, source, dest).data[0];
    expect(buildConversion(config, source, dest).data[0]).toEqual(event);
    const live = buildConversion({ ...config, mode: 'live' }, source, dest);
    expect(live).not.toHaveProperty('test_event_code');
    expect(
      new Set([
        event.event_id,
        live.data[0].event_id,
        buildConversion(config, source, { ...dest, account_id: 'other' })
          .data[0].event_id,
        buildConversion(config, { ...source, id: 'another' }, dest).data[0]
          .event_id,
      ]).size
    ).toBe(4);
  });
  it('fails closed on missing test codes, invalid amounts, stale or missing lead attribution', () => {
    expect(() =>
      buildConversion(config, source, { ...dest, test_code: '' })
    ).toThrow();
    for (const changes of [
      { lead_id: '' },
      { time: 1 },
      { value: -1 },
      { currency: 'inr' },
    ]) {
      expect(() =>
        buildConversion(config, { ...source, ...changes }, dest)
      ).toThrow();
    }
    expect(
      validateStepsForActivation([
        {
          step_type: 'send_meta_conversion',
          step_config: { ...config, money: 'none' },
        },
      ])
    ).toHaveLength(1);
  });
});

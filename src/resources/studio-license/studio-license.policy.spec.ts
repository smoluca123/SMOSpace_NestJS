import { StudioLicensePlan } from '@prisma/client';
import {
  evaluateHwidResetQuota,
  generateFormattedLicenseKey,
} from './studio-license.policy';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('studio-license.policy', () => {
  const now = new Date('2026-06-01T12:00:00.000Z');

  it('forbids self-service HWID reset for MONTHLY plan', () => {
    const quota = evaluateHwidResetQuota(StudioLicensePlan.MONTHLY, [], now);
    expect(quota.allowed).toBe(false);
    expect(quota.can_reset_now).toBe(false);
    expect(quota.limit).toBe(0);
    expect(quota.remaining).toBe(0);
    expect(quota.next_reset_at).toBeNull();
  });

  it('allows LIFETIME plan 1 reset per 60 days and calculates next_reset_at accurately', () => {
    // 0 resets so far -> allowed
    const fresh = evaluateHwidResetQuota(StudioLicensePlan.LIFETIME, [], now);
    expect(fresh.allowed).toBe(true);
    expect(fresh.can_reset_now).toBe(true);
    expect(fresh.remaining).toBe(1);

    // 1 reset 20 days ago -> blocked until +60d from that reset
    const twentyDaysAgo = new Date(now.getTime() - 20 * DAY_MS);
    const exhausted = evaluateHwidResetQuota(
      StudioLicensePlan.LIFETIME,
      [twentyDaysAgo],
      now,
    );
    expect(exhausted.can_reset_now).toBe(false);
    expect(exhausted.used_in_window).toBe(1);
    expect(exhausted.remaining).toBe(0);
    expect(exhausted.next_reset_at).toBe(
      new Date(twentyDaysAgo.getTime() + 60 * DAY_MS).toISOString(),
    );

    // 1 reset 61 days ago -> window rolled over, allowed again
    const sixtyOneDaysAgo = new Date(now.getTime() - 61 * DAY_MS);
    const renewed = evaluateHwidResetQuota(
      StudioLicensePlan.LIFETIME,
      [sixtyOneDaysAgo],
      now,
    );
    expect(renewed.can_reset_now).toBe(true);
    expect(renewed.remaining).toBe(1);
  });

  it('allows SIX_MONTH plan up to 2 resets per 180 days', () => {
    const d1 = new Date(now.getTime() - 100 * DAY_MS);
    const d2 = new Date(now.getTime() - 10 * DAY_MS);

    const afterOne = evaluateHwidResetQuota(
      StudioLicensePlan.SIX_MONTH,
      [d1],
      now,
    );
    expect(afterOne.can_reset_now).toBe(true);
    expect(afterOne.used_in_window).toBe(1);
    expect(afterOne.remaining).toBe(1);

    const afterTwo = evaluateHwidResetQuota(
      StudioLicensePlan.SIX_MONTH,
      [d1, d2],
      now,
    );
    expect(afterTwo.can_reset_now).toBe(false);
    expect(afterTwo.used_in_window).toBe(2);
    expect(afterTwo.remaining).toBe(0);
    // Next reset opens 180 days after the older of the 2 resets (d1).
    expect(afterTwo.next_reset_at).toBe(
      new Date(d1.getTime() + 180 * DAY_MS).toISOString(),
    );
  });

  it('generates formatted keys with plan-specific prefixes', () => {
    expect(generateFormattedLicenseKey(StudioLicensePlan.MONTHLY)).toMatch(
      /^TS-1MON-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/,
    );
    expect(generateFormattedLicenseKey(StudioLicensePlan.SIX_MONTH)).toMatch(
      /^TS-6MON-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/,
    );
    expect(generateFormattedLicenseKey(StudioLicensePlan.LIFETIME)).toMatch(
      /^TS-LIFE-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/,
    );
  });
});

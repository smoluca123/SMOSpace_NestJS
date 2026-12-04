import { randomBytes } from 'crypto';
import { StudioLicensePlan } from '@prisma/client';

export interface LicensePlanPolicy {
  plan: StudioLicensePlan;
  planCode: 'monthly' | 'six_month' | 'lifetime';
  labelVi: string;
  defaultDurationDays: number | null;
  selfResetAllowed: boolean;
  resetLimit: number;
  resetWindowDays: number;
  policyMessageVi: string;
}

export interface HwidResetQuotaEvaluation {
  allowed: boolean;
  can_reset_now: boolean;
  limit: number;
  window_days: number;
  used_in_window: number;
  remaining: number;
  next_reset_at: string | null;
  policy_message: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const LICENSE_PLAN_POLICIES: Record<
  StudioLicensePlan,
  LicensePlanPolicy
> = {
  [StudioLicensePlan.MONTHLY]: {
    plan: StudioLicensePlan.MONTHLY,
    planCode: 'monthly',
    labelVi: 'Gói Tháng',
    defaultDurationDays: 30,
    selfResetAllowed: false,
    resetLimit: 0,
    resetWindowDays: 0,
    policyMessageVi:
      'Gói Tháng không hỗ trợ tự đổi HWID. Vui lòng liên hệ Support để được hỗ trợ chuyển máy.',
  },
  [StudioLicensePlan.SIX_MONTH]: {
    plan: StudioLicensePlan.SIX_MONTH,
    planCode: 'six_month',
    labelVi: 'Gói 6 Tháng',
    defaultDurationDays: 180,
    selfResetAllowed: true,
    resetLimit: 2,
    resetWindowDays: 180,
    policyMessageVi:
      'Gói 6 Tháng hỗ trợ tự đổi HWID tối đa 2 lần trong mỗi 6 tháng.',
  },
  [StudioLicensePlan.LIFETIME]: {
    plan: StudioLicensePlan.LIFETIME,
    planCode: 'lifetime',
    labelVi: 'Gói Vĩnh Viễn',
    defaultDurationDays: null,
    selfResetAllowed: true,
    resetLimit: 1,
    resetWindowDays: 60,
    policyMessageVi:
      'Gói Vĩnh Viễn hỗ trợ tự đổi HWID 1 lần mỗi 2 tháng (60 ngày).',
  },
};

export function normalizeLicenseKey(raw: string): string {
  return raw.trim().toUpperCase();
}

export function normalizeHwid(raw: string): string {
  return raw.trim();
}

export function maskLicenseKey(key: string): string {
  const cleaned = key.trim();
  if (cleaned.length <= 6) {
    return '*'.repeat(cleaned.length);
  }
  return `${cleaned.slice(0, 6)}${'*'.repeat(Math.max(4, cleaned.length - 10))}${cleaned.slice(-4)}`;
}

export function computeDaysRemaining(
  expiresAt: Date | null,
  now: Date = new Date(),
): number | null {
  if (!expiresAt) return null;
  const diffMs = expiresAt.getTime() - now.getTime();
  return Math.max(0, Math.floor(diffMs / MS_PER_DAY));
}

export function generateFormattedLicenseKey(plan: StudioLicensePlan): string {
  const prefix =
    plan === StudioLicensePlan.LIFETIME
      ? 'TS-LIFE'
      : plan === StudioLicensePlan.SIX_MONTH
        ? 'TS-6MON'
        : 'TS-1MON';
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i += 1) {
    chars += alphabet[bytes[i] % alphabet.length];
  }
  return `${prefix}-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/**
 * Evaluate self-service HWID reset eligibility based on the license plan and
 * USER-initiated reset timestamps inside the rolling policy window.
 */
export function evaluateHwidResetQuota(
  plan: StudioLicensePlan,
  userResetTimestamps: Date[],
  now: Date = new Date(),
): HwidResetQuotaEvaluation {
  const policy = LICENSE_PLAN_POLICIES[plan];

  if (!policy.selfResetAllowed || policy.resetLimit <= 0) {
    return {
      allowed: false,
      can_reset_now: false,
      limit: 0,
      window_days: 0,
      used_in_window: 0,
      remaining: 0,
      next_reset_at: null,
      policy_message: policy.policyMessageVi,
    };
  }

  const windowMs = policy.resetWindowDays * MS_PER_DAY;
  const windowCutoffMs = now.getTime() - windowMs;

  const inWindow = userResetTimestamps
    .filter((ts) => ts.getTime() >= windowCutoffMs)
    .sort((a, b) => a.getTime() - b.getTime());

  const usedInWindow = inWindow.length;
  const remaining = Math.max(0, policy.resetLimit - usedInWindow);
  const canResetNow = remaining > 0;

  let nextResetAt: string | null = null;
  if (!canResetNow && inWindow.length > 0) {
    // Oldest reset in the active rolling window determines when the next slot frees up.
    const oldestRelevantIdx = Math.max(0, inWindow.length - policy.resetLimit);
    const oldestTs = inWindow[oldestRelevantIdx];
    nextResetAt = new Date(oldestTs.getTime() + windowMs).toISOString();
  }

  return {
    allowed: true,
    can_reset_now: canResetNow,
    limit: policy.resetLimit,
    window_days: policy.resetWindowDays,
    used_in_window: usedInWindow,
    remaining,
    next_reset_at: nextResetAt,
    policy_message: policy.policyMessageVi,
  };
}

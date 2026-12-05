import { randomBytes } from 'crypto';
import {
  StudioLicense,
  StudioLicensePlan,
  StudioTeamRole,
} from '@prisma/client';

export interface LicensePlanPolicy {
  plan: StudioLicensePlan;
  planCode: 'monthly' | 'six_month' | 'lifetime' | 'team' | 'enterprise';
  labelVi: string;
  defaultDurationDays: number | null;
  defaultSeats: number;
  defaultStorageBytes: bigint;
  selfResetAllowed: boolean;
  resetLimit: number;
  resetWindowDays: number;
  policyMessageVi: string;
}

export interface HwidResetQuotaEvaluation {
  allowed: boolean;
  can_reset_now: boolean;
  unlimited?: boolean;
  limit: number;
  window_days: number;
  used_in_window: number;
  remaining: number;
  next_reset_at: string | null;
  policy_message: string;
}

export const BYTES_PER_GB = BigInt(1024 * 1024 * 1024);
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
    defaultSeats: 1,
    defaultStorageBytes: BigInt(2) * BYTES_PER_GB,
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
    defaultSeats: 1,
    defaultStorageBytes: BigInt(5) * BYTES_PER_GB,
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
    defaultSeats: 1,
    defaultStorageBytes: BigInt(10) * BYTES_PER_GB,
    selfResetAllowed: true,
    resetLimit: 1,
    resetWindowDays: 60,
    policyMessageVi:
      'Gói Vĩnh Viễn hỗ trợ tự đổi HWID 1 lần mỗi 2 tháng (60 ngày).',
  },
  [StudioLicensePlan.TEAM]: {
    plan: StudioLicensePlan.TEAM,
    planCode: 'team',
    labelVi: 'Gói Team',
    defaultDurationDays: 180,
    defaultSeats: 5,
    defaultStorageBytes: BigInt(50) * BYTES_PER_GB,
    selfResetAllowed: true,
    resetLimit: 2,
    resetWindowDays: 180,
    policyMessageVi:
      'Gói Team hỗ trợ chia sẻ Cloud Workspace, cấp seat cho thành viên và tự đổi HWID tối đa 2 lần mỗi 6 tháng.',
  },
  [StudioLicensePlan.ENTERPRISE]: {
    plan: StudioLicensePlan.ENTERPRISE,
    planCode: 'enterprise',
    labelVi: 'Gói Doanh Nghiệp',
    defaultDurationDays: 365,
    defaultSeats: 20,
    defaultStorageBytes: BigInt(200) * BYTES_PER_GB,
    selfResetAllowed: true,
    resetLimit: 4,
    resetWindowDays: 180,
    policyMessageVi:
      'Gói Doanh Nghiệp hỗ trợ mở rộng seats linh hoạt, Cloud Workspace dung lượng lớn và tự đổi HWID tối đa 4 lần mỗi 6 tháng.',
  },
};

export function isTeamPlan(plan: StudioLicensePlan): boolean {
  return (
    plan === StudioLicensePlan.TEAM || plan === StudioLicensePlan.ENTERPRISE
  );
}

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

export function gbToBytesBigInt(gb: number): bigint {
  if (!Number.isFinite(gb) || gb <= 0) return BigInt(0);
  // Convert in MB precision first so fractional GB like 0.5 or 2.5 are exact.
  const mb = Math.round(gb * 1024);
  return BigInt(mb) * BigInt(1024 * 1024);
}

function generateKeyBody(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i += 1) {
    chars += alphabet[bytes[i] % alphabet.length];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function generateFormattedLicenseKey(
  plan: StudioLicensePlan,
  isAdmin = false,
): string {
  let prefix = 'TS-1MON';
  if (isAdmin) {
    prefix = 'TS-ADMN';
  } else if (plan === StudioLicensePlan.LIFETIME) {
    prefix = 'TS-LIFE';
  } else if (plan === StudioLicensePlan.SIX_MONTH) {
    prefix = 'TS-6MON';
  } else if (plan === StudioLicensePlan.TEAM) {
    prefix = 'TS-TEAM';
  } else if (plan === StudioLicensePlan.ENTERPRISE) {
    prefix = 'TS-ENTP';
  }
  return `${prefix}-${generateKeyBody()}`;
}

export function generateMemberLicenseKey(): string {
  return `TS-MEMB-${generateKeyBody()}`;
}

export function generateShareToken(): string {
  return randomBytes(12).toString('base64url');
}

export function formatLicenseActorLabel(
  license: Pick<
    StudioLicense,
    'memberLabel' | 'customerName' | 'teamRole' | 'isAdmin' | 'licenseKey'
  >,
): string {
  if (license.memberLabel?.trim()) return license.memberLabel.trim();
  if (license.customerName?.trim()) return license.customerName.trim();
  if (license.isAdmin) return 'Admin';
  if (license.teamRole === StudioTeamRole.OWNER) return 'Chủ Team';
  return maskLicenseKey(license.licenseKey);
}

export function evaluateAdminHwidResetQuota(): HwidResetQuotaEvaluation {
  return {
    allowed: true,
    can_reset_now: true,
    unlimited: true,
    limit: 0,
    window_days: 0,
    used_in_window: 0,
    remaining: 999999,
    next_reset_at: null,
    policy_message: 'License Admin không giới hạn thiết bị và số lần đổi HWID.',
  };
}

/**
 * Evaluate self-service HWID reset eligibility based on the license plan and
 * USER-initiated reset timestamps inside the rolling policy window.
 */
export function evaluateHwidResetQuota(
  plan: StudioLicensePlan,
  userResetTimestamps: Date[],
  now: Date = new Date(),
  isAdmin = false,
): HwidResetQuotaEvaluation {
  if (isAdmin) {
    return evaluateAdminHwidResetQuota();
  }

  const policy = LICENSE_PLAN_POLICIES[plan];

  if (!policy.selfResetAllowed || policy.resetLimit <= 0) {
    return {
      allowed: false,
      can_reset_now: false,
      unlimited: false,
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
    unlimited: false,
    limit: policy.resetLimit,
    window_days: policy.resetWindowDays,
    used_in_window: usedInWindow,
    remaining,
    next_reset_at: nextResetAt,
    policy_message: policy.policyMessageVi,
  };
}

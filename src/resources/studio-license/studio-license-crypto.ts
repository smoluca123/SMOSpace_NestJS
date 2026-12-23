import { createHash, createPrivateKey, KeyObject, sign } from 'crypto';

export const OFFLINE_GRACE_HOURS = 24;
export const ATTESTATION_SIGN_DOMAIN = Buffer.from('TS_LIC_V1:', 'utf-8');
export const LEASE_V2_SIGN_DOMAIN = Buffer.from('TS_LEASE_V2:', 'utf-8');

const ED25519_PKCS8_PREFIX = Buffer.from(
  '302e020100300506032b657004220420',
  'hex',
);

export interface StudioLicenseEntitlements {
  max_resolution: '720p' | '1080p' | '1440p' | '2160p';
  batch_enabled: boolean;
  voice_clone_enabled: boolean;
  chat_reveal_enabled: boolean;
  cloud_sync_enabled: boolean;
  watermark_required: boolean;
}

export interface StudioLicenseAttestation {
  v: 1;
  valid: boolean;
  error_code: string;
  key_hash: string;
  hwid: string;
  hwid_v2: string | null;
  nonce: string;
  plan: string;
  status: string;
  is_admin: boolean;
  team_role: 'none' | 'owner' | 'member';
  expires_at: string | null;
  server_time_utc: string;
  entitlements: StudioLicenseEntitlements | null;
}

/**
 * Deterministic sorted-key JSON matching Python `json.dumps(..., sort_keys=True, separators=(",", ":"), ensure_ascii=False)`.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function computeKeyHwidHash(
  normalizedLicenseKey: string,
  hwid: string,
): string {
  return createHash('sha256')
    .update(`${normalizedLicenseKey.trim().toUpperCase()}|${hwid.trim()}`, 'utf-8')
    .digest('hex');
}

export function resolvePlanEntitlements(
  planCode: string,
  isAdmin: boolean,
): StudioLicenseEntitlements {
  const normalized = (planCode || '').trim().toLowerCase();
  if (
    isAdmin ||
    ['lifetime', 'six_month', 'yearly', 'team', 'enterprise'].includes(
      normalized,
    )
  ) {
    return {
      max_resolution: '2160p',
      batch_enabled: true,
      voice_clone_enabled: true,
      chat_reveal_enabled: true,
      cloud_sync_enabled: true,
      watermark_required: false,
    };
  }
  if (normalized === 'trial') {
    return {
      max_resolution: '720p',
      batch_enabled: false,
      voice_clone_enabled: false,
      chat_reveal_enabled: true,
      cloud_sync_enabled: false,
      watermark_required: true,
    };
  }
  return {
    max_resolution: '1080p',
    batch_enabled: true,
    voice_clone_enabled: true,
    chat_reveal_enabled: true,
    cloud_sync_enabled: true,
    watermark_required: false,
  };
}

/**
 * Load an Ed25519 signing KeyObject from `STUDIO_LICENSE_ED25519_PRIVATE_KEY`
 * (supports 64-char raw seed hex, raw PEM PKCS8, or base64-encoded PEM).
 */
export function loadEd25519SigningKey(
  rawKey: string | undefined = process.env.STUDIO_LICENSE_ED25519_PRIVATE_KEY,
): KeyObject | null {
  const cleaned = (rawKey || '').trim();
  if (!cleaned) return null;
  if (cleaned.includes('BEGIN PRIVATE KEY')) {
    return createPrivateKey(cleaned);
  }
  if (/^[0-9a-f]{64}$/i.test(cleaned)) {
    const der = Buffer.concat([
      ED25519_PKCS8_PREFIX,
      Buffer.from(cleaned, 'hex'),
    ]);
    return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  }
  try {
    const pem = Buffer.from(cleaned, 'base64').toString('utf-8');
    if (pem.includes('BEGIN PRIVATE KEY')) {
      return createPrivateKey(pem);
    }
  } catch {
    // Fall through to null.
  }
  return null;
}

export function signLicenseAttestation(
  privateKey: KeyObject | null,
  attestation: StudioLicenseAttestation,
): { attestation: StudioLicenseAttestation; signature: string | null } {
  if (!privateKey) {
    return { attestation, signature: null };
  }
  const canonicalBuf = Buffer.from(canonicalJson(attestation), 'utf-8');
  const sigHex = sign(
    null,
    Buffer.concat([ATTESTATION_SIGN_DOMAIN, canonicalBuf]),
    privateKey,
  ).toString('hex');
  return { attestation, signature: sigHex };
}

/**
 * Issue a server-signed Ed25519 24-hour Offline Grace Lease (`tsl2.<b64url>.<sig_hex>`).
 * The desktop client only holds the public key and can NEVER forge or extend this token.
 */
export function signOfflineLeaseToken(
  privateKey: KeyObject | null,
  params: {
    normalizedKey: string;
    hwid: string;
    hwidV2?: string | null;
    now: Date;
    expiresAt: Date | null;
    plan: string;
    planLabel: string;
    status: string;
    isAdmin: boolean;
    teamRole: 'none' | 'owner' | 'member';
    keyMasked: string;
    workspaceId: string | null;
    workspaceName: string | null;
    maxSeats: number;
    usedSeats: number;
    cloudStorageLimitBytes: number;
    cloudStorageUsedBytes: number;
    entitlements: StudioLicenseEntitlements;
    graceHours?: number;
  },
): string | null {
  if (!privateKey) return null;
  const clampedHours = Math.max(
    1,
    Math.min(OFFLINE_GRACE_HOURS, params.graceHours ?? OFFLINE_GRACE_HOURS),
  );
  let leaseDeadline = new Date(
    params.now.getTime() + clampedHours * 60 * 60 * 1000,
  );
  if (params.expiresAt) {
    if (params.expiresAt.getTime() <= params.now.getTime()) {
      return null;
    }
    if (params.expiresAt.getTime() < leaseDeadline.getTime()) {
      leaseDeadline = params.expiresAt;
    }
  }

  const leasePayload = {
    v: 2,
    key_hash: computeKeyHwidHash(params.normalizedKey, params.hwid),
    hwid: params.hwid.trim(),
    hwid_v2: params.hwidV2?.trim() || null,
    issued_at_utc: params.now.toISOString(),
    lease_expires_at_utc: leaseDeadline.toISOString(),
    plan: params.plan,
    plan_label: params.planLabel,
    status: params.status,
    is_admin: params.isAdmin,
    team_role: params.teamRole,
    key_masked: params.keyMasked,
    workspace_id: params.workspaceId,
    workspace_name: params.workspaceName,
    max_seats: params.maxSeats,
    used_seats: params.usedSeats,
    cloud_storage_limit_bytes: params.cloudStorageLimitBytes,
    cloud_storage_used_bytes: params.cloudStorageUsedBytes,
    expires_at: params.expiresAt?.toISOString() ?? null,
    entitlements: params.entitlements,
  };

  const encoded = Buffer.from(canonicalJson(leasePayload), 'utf-8').toString(
    'base64url',
  );
  const sigHex = sign(
    null,
    Buffer.concat([LEASE_V2_SIGN_DOMAIN, Buffer.from(encoded, 'ascii')]),
    privateKey,
  ).toString('hex');
  return `tsl2.${encoded}.${sigHex}`;
}

export interface HwidCloneCheckResult {
  suspiciousClone: boolean;
  matchedHardwareFactors: number;
  comparedHardwareFactors: number;
}

/**
 * Detect Registry `MachineGuid` cloning across different physical machines while tolerating
 * single-component hardware upgrades (e.g., SSD replacement keeps board + CPU intact).
 */
export function evaluateHwidFactorsCloneRisk(
  storedFactors: Record<string, string> | null | undefined,
  incomingFactors: Record<string, string> | null | undefined,
): HwidCloneCheckResult {
  if (!storedFactors || !incomingFactors) {
    return {
      suspiciousClone: false,
      matchedHardwareFactors: 0,
      comparedHardwareFactors: 0,
    };
  }
  const hwKeys = ['board', 'cpu', 'disk'] as const;
  let compared = 0;
  let matched = 0;
  for (const key of hwKeys) {
    const prev = storedFactors[key]?.trim();
    const curr = incomingFactors[key]?.trim();
    if (prev && curr) {
      compared += 1;
      if (prev === curr) {
        matched += 1;
      }
    }
  }
  // If >= 2 non-GUID physical hardware factors were recorded and ZERO match while MachineGuid
  // matched, the MachineGuid registry value was almost certainly cloned onto a different PC.
  return {
    suspiciousClone: compared >= 2 && matched === 0,
    matchedHardwareFactors: matched,
    comparedHardwareFactors: compared,
  };
}

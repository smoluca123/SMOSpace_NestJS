import { createPublicKey, generateKeyPairSync, verify } from 'crypto';
import {
  ATTESTATION_SIGN_DOMAIN,
  canonicalJson,
  computeKeyHwidHash,
  evaluateHwidFactorsCloneRisk,
  LEASE_V2_SIGN_DOMAIN,
  loadEd25519SigningKey,
  OFFLINE_GRACE_HOURS,
  resolvePlanEntitlements,
  signLicenseAttestation,
  signOfflineLeaseToken,
} from 'src/resources/studio-license/studio-license-crypto';

describe('studio-license-crypto (Ed25519 attestation, 24h lease & HWID clone guard)', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privSeedHex = privateKey
    .export({ format: 'der', type: 'pkcs8' })
    .subarray(-32)
    .toString('hex');

  it('loads Ed25519 private key from 64-char hex seed and signs verifiable attestation', () => {
    const loaded = loadEd25519SigningKey(privSeedHex);
    expect(loaded).not.toBeNull();

    const now = new Date('2026-12-24T01:00:00.000Z');
    const ent = resolvePlanEntitlements('lifetime', false);
    const { attestation, signature } = signLicenseAttestation(loaded, {
      v: 1,
      valid: true,
      error_code: 'OK',
      key_hash: computeKeyHwidHash('TS-LIFE-AAAA-BBBB-CCCC', 'TS-1234567890ABCDEF'),
      hwid: 'TS-1234567890ABCDEF',
      hwid_v2: 'TS2-AAAABBBBCCCCDDDDEEEEFFFF',
      nonce: 'deadbeef0123456789abcdef01234567',
      plan: 'lifetime',
      status: 'ACTIVE',
      is_admin: false,
      team_role: 'none',
      expires_at: null,
      server_time_utc: now.toISOString(),
      entitlements: ent,
    });

    expect(signature).toMatch(/^[0-9a-f]{128}$/);
    const ok = verify(
      null,
      Buffer.concat([
        ATTESTATION_SIGN_DOMAIN,
        Buffer.from(canonicalJson(attestation), 'utf-8'),
      ]),
      publicKey,
      Buffer.from(signature!, 'hex'),
    );
    expect(ok).toBe(true);

    // Tampering with plan invalidates signature immediately.
    const tampered = { ...attestation, is_admin: true };
    const tamperedOk = verify(
      null,
      Buffer.concat([
        ATTESTATION_SIGN_DOMAIN,
        Buffer.from(canonicalJson(tampered), 'utf-8'),
      ]),
      publicKey,
      Buffer.from(signature!, 'hex'),
    );
    expect(tamperedOk).toBe(false);
  });

  it('issues 24-hour Ed25519 tsl2 offline lease capped by license expiry', () => {
    const loaded = loadEd25519SigningKey(privSeedHex);
    const now = new Date('2026-12-24T01:00:00.000Z');
    const token = signOfflineLeaseToken(loaded, {
      normalizedKey: 'TS-1MON-AAAA-BBBB-CCCC',
      hwid: 'TS-1234567890ABCDEF',
      hwidV2: 'TS2-111122223333444455556666',
      now,
      expiresAt: new Date('2026-12-24T13:00:00.000Z'), // 12h left < 24h cap
      plan: 'monthly',
      planLabel: 'Gói Tháng',
      status: 'ACTIVE',
      isAdmin: false,
      teamRole: 'none',
      keyMasked: 'TS-1MO****CCCC',
      workspaceId: null,
      workspaceName: null,
      maxSeats: 1,
      usedSeats: 1,
      cloudStorageLimitBytes: 0,
      cloudStorageUsedBytes: 0,
      entitlements: resolvePlanEntitlements('monthly', false),
    });

    expect(OFFLINE_GRACE_HOURS).toBe(24);
    expect(token).toMatch(/^tsl2\.[A-Za-z0-9_-]+\.[0-9a-f]{128}$/);
    const [, encoded, sigHex] = token!.split('.');
    const sigOk = verify(
      null,
      Buffer.concat([LEASE_V2_SIGN_DOMAIN, Buffer.from(encoded, 'ascii')]),
      createPublicKey(publicKey.export({ format: 'pem', type: 'spki' })),
      Buffer.from(sigHex, 'hex'),
    );
    expect(sigOk).toBe(true);

    const decoded = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf-8'),
    );
    expect(decoded.v).toBe(2);
    expect(decoded.lease_expires_at_utc).toBe('2026-12-24T13:00:00.000Z');
  });

  it('detects cloned MachineGuid on different PC while allowing SSD upgrade', () => {
    const stored = {
      guid: 'aaaa11112222',
      board: 'bbbb11112222',
      cpu: 'cccc11112222',
      disk: 'dddd11112222',
    };
    // Case 1: Customer upgraded SSD -> board & cpu still match -> SAFE!
    const ssdUpgrade = evaluateHwidFactorsCloneRisk(stored, {
      guid: 'aaaa11112222',
      board: 'bbbb11112222',
      cpu: 'cccc11112222',
      disk: '999988887777',
    });
    expect(ssdUpgrade.suspiciousClone).toBe(false);
    expect(ssdUpgrade.matchedHardwareFactors).toBe(2);

    // Case 2: Cracker copied MachineGuid onto a different PC -> 0/3 hw factors match -> BLOCKED!
    const clonedPc = evaluateHwidFactorsCloneRisk(stored, {
      guid: 'aaaa11112222',
      board: 'xxxx11112222',
      cpu: 'yyyy11112222',
      disk: 'zzzz11112222',
    });
    expect(clonedPc.suspiciousClone).toBe(true);
    expect(clonedPc.matchedHardwareFactors).toBe(0);
  });
});

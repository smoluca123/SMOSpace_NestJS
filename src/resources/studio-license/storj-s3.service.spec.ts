import { ConfigService } from '@nestjs/config';
import { StorjS3Service } from './storj-s3.service';

function makeConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: (key: string) => values[key],
  } as unknown as ConfigService;
}

describe('StorjS3Service config resolution', () => {
  it('falls back to existing SMOSpace S3_* env vars and isolates keys under threads-studio/', () => {
    const svc = new StorjS3Service(
      makeConfig({
        S3_ENDPOINT: 'https://gateway.storjshare.io',
        S3_REGION: 'us-east-1',
        S3_BUCKET_NAME: 'smospace-shared-bucket',
        S3_ACCESS_KEY_ID: 'key-id',
        S3_SECRET_ACCESS_KEY: 'secret-key',
      }),
    );

    expect(svc.isConfigured()).toBe(true);
    expect(svc.resolveObjectKey('workspaces/ws-1/media/bg.mp4')).toBe(
      'threads-studio/workspaces/ws-1/media/bg.mp4',
    );
    expect(
      svc.resolveObjectKey('threads-studio/workspaces/ws-1/media/bg.mp4'),
    ).toBe('threads-studio/workspaces/ws-1/media/bg.mp4');
  });

  it('prefers dedicated STORJ_S3_* env vars without extra prefix by default', () => {
    const svc = new StorjS3Service(
      makeConfig({
        STORJ_S3_ENDPOINT: 'https://gateway.storjshare.io',
        STORJ_S3_BUCKET: 'threads-studio-private',
        STORJ_S3_ACCESS_KEY_ID: 'studio-key',
        STORJ_S3_SECRET_ACCESS_KEY: 'studio-secret',
        S3_BUCKET_NAME: 'smospace-shared-bucket',
      }),
    );

    expect(svc.isConfigured()).toBe(true);
    expect(svc.resolveObjectKey('workspaces/ws-1/media/bg.mp4')).toBe(
      'workspaces/ws-1/media/bg.mp4',
    );
  });
});

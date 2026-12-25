import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  Prisma,
  PrismaClient,
  StudioCloudObjectStatus,
  StudioStoreAssetCategory,
} from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';

interface SeedManifestEntry {
  slug: string;
  preset_key: string | null;
  title: string;
  description: string;
  category:
    | 'video_overlay'
    | 'color_lut'
    | 'sfx'
    | 'font'
    | 'camera_fx'
    | 'transition'
    | 'kinetic_text'
    | 'motion';
  sub_category: string;
  tags: string[];
  accent_color: string;
  file_name: string;
  mime_type: string;
  local_file: string;
  preview_file: string | null;
  file_size_bytes: number;
  duration_sec: number | null;
  checksum_sha256: string;
  default_blend_mode: string | null;
  default_duration_sec: number | null;
  is_featured: boolean;
  metadata: Record<string, unknown>;
}

const CATEGORY_MAP: Record<
  SeedManifestEntry['category'],
  StudioStoreAssetCategory
> = {
  video_overlay: StudioStoreAssetCategory.VIDEO_OVERLAY,
  color_lut: StudioStoreAssetCategory.COLOR_LUT,
  sfx: StudioStoreAssetCategory.SFX,
  font: StudioStoreAssetCategory.FONT,
  camera_fx: StudioStoreAssetCategory.CAMERA_FX,
  transition: StudioStoreAssetCategory.TRANSITION,
  kinetic_text: StudioStoreAssetCategory.KINETIC_TEXT,
  motion: StudioStoreAssetCategory.MOTION,
};

function loadDotEnv(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

async function main(): Promise<void> {
  const manifestArg = process.argv[2];
  if (!manifestArg) {
    throw new Error(
      'Usage: ts-node scripts/seed-studio-store.ts <path-to-upload_manifest.json>',
    );
  }
  loadDotEnv(path.resolve(__dirname, '..', '.env'));

  const dedicatedBucket = (process.env.STORJ_S3_BUCKET || '').trim();
  const sharedBucket = (process.env.S3_BUCKET_NAME || '').trim();
  const bucket = dedicatedBucket || sharedBucket;
  const endpoint = (
    process.env.STORJ_S3_ENDPOINT ||
    process.env.S3_ENDPOINT ||
    ''
  ).trim();
  const region = (
    process.env.STORJ_S3_REGION ||
    process.env.S3_REGION ||
    'us-east-1'
  ).trim();
  const accessKeyId = (
    process.env.STORJ_S3_ACCESS_KEY_ID ||
    process.env.S3_ACCESS_KEY_ID ||
    ''
  ).trim();
  const secretAccessKey = (
    process.env.STORJ_S3_SECRET_ACCESS_KEY ||
    process.env.S3_SECRET_ACCESS_KEY ||
    ''
  ).trim();
  const configuredPrefix = process.env.STORJ_S3_KEY_PREFIX;
  const defaultPrefix = dedicatedBucket ? '' : 'threads-studio';
  const keyPrefix = (configuredPrefix ?? defaultPrefix)
    .trim()
    .replace(/^\/+|\/+$/g, '');

  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error('Missing Storj/S3 environment credentials in .env');
  }

  const resolveKey = (logicalKey: string): string => {
    const cleaned = logicalKey.replace(/^\/+/, '');
    if (!keyPrefix) return cleaned;
    return cleaned.startsWith(`${keyPrefix}/`)
      ? cleaned
      : `${keyPrefix}/${cleaned}`;
  };

  const s3 = new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  const prisma = new PrismaClient();

  const entries = JSON.parse(
    fs.readFileSync(manifestArg, 'utf8'),
  ) as SeedManifestEntry[];

  console.log(
    `Uploading ${entries.length} Studio Store packs to Storj S3 (bucket=${bucket}, prefix=${keyPrefix || '<root>'})...`,
  );

  let completed = 0;
  const concurrency = 6;
  const queue = [...entries];

  const worker = async (): Promise<void> => {
    while (queue.length > 0) {
      const entry = queue.shift();
      if (!entry) break;

      const s3Key = `studio-store/${entry.category}/${entry.slug}/${entry.file_name}`;
      const previewS3Key =
        entry.preview_file && fs.existsSync(entry.preview_file)
          ? `studio-store/${entry.category}/${entry.slug}/preview.jpg`
          : null;

      const body = fs.readFileSync(entry.local_file);
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: resolveKey(s3Key),
          Body: body,
          ContentType: entry.mime_type,
        }),
      );

      if (previewS3Key && entry.preview_file) {
        const thumbBody = fs.readFileSync(entry.preview_file);
        await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: resolveKey(previewS3Key),
            Body: thumbBody,
            ContentType: 'image/jpeg',
          }),
        );
      }

      const prismaCategory = CATEGORY_MAP[entry.category];
      await prisma.studioStoreAsset.upsert({
        where: { slug: entry.slug },
        create: {
          slug: entry.slug,
          presetKey: entry.preset_key,
          title: entry.title,
          description: entry.description,
          category: prismaCategory,
          subCategory: entry.sub_category,
          tags: entry.tags,
          accentColor: entry.accent_color,
          fileName: entry.file_name,
          mimeType: entry.mime_type,
          s3Key,
          previewS3Key,
          fileSizeBytes: BigInt(body.byteLength),
          durationSec: entry.duration_sec,
          checksumSha256: entry.checksum_sha256,
          version: 1,
          defaultBlendMode: entry.default_blend_mode,
          defaultDurationSec: entry.default_duration_sec,
          metadata: (entry.metadata ?? {}) as Prisma.InputJsonValue,
          status: StudioCloudObjectStatus.READY,
          isFeatured: entry.is_featured,
        },
        update: {
          presetKey: entry.preset_key,
          title: entry.title,
          description: entry.description,
          category: prismaCategory,
          subCategory: entry.sub_category,
          tags: entry.tags,
          accentColor: entry.accent_color,
          fileName: entry.file_name,
          mimeType: entry.mime_type,
          s3Key,
          previewS3Key,
          fileSizeBytes: BigInt(body.byteLength),
          durationSec: entry.duration_sec,
          checksumSha256: entry.checksum_sha256,
          defaultBlendMode: entry.default_blend_mode,
          defaultDurationSec: entry.default_duration_sec,
          metadata: (entry.metadata ?? {}) as Prisma.InputJsonValue,
          status: StudioCloudObjectStatus.READY,
          isFeatured: entry.is_featured,
        },
      });

      completed += 1;
      if (completed % 16 === 0 || completed === entries.length) {
        console.log(`Progress: ${completed}/${entries.length} packs synced.`);
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    const totalInDb = await prisma.studioStoreAsset.count({
      where: { status: StudioCloudObjectStatus.READY },
    });
    console.log(
      `SUCCESS: ${entries.length} packs uploaded to Storj S3 & synced to PostgreSQL (total READY in DB: ${totalInDb}).`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

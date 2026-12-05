import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface PresignedMultipartPart {
  part_number: number;
  url: string;
}

export interface MultipartInitResult {
  upload_id: string;
  part_size_bytes: number;
  parts: PresignedMultipartPart[];
}

export interface CompletedMultipartPart {
  part_number: number;
  etag: string;
}

/**
 * Dedicated Storj S3-compatible object storage service for Threads Studio
 * Cloud Workspace assets, projects, presets backups, and 720p preview videos.
 *
 * Uses private bucket + short-lived presigned URLs so video/media traffic flows
 * directly between Electron clients / browsers and Storj edge nodes.
 */
@Injectable()
export class StorjS3Service {
  private readonly logger = new Logger(StorjS3Service.name);
  private readonly client: S3Client | null;
  private readonly bucket: string;
  private readonly publicBaseUrl: string;
  private readonly presignExpiresSec: number;
  private readonly streamExpiresSec: number;

  constructor(private readonly configService: ConfigService) {
    const endpoint = (
      this.configService.get<string>('STORJ_S3_ENDPOINT') || ''
    ).trim();
    const region = (
      this.configService.get<string>('STORJ_S3_REGION') || 'us-east-1'
    ).trim();
    const accessKeyId = (
      this.configService.get<string>('STORJ_S3_ACCESS_KEY_ID') || ''
    ).trim();
    const secretAccessKey = (
      this.configService.get<string>('STORJ_S3_SECRET_ACCESS_KEY') || ''
    ).trim();
    this.bucket = (
      this.configService.get<string>('STORJ_S3_BUCKET') || ''
    ).trim();

    this.publicBaseUrl = (
      this.configService.get<string>('STUDIO_PUBLIC_BASE_URL') ||
      'https://smospace-be.lmtblog.com'
    )
      .trim()
      .replace(/\/+$/, '');

    this.presignExpiresSec = Math.max(
      60,
      Number(this.configService.get<string>('STORJ_PRESIGN_EXPIRES_SEC')) ||
        900,
    );
    this.streamExpiresSec = Math.max(
      60,
      Number(this.configService.get<string>('STORJ_STREAM_EXPIRES_SEC')) || 600,
    );

    if (endpoint && accessKeyId && secretAccessKey && this.bucket) {
      this.client = new S3Client({
        endpoint,
        region,
        forcePathStyle: true,
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
      });
    } else {
      this.client = null;
      this.logger.warn(
        'Storj S3 is not fully configured (STORJ_S3_ENDPOINT / BUCKET / ACCESS_KEY_ID / SECRET_ACCESS_KEY). Studio Cloud endpoints will return 503 until configured.',
      );
    }
  }

  isConfigured(): boolean {
    return this.client !== null && this.bucket.length > 0;
  }

  getPublicBaseUrl(): string {
    return this.publicBaseUrl;
  }

  buildPreviewShareUrl(shareToken: string): string {
    return `${this.publicBaseUrl}/studio-license/preview/${encodeURIComponent(shareToken)}`;
  }

  buildPreviewThumbUrl(shareToken: string): string {
    return `${this.publicBaseUrl}/studio-license/preview/${encodeURIComponent(shareToken)}/thumb`;
  }

  private requireClient(): S3Client {
    if (!this.client || !this.bucket) {
      throw new ServiceUnavailableException(
        'Cloud Storage (Storj S3) chưa được cấu hình trên máy chủ.',
      );
    }
    return this.client;
  }

  async createPresignedPutUrl(params: {
    key: string;
    contentType: string;
    expiresSec?: number;
  }): Promise<string> {
    const client = this.requireClient();
    const cmd = new PutObjectCommand({
      Bucket: this.bucket,
      Key: params.key,
      ContentType: params.contentType,
    });
    return getSignedUrl(client, cmd, {
      expiresIn: params.expiresSec ?? this.presignExpiresSec,
    });
  }

  async createPresignedGetUrl(params: {
    key: string;
    expiresSec?: number;
    downloadFileName?: string;
    inlineContentType?: string;
  }): Promise<string> {
    const client = this.requireClient();
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: params.key,
      ResponseContentDisposition: params.downloadFileName
        ? `attachment; filename="${params.downloadFileName.replace(/["\r\n]/g, '_')}"`
        : undefined,
      ResponseContentType: params.inlineContentType,
    });
    return getSignedUrl(client, cmd, {
      expiresIn: params.expiresSec ?? this.presignExpiresSec,
    });
  }

  async createPresignedStreamUrl(
    key: string,
    contentType = 'video/mp4',
  ): Promise<string> {
    return this.createPresignedGetUrl({
      key,
      expiresSec: this.streamExpiresSec,
      inlineContentType: contentType,
    });
  }

  async initMultipartUpload(params: {
    key: string;
    contentType: string;
    totalSizeBytes: number;
    partSizeBytes?: number;
  }): Promise<MultipartInitResult> {
    const client = this.requireClient();
    // S3 multipart requires >= 5 MiB per part; use 16 MiB default for good throughput.
    const basePartSize = params.partSizeBytes ?? 16 * 1024 * 1024;
    const minPartSizeForLimit = Math.ceil(params.totalSizeBytes / 10000);
    const partSizeBytes = Math.max(
      5 * 1024 * 1024,
      basePartSize,
      minPartSizeForLimit,
    );
    const totalParts = Math.max(
      1,
      Math.ceil(params.totalSizeBytes / partSizeBytes),
    );

    const created = await client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: params.key,
        ContentType: params.contentType,
      }),
    );

    const uploadId = created.UploadId;
    if (!uploadId) {
      throw new ServiceUnavailableException(
        'Storj S3 did not return UploadId for multipart upload.',
      );
    }

    const parts: PresignedMultipartPart[] = [];
    for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
      const url = await getSignedUrl(
        client,
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: params.key,
          UploadId: uploadId,
          PartNumber: partNumber,
        }),
        { expiresIn: Math.max(this.presignExpiresSec, 1800) },
      );
      parts.push({ part_number: partNumber, url });
    }

    return {
      upload_id: uploadId,
      part_size_bytes: partSizeBytes,
      parts,
    };
  }

  async completeMultipartUpload(params: {
    key: string;
    uploadId: string;
    parts: CompletedMultipartPart[];
  }): Promise<void> {
    const client = this.requireClient();
    const sorted = [...params.parts]
      .sort((a, b) => a.part_number - b.part_number)
      .map((part) => ({
        PartNumber: part.part_number,
        ETag: part.etag.startsWith('"') ? part.etag : `"${part.etag}"`,
      }));

    await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: params.key,
        UploadId: params.uploadId,
        MultipartUpload: { Parts: sorted },
      }),
    );
  }

  async abortMultipartUploadSafe(key: string, uploadId: string): Promise<void> {
    if (!this.client || !this.bucket) return;
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    } catch (err) {
      this.logger.warn(
        `Failed to abort Storj multipart upload ${key}: ${String(err)}`,
      );
    }
  }

  async headObjectSize(key: string): Promise<number | null> {
    const client = this.requireClient();
    try {
      const res = await client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
      return typeof res.ContentLength === 'number' ? res.ContentLength : 0;
    } catch {
      return null;
    }
  }

  async putJsonObject(key: string, body: unknown): Promise<number> {
    const client = this.requireClient();
    const payload = Buffer.from(JSON.stringify(body, null, 2), 'utf8');
    await client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: payload,
        ContentType: 'application/json; charset=utf-8',
      }),
    );
    return payload.byteLength;
  }

  async deleteObjectSafe(key: string | null | undefined): Promise<void> {
    if (!key || !this.client || !this.bucket) return;
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
    } catch (err) {
      this.logger.warn(
        `Failed to delete Storj object ${key} (ignored): ${String(err)}`,
      );
    }
  }
}

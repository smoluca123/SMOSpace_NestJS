import { Controller, Get, HttpStatus, Param, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { StudioCloudObjectStatus } from '@prisma/client';
import { Response } from 'express';
import { PrismaService } from 'src/prisma/prisma.service';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes: bigint): string {
  const n = Number(bytes);
  if (n <= 0) return '0 MB';
  const mb = n / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

/**
 * Public Preview Player & Streaming Redirector for 720p 30fps Cloud Previews.
 * Uses `@Res()` so HTML / 302 redirects bypass the JSON ResponseInterceptor cleanly,
 * while zero video bandwidth transits the VPS (302 redirects straight to Storj S3).
 */
@ApiTags('Threads Studio Public Preview')
@Controller('studio-license/preview')
export class StudioPreviewPublicController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storj: StorjS3Service,
  ) {}

  private async findPlayablePreview(shareToken: string) {
    const cleaned = shareToken.trim();
    if (!cleaned || cleaned.length > 64) return null;

    const preview = await this.prisma.studioCloudPreviewVideo.findUnique({
      where: { shareToken: cleaned },
      include: {
        workspace: {
          select: { name: true },
        },
      },
    });

    if (
      !preview ||
      preview.status !== StudioCloudObjectStatus.READY ||
      !preview.isPublic
    ) {
      return null;
    }

    if (preview.expiresAt && preview.expiresAt.getTime() <= Date.now()) {
      return null;
    }

    return preview;
  }

  @Get(':shareToken')
  @ApiOperation({
    summary: 'Public dark-theme HTML5 video preview player (720p · 30fps)',
  })
  async renderPlayerPage(
    @Param('shareToken') shareToken: string,
    @Res() res: Response,
  ) {
    const preview = await this.findPlayablePreview(shareToken);
    if (!preview) {
      res
        .status(HttpStatus.NOT_FOUND)
        .type('text/html; charset=utf-8')
        .send(
          `<!doctype html><html lang="vi"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Preview không khả dụng · Threads Studio</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#070b14;color:#e2e8f0;font-family:system-ui,-apple-system,sans-serif;padding:24px}.card{max-width:440px;text-align:center;background:#0f172a;border:1px solid #1e293b;border-radius:16px;padding:32px}h1{margin:0 0 8px;font-size:20px;color:#f8fafc}p{margin:0;color:#94a3b8;font-size:14px;line-height:1.6}</style></head><body><div class="card"><h1>Video Preview không tồn tại hoặc đã bị tắt chia sẻ</h1><p>Liên kết xem trước này có thể đã bị chủ sở hữu thu hồi, đặt ở chế độ riêng tư hoặc đã hết hạn.</p></div></body></html>`,
        );
      return;
    }

    // Increment view counter asynchronously without delaying HTML delivery.
    void this.prisma.studioCloudPreviewVideo
      .update({
        where: { id: preview.id },
        data: { viewCount: { increment: 1 } },
      })
      .catch(() => undefined);

    const safeTitle = escapeHtml(preview.title);
    const safeWorkspace = escapeHtml(
      preview.workspace?.name || 'Threads Studio Workspace',
    );
    const safeResolution = escapeHtml(preview.resolution);
    const safeAspect = escapeHtml(preview.aspectRatio);
    const encodedToken = encodeURIComponent(preview.shareToken);
    const streamPath = `/studio-license/preview/${encodedToken}/stream`;
    const posterAttr = preview.thumbnailKey
      ? ` poster="/studio-license/preview/${encodedToken}/thumb"`
      : '';
    const ogImageMeta = preview.thumbnailKey
      ? `<meta property="og:image" content="${escapeHtml(this.storj.buildPreviewThumbUrl(preview.shareToken))}"/>`
      : '';

    const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>${safeTitle} · Threads Studio Preview</title>
  <meta property="og:title" content="${safeTitle}"/>
  <meta property="og:description" content="Threads Studio Cloud Preview · ${safeResolution} ${preview.fps}fps · ${safeWorkspace}"/>
  ${ogImageMeta}
  <style>
    :root{color-scheme:dark}
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;background:radial-gradient(circle at top,#111d38 0%,#060911 65%);color:#e2e8f0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;flex-direction:column;align-items:center;padding:24px 16px}
    .shell{width:100%;max-width:900px;background:#0b1120;border:1px solid #1e293b;border-radius:18px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,.55)}
    .header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid #1e293b;background:#090e1a}
    .title{margin:0;font-size:17px;font-weight:700;color:#f8fafc}
    .sub{margin:4px 0 0;font-size:12px;color:#94a3b8}
    .badges{display:flex;flex-wrap:wrap;gap:6px}
    .badge{font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;padding:4px 9px;border-radius:999px;background:#1e293b;color:#38bdf8;border:1px solid rgba(56,189,248,.25)}
    .stage{background:#020409;display:flex;justify-content:center;align-items:center;padding:16px}
    video{max-width:100%;max-height:74vh;border-radius:12px;background:#000;box-shadow:0 12px 32px rgba(0,0,0,.6)}
    .footer{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;padding:12px 20px;border-top:1px solid #1e293b;font-size:12px;color:#94a3b8;background:#090e1a}
    .btn{display:inline-flex;align-items:center;gap:6px;padding:7px 14px;border-radius:9px;background:#0284c7;color:#fff;text-decoration:none;font-weight:600;font-size:12px}
    .btn:hover{background:#0369a1}
  </style>
</head>
<body>
  <main class="shell">
    <header class="header">
      <div>
        <h1 class="title">${safeTitle}</h1>
        <p class="sub">${safeWorkspace} · Đăng bởi ${escapeHtml(preview.createdByLabel || 'Threads Studio')}</p>
      </div>
      <div class="badges">
        <span class="badge">${safeResolution} · ${preview.fps}fps</span>
        <span class="badge">${safeAspect}</span>
        <span class="badge">${formatDuration(preview.durationSec)}</span>
        <span class="badge">${formatBytes(preview.sizeBytes)}</span>
      </div>
    </header>
    <div class="stage">
      <video controls playsinline preload="metadata"${posterAttr}>
        <source src="${streamPath}" type="video/mp4"/>
        Trình duyệt của bạn không hỗ trợ phát video HTML5.
      </video>
    </div>
    <footer class="footer">
      <span>Lượt xem: ${preview.viewCount + 1} · Powered by Threads Studio Cloud</span>
      <a class="btn" href="${streamPath}" download>Tải Video Preview (MP4)</a>
    </footer>
  </main>
</body>
</html>`;

    res
      .status(HttpStatus.OK)
      .setHeader('Cache-Control', 'no-store')
      .type('text/html; charset=utf-8')
      .send(html);
  }

  @Get(':shareToken/stream')
  @ApiOperation({
    summary: '302 redirect to short-lived Storj S3 presigned video stream URL',
  })
  async redirectVideoStream(
    @Param('shareToken') shareToken: string,
    @Res() res: Response,
  ) {
    const preview = await this.findPlayablePreview(shareToken);
    if (!preview) {
      res.status(HttpStatus.NOT_FOUND).send('Preview video not available.');
      return;
    }

    const signedUrl = await this.storj.createPresignedStreamUrl(
      preview.storageKey,
      'video/mp4',
    );
    res
      .status(HttpStatus.FOUND)
      .setHeader('Cache-Control', 'no-store')
      .redirect(signedUrl);
  }

  @Get(':shareToken/thumb')
  @ApiOperation({
    summary: '302 redirect to short-lived Storj S3 presigned thumbnail URL',
  })
  async redirectThumbnail(
    @Param('shareToken') shareToken: string,
    @Res() res: Response,
  ) {
    const preview = await this.findPlayablePreview(shareToken);
    if (!preview || !preview.thumbnailKey) {
      res.status(HttpStatus.NOT_FOUND).send('Thumbnail not available.');
      return;
    }

    const signedUrl = await this.storj.createPresignedStreamUrl(
      preview.thumbnailKey,
      'image/jpeg',
    );
    res
      .status(HttpStatus.FOUND)
      .setHeader('Cache-Control', 'private, max-age=300')
      .redirect(signedUrl);
  }
}

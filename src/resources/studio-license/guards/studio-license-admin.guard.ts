import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StudioLicense, StudioLicenseStatus } from '@prisma/client';
import { timingSafeEqual } from 'crypto';
import { Request } from 'express';
import { PrismaService } from 'src/prisma/prisma.service';
import { normalizeLicenseKey } from 'src/resources/studio-license/studio-license.policy';

export interface StudioAdminActor {
  viaSecret: boolean;
  license: StudioLicense | null;
}

export interface StudioAdminRequest extends Request {
  studioAdminActor?: StudioAdminActor;
}

/**
 * Dual-authentication Admin Guard for /studio-license/admin/* endpoints:
 * 1. `x-license-admin-key`: Static shared secret (`LICENSE_ADMIN_SECRET`) for CLI / automation / Swagger.
 * 2. `x-studio-license-key`: Active, non-expired StudioLicense with `isAdmin = true` for Desktop Admin Toolbox.
 */
@Injectable()
export class StudioLicenseAdminGuard implements CanActivate {
  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  private extractHeader(req: Request, name: string): string {
    const raw = req.headers[name];
    if (Array.isArray(raw)) return (raw[0] || '').trim();
    return typeof raw === 'string' ? raw.trim() : '';
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<StudioAdminRequest>();

    // Path 1: Static server secret header (backwards compatible with existing scripts).
    const providedSecret = this.extractHeader(request, 'x-license-admin-key');
    if (providedSecret) {
      const configuredSecret = (
        this.configService.get<string>('LICENSE_ADMIN_SECRET') || ''
      ).trim();

      if (!configuredSecret) {
        throw new UnauthorizedException(
          'LICENSE_ADMIN_SECRET is not configured on the server.',
        );
      }

      const expectedBuf = Buffer.from(configuredSecret, 'utf8');
      const providedBuf = Buffer.from(providedSecret, 'utf8');
      if (
        expectedBuf.length !== providedBuf.length ||
        !timingSafeEqual(expectedBuf, providedBuf)
      ) {
        throw new UnauthorizedException('Invalid x-license-admin-key.');
      }

      request.studioAdminActor = { viaSecret: true, license: null };
      return true;
    }

    // Path 2: Active Admin License key from Desktop Admin Toolbox.
    const providedLicenseKey = this.extractHeader(
      request,
      'x-studio-license-key',
    );
    if (!providedLicenseKey) {
      throw new UnauthorizedException(
        'Missing x-license-admin-key or x-studio-license-key header.',
      );
    }

    const normalizedKey = normalizeLicenseKey(providedLicenseKey);
    const license = await this.prisma.studioLicense.findUnique({
      where: { licenseKey: normalizedKey },
    });

    if (!license) {
      throw new UnauthorizedException('License key không tồn tại.');
    }
    if (!license.isAdmin) {
      throw new ForbiddenException(
        'License key này không có quyền Quản trị viên (Admin).',
      );
    }
    if (license.status !== StudioLicenseStatus.ACTIVE) {
      throw new ForbiddenException(
        'License Admin đang bị khóa hoặc đã thu hồi.',
      );
    }
    if (license.expiresAt && license.expiresAt.getTime() <= Date.now()) {
      throw new ForbiddenException('License Admin đã hết hạn sử dụng.');
    }

    request.studioAdminActor = { viaSecret: false, license };
    return true;
  }
}

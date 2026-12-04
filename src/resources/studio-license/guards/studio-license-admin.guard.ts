import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';
import { Request } from 'express';

/**
 * Protects /studio-license/admin/* endpoints using a shared secret in the
 * `x-license-admin-key` header (configured via LICENSE_ADMIN_SECRET).
 */
@Injectable()
export class StudioLicenseAdminGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const configuredSecret = (
      this.configService.get<string>('LICENSE_ADMIN_SECRET') || ''
    ).trim();

    if (!configuredSecret) {
      throw new ServiceUnavailableException(
        'LICENSE_ADMIN_SECRET is not configured on the server.',
      );
    }

    const request = context.switchToHttp().getRequest<Request>();
    const rawHeader = request.headers['x-license-admin-key'];
    const provided = Array.isArray(rawHeader)
      ? rawHeader[0]
      : typeof rawHeader === 'string'
        ? rawHeader
        : '';

    if (!provided) {
      throw new UnauthorizedException('Missing x-license-admin-key header.');
    }

    const expectedBuf = Buffer.from(configuredSecret, 'utf8');
    const providedBuf = Buffer.from(provided.trim(), 'utf8');
    if (
      expectedBuf.length !== providedBuf.length ||
      !timingSafeEqual(expectedBuf, providedBuf)
    ) {
      throw new UnauthorizedException('Invalid x-license-admin-key.');
    }

    return true;
  }
}

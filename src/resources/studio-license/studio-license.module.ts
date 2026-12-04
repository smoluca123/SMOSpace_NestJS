import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { StudioLicenseAdminGuard } from 'src/resources/studio-license/guards/studio-license-admin.guard';
import { StudioLicenseController } from 'src/resources/studio-license/studio-license.controller';
import { StudioLicenseService } from 'src/resources/studio-license/studio-license.service';

@Module({
  imports: [PrismaModule],
  controllers: [StudioLicenseController],
  providers: [StudioLicenseService, StudioLicenseAdminGuard],
  exports: [StudioLicenseService],
})
export class StudioLicenseModule {}

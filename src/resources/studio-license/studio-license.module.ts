import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { StudioLicenseAdminGuard } from 'src/resources/studio-license/guards/studio-license-admin.guard';
import { StudioLicenseAuthGuard } from 'src/resources/studio-license/guards/studio-license-auth.guard';
import { StorjS3Service } from 'src/resources/studio-license/storj-s3.service';
import { StudioAdminService } from 'src/resources/studio-license/studio-admin.service';
import { StudioCloudFolderService } from 'src/resources/studio-license/studio-cloud-folder.service';
import { StudioCloudController } from 'src/resources/studio-license/studio-cloud.controller';
import { StudioCloudService } from 'src/resources/studio-license/studio-cloud.service';
import { StudioLicenseController } from 'src/resources/studio-license/studio-license.controller';
import { StudioLicenseService } from 'src/resources/studio-license/studio-license.service';
import { StudioPreviewPublicController } from 'src/resources/studio-license/studio-preview-public.controller';
import { StudioStoreController } from 'src/resources/studio-license/studio-store.controller';
import { StudioStoreService } from 'src/resources/studio-license/studio-store.service';
import { StudioTeamController } from 'src/resources/studio-license/studio-team.controller';
import { StudioTeamService } from 'src/resources/studio-license/studio-team.service';

@Module({
  imports: [PrismaModule],
  controllers: [
    // Register StudioStoreController before StudioLicenseController so /admin/store/* never collides with /admin/:licenseKey
    StudioStoreController,
    StudioLicenseController,
    StudioTeamController,
    StudioCloudController,
    StudioPreviewPublicController,
  ],
  providers: [
    StorjS3Service,
    StudioLicenseService,
    StudioTeamService,
    StudioCloudFolderService,
    StudioCloudService,
    StudioStoreService,
    StudioAdminService,
    StudioLicenseAdminGuard,
    StudioLicenseAuthGuard,
  ],
  exports: [
    StudioLicenseService,
    StudioTeamService,
    StudioCloudFolderService,
    StudioCloudService,
    StudioStoreService,
    StorjS3Service,
  ],
})
export class StudioLicenseModule {}

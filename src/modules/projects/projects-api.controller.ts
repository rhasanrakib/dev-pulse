import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ProjectApiKeyGuard } from './guards/project-api-key.guard';
import type { CachedProjectAuth } from './interfaces/cached-project-auth.interface';


@Controller('api/v1/projects')
@UseGuards(ProjectApiKeyGuard)
export class ProjectsApiController {
  @Get('me')
  getAuthenticatedProject(@Req() req: Request) {
    const project = (req as any).project as CachedProjectAuth;
    return {
      success: true,
      project: {
        id: project.id,
        name: project.name,
        slug: project.slug,
        enabled: project.enabled,
        allowedIps: project.allowedIps,
      },
    };
  }
}

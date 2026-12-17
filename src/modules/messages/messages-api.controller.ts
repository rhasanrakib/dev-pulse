import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ProjectApiKeyGuard } from '../projects/guards/project-api-key.guard';
import { RedisAvailableGuard } from '../notifications/redis-available.guard';
import type { CachedProjectAuth } from '../projects/interfaces/cached-project-auth.interface';
import { MessagesService } from './messages.service';
import { SendEmailDto } from './dto/send-email.dto';
import { SendSmsDto } from './dto/send-sms.dto';

function projectOf(req: Request): CachedProjectAuth {
  return (req as any).project;
}

/**
 * Email and SMS for Projects. Same guards as Notifications: Redis must be up,
 * then the Project API key, IP allowlist and per-Project rate limit.
 */
@Controller('api/v1')
@UseGuards(RedisAvailableGuard, ProjectApiKeyGuard)
export class MessagesApiController {
  constructor(private readonly messages: MessagesService) {}

  @Post('emails')
  @HttpCode(HttpStatus.ACCEPTED)
  sendEmail(@Req() req: Request, @Body() dto: SendEmailDto) {
    return this.messages.acceptEmail(projectOf(req).id, dto, 'api');
  }

  @Post('sms')
  @HttpCode(HttpStatus.ACCEPTED)
  sendSms(@Req() req: Request, @Body() dto: SendSmsDto) {
    return this.messages.acceptSms(projectOf(req).id, dto, 'api');
  }

  /** Delivery status only; recipients and content are never returned here. */
  @Get('messages/:id')
  status(@Req() req: Request, @Param('id') id: string) {
    return this.messages.statusForProject(projectOf(req).id, id);
  }
}

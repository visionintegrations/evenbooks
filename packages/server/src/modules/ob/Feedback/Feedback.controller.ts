import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClsService } from 'nestjs-cls';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { TenantAgnosticRoute } from '@/modules/Tenancy/TenancyGlobal.guard';
import { CreateFeedbackDto } from './dtos/Feedback.dto';
import { FeedbackService } from './Feedback.service';

/**
 * Evenbooks beta feedback. Any signed-in user; no permission needed. The
 * server, never the browser, talks to GitHub.
 */
@Controller('ob/feedback')
@ApiTags('Evenbooks feedback')
@ApiCommonHeaders()
@TenantAgnosticRoute()
export class FeedbackController {
  constructor(
    private readonly feedback: FeedbackService,
    private readonly cls: ClsService,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Whether the feedback button is on' })
  status() {
    return { enabled: this.feedback.isEnabled() };
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Send feedback; it becomes a GitHub issue' })
  async create(@Body() body: CreateFeedbackDto) {
    const userId = this.cls.get<number>('userId');
    return this.feedback.submit({
      userId,
      tenantId: await this.feedback.resolveTenantId(
        userId,
        this.cls.get('organizationId'),
      ),
      kind: body.kind,
      message: body.message,
      page: body.page,
      appVersion: body.appVersion,
    });
  }
}

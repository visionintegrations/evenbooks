import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Ability } from '@casl/ability';
import type { Request } from 'express';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { ObSearchService } from './ObSearch.service';
import { ObSearchQueryDto } from './dtos/ObSearchQuery.dto';

/** Evenbooks A6: global search (the top-bar search box). */
@Controller('search')
@ApiTags('Evenbooks - Search')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObSearchController {
  constructor(private readonly searchService: ObSearchService) {}

  // No route-level permission: each type is filtered by the caller's View ability.
  @Get()
  @ApiOperation({
    summary:
      'Search customers, vendors, items, accounts and transactions by name, number, reference or amount.',
  })
  search(
    @Query() query: ObSearchQueryDto,
    @Req() req: Request & { ability?: Ability },
  ) {
    const ability = req.ability;
    return this.searchService.search(query, (action, subject) =>
      Boolean(ability?.can(action, subject)),
    );
  }
}

import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { UserResponseDto } from '../users/dto/user-response.dto';
import { ActivityFeedService } from './activity-feed.service';
import { ActivityFeedQueryDto } from './dto/activity-feed.dto';

@ApiTags('activity-feed')
@ApiBearerAuth()
@Controller('activity-feed')
export class ActivityFeedController {
  constructor(private readonly service: ActivityFeedService) {}

  @Get()
  @ApiOperation({ summary: 'Cursor-paginated activity feed for the authenticated user' })
  getFeed(
    @CurrentUser() user: UserResponseDto,
    @Query() query: ActivityFeedQueryDto,
  ) {
    return this.service.getFeed(user.walletAddress, query);
  }

  @Get('summary')
  @ApiOperation({ summary: '30-day activity summary (inflow, outflow, count, avg)' })
  getSummary(@CurrentUser() user: UserResponseDto) {
    return this.service.getSummary(user.walletAddress);
  }

  @Get('monthly')
  @ApiOperation({ summary: 'Monthly breakdown for the last 6 months' })
  getMonthly(@CurrentUser() user: UserResponseDto) {
    return this.service.getMonthlyBreakdown(user.walletAddress);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detailed single activity view including blockchain metadata' })
  getDetail(
    @CurrentUser() user: UserResponseDto,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.getDetail(user.walletAddress, id);
  }
}

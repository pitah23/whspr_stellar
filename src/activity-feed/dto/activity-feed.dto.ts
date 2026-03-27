import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { TransactionStatus, TransactionType } from '../../transactions/entities/transaction.entity';

// ── Query ──────────────────────────────────────────────────────────────────

export class ActivityFeedQueryDto {
  /** Cursor: id of the last item from the previous page */
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  after?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;

  @ApiPropertyOptional({ enum: TransactionType })
  @IsOptional()
  @IsEnum(TransactionType)
  type?: TransactionType;

  @ApiPropertyOptional({ enum: TransactionStatus })
  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;

  @ApiPropertyOptional({ description: 'ISO date string — start of range' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'ISO date string — end of range' })
  @IsOptional()
  @IsDateString()
  to?: string;

  /** Full-text search across note and counterparty username */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;
}

// ── Counterparty ───────────────────────────────────────────────────────────

export class CounterpartyDto {
  @ApiProperty() id!: string;
  @ApiPropertyOptional() username!: string | null;
  @ApiPropertyOptional() displayName!: string | null;
  @ApiPropertyOptional() avatarUrl!: string | null;
  @ApiProperty() walletAddress!: string;
}

// ── Feed item ──────────────────────────────────────────────────────────────

export class ActivityFeedItemDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: TransactionType }) type!: TransactionType;
  /** Human-readable label, e.g. "Sent", "Received", "Tip" */
  @ApiProperty() displayType!: string;
  @ApiProperty() amount!: string;
  /** Amount converted at the transaction-time rate (stored as tokenId rate proxy) */
  @ApiPropertyOptional() amountNgn!: string | null;
  @ApiProperty() fee!: string;
  @ApiProperty({ enum: TransactionStatus }) status!: TransactionStatus;
  @ApiPropertyOptional() counterparty!: CounterpartyDto | null;
  @ApiPropertyOptional() note!: string | null;
  @ApiProperty() createdAt!: Date;
  /** Emoji / icon key for the UI */
  @ApiProperty() icon!: string;
}

export class ActivityFeedDto {
  @ApiProperty({ type: [ActivityFeedItemDto] }) items!: ActivityFeedItemDto[];
  @ApiPropertyOptional({ description: 'Cursor for the next page' }) nextCursor!: string | null;
  @ApiProperty() hasMore!: boolean;
}

// ── Detail ─────────────────────────────────────────────────────────────────

export class ActivityDetailDto extends ActivityFeedItemDto {
  @ApiPropertyOptional() txHash!: string | null;
  @ApiPropertyOptional() network!: string;
  @ApiPropertyOptional() ledger!: string | null;
  @ApiPropertyOptional() confirmedAt!: Date | null;
  @ApiPropertyOptional() failureReason!: string | null;
  @ApiProperty() updatedAt!: Date;
}

// ── Summary ────────────────────────────────────────────────────────────────

export class ActivitySummaryDto {
  @ApiProperty() totalInflow!: string;
  @ApiProperty() totalOutflow!: string;
  @ApiProperty() transactionCount!: number;
  @ApiProperty() averageTransactionValue!: string;
}

// ── Monthly breakdown ──────────────────────────────────────────────────────

export class MonthlyBreakdownItemDto {
  @ApiProperty({ example: '2025-03' }) month!: string;
  @ApiProperty() incoming!: string;
  @ApiProperty() outgoing!: string;
  @ApiProperty() count!: number;
}

export class MonthlyBreakdownDto {
  @ApiProperty({ type: [MonthlyBreakdownItemDto] }) months!: MonthlyBreakdownItemDto[];
}

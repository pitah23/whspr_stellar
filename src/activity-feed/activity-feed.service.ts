import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { Transaction, TransactionStatus, TransactionType } from '../transactions/entities/transaction.entity';
import { User } from '../users/entities/user.entity';
import {
  ActivityDetailDto,
  ActivityFeedDto,
  ActivityFeedItemDto,
  ActivityFeedQueryDto,
  ActivitySummaryDto,
  CounterpartyDto,
  MonthlyBreakdownDto,
  MonthlyBreakdownItemDto,
} from './dto/activity-feed.dto';

const ICON_MAP: Record<TransactionType, string> = {
  [TransactionType.TRANSFER]: '💸',
  [TransactionType.TIP]: '🎁',
  [TransactionType.SPLIT]: '✂️',
  [TransactionType.TREASURY]: '🏦',
};

const DISPLAY_TYPE_MAP: Record<TransactionType, string> = {
  [TransactionType.TRANSFER]: 'Transfer',
  [TransactionType.TIP]: 'Tip',
  [TransactionType.SPLIT]: 'Split',
  [TransactionType.TREASURY]: 'Treasury',
};

@Injectable()
export class ActivityFeedService {
  constructor(
    @InjectRepository(Transaction)
    private readonly txRepo: Repository<Transaction>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  // ── Feed ───────────────────────────────────────────────────────────────────

  async getFeed(walletAddress: string, query: ActivityFeedQueryDto): Promise<ActivityFeedDto> {
    const limit = Math.min(query.limit ?? 20, 50);
    const qb = this.buildBaseQuery(walletAddress, query);

    // Cursor pagination: fetch limit+1 to detect hasMore
    qb.orderBy('tx.createdAt', 'DESC').addOrderBy('tx.id', 'DESC').take(limit + 1);

    if (query.after) {
      const cursor = await this.txRepo.findOne({ where: { id: query.after } });
      if (cursor) {
        qb.andWhere(
          new Brackets((sub) => {
            sub
              .where('tx.createdAt < :cursorDate', { cursorDate: cursor.createdAt })
              .orWhere('(tx.createdAt = :cursorDate AND tx.id < :cursorId)', {
                cursorDate: cursor.createdAt,
                cursorId: cursor.id,
              });
          }),
        );
      }
    }

    const rows = await qb.getMany();
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;

    // Batch-load counterparties to avoid N+1
    const counterpartyMap = await this.batchLoadCounterparties(walletAddress, items);

    const dtos = items.map((tx) => this.toFeedItem(tx, walletAddress, counterpartyMap));

    return {
      items: dtos,
      nextCursor: hasMore ? items[items.length - 1].id : null,
      hasMore,
    };
  }

  // ── Detail ─────────────────────────────────────────────────────────────────

  async getDetail(walletAddress: string, id: string): Promise<ActivityDetailDto> {
    const tx = await this.txRepo.findOne({ where: { id } });
    if (!tx) throw new NotFoundException(`Activity ${id} not found`);

    const counterpartyAddress =
      tx.fromAddress.toLowerCase() === walletAddress.toLowerCase()
        ? tx.toAddress
        : tx.fromAddress;

    const counterpartyUser = await this.userRepo.findOne({
      where: { walletAddress: counterpartyAddress.toLowerCase() },
    });

    const counterparty = counterpartyUser ? this.toCounterpartyDto(counterpartyUser) : null;

    return {
      ...this.toFeedItem(tx, walletAddress, new Map()),
      counterparty,
      txHash: tx.txHash,
      network: tx.network,
      ledger: tx.ledger,
      confirmedAt: tx.confirmedAt,
      failureReason: tx.failureReason,
      updatedAt: tx.updatedAt,
    };
  }

  // ── Summary (30-day) ───────────────────────────────────────────────────────

  async getSummary(walletAddress: string): Promise<ActivitySummaryDto> {
    const since = new Date();
    since.setDate(since.getDate() - 30);

    const rows = await this.txRepo
      .createQueryBuilder('tx')
      .where(
        new Brackets((sub) => {
          sub
            .where('LOWER(tx.fromAddress) = :addr', { addr: walletAddress.toLowerCase() })
            .orWhere('LOWER(tx.toAddress) = :addr', { addr: walletAddress.toLowerCase() });
        }),
      )
      .andWhere('tx.status = :status', { status: TransactionStatus.CONFIRMED })
      .andWhere('tx.createdAt >= :since', { since })
      .select(['tx.amount', 'tx.fromAddress'])
      .getMany();

    let inflow = 0;
    let outflow = 0;

    for (const tx of rows) {
      const amt = parseFloat(tx.amount);
      if (tx.fromAddress.toLowerCase() === walletAddress.toLowerCase()) {
        outflow += amt;
      } else {
        inflow += amt;
      }
    }

    const count = rows.length;
    const avg = count > 0 ? (inflow + outflow) / count : 0;

    return {
      totalInflow: inflow.toFixed(7),
      totalOutflow: outflow.toFixed(7),
      transactionCount: count,
      averageTransactionValue: avg.toFixed(7),
    };
  }

  // ── Monthly breakdown (last 6 months) ─────────────────────────────────────

  async getMonthlyBreakdown(walletAddress: string): Promise<MonthlyBreakdownDto> {
    const since = new Date();
    since.setMonth(since.getMonth() - 6);
    since.setDate(1);
    since.setHours(0, 0, 0, 0);

    const rows = await this.txRepo
      .createQueryBuilder('tx')
      .where(
        new Brackets((sub) => {
          sub
            .where('LOWER(tx.fromAddress) = :addr', { addr: walletAddress.toLowerCase() })
            .orWhere('LOWER(tx.toAddress) = :addr', { addr: walletAddress.toLowerCase() });
        }),
      )
      .andWhere('tx.status = :status', { status: TransactionStatus.CONFIRMED })
      .andWhere('tx.createdAt >= :since', { since })
      .select(['tx.amount', 'tx.fromAddress', 'tx.createdAt'])
      .getMany();

    // Aggregate into month buckets
    const buckets = new Map<string, { incoming: number; outgoing: number; count: number }>();

    for (const tx of rows) {
      const d = new Date(tx.createdAt);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!buckets.has(key)) buckets.set(key, { incoming: 0, outgoing: 0, count: 0 });
      const b = buckets.get(key)!;
      const amt = parseFloat(tx.amount);
      if (tx.fromAddress.toLowerCase() === walletAddress.toLowerCase()) {
        b.outgoing += amt;
      } else {
        b.incoming += amt;
      }
      b.count++;
    }

    // Build last 6 months in order (including empty months)
    const months: MonthlyBreakdownItemDto[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const b = buckets.get(key) ?? { incoming: 0, outgoing: 0, count: 0 };
      months.push({
        month: key,
        incoming: b.incoming.toFixed(7),
        outgoing: b.outgoing.toFixed(7),
        count: b.count,
      });
    }

    return { months };
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private buildBaseQuery(walletAddress: string, query: ActivityFeedQueryDto) {
    const qb = this.txRepo
      .createQueryBuilder('tx')
      .where(
        new Brackets((sub) => {
          sub
            .where('LOWER(tx.fromAddress) = :addr', { addr: walletAddress.toLowerCase() })
            .orWhere('LOWER(tx.toAddress) = :addr', { addr: walletAddress.toLowerCase() });
        }),
      );

    if (query.type) qb.andWhere('tx.type = :type', { type: query.type });
    if (query.status) qb.andWhere('tx.status = :status', { status: query.status });
    if (query.from) qb.andWhere('tx.createdAt >= :from', { from: new Date(query.from) });
    if (query.to) qb.andWhere('tx.createdAt <= :to', { to: new Date(query.to) });

    if (query.search) {
      const term = `%${query.search.trim().toLowerCase()}%`;
      qb.andWhere(
        new Brackets((sub) => {
          sub
            .where('LOWER(tx.txHash) LIKE :term', { term })
            .orWhere('LOWER(tx.fromAddress) LIKE :term', { term })
            .orWhere('LOWER(tx.toAddress) LIKE :term', { term });
        }),
      );
    }

    return qb;
  }

  /**
   * Batch-loads all counterparty users for a page of transactions in a
   * single query — avoids N+1.
   */
  private async batchLoadCounterparties(
    walletAddress: string,
    txs: Transaction[],
  ): Promise<Map<string, User>> {
    const addresses = new Set<string>();
    for (const tx of txs) {
      const counterparty =
        tx.fromAddress.toLowerCase() === walletAddress.toLowerCase()
          ? tx.toAddress
          : tx.fromAddress;
      addresses.add(counterparty.toLowerCase());
    }

    if (addresses.size === 0) return new Map();

    const users = await this.userRepo
      .createQueryBuilder('u')
      .where('LOWER(u.walletAddress) IN (:...addresses)', {
        addresses: Array.from(addresses),
      })
      .select(['u.id', 'u.walletAddress', 'u.username', 'u.displayName', 'u.avatarUrl'])
      .getMany();

    const map = new Map<string, User>();
    for (const u of users) map.set(u.walletAddress.toLowerCase(), u);
    return map;
  }

  private toFeedItem(
    tx: Transaction,
    walletAddress: string,
    counterpartyMap: Map<string, User>,
  ): ActivityFeedItemDto {
    const isSender = tx.fromAddress.toLowerCase() === walletAddress.toLowerCase();
    const counterpartyAddress = isSender ? tx.toAddress : tx.fromAddress;
    const counterpartyUser = counterpartyMap.get(counterpartyAddress.toLowerCase()) ?? null;

    return {
      id: tx.id,
      type: tx.type,
      displayType: DISPLAY_TYPE_MAP[tx.type] ?? tx.type,
      amount: tx.amount,
      amountNgn: null, // populated when exchange rate data is available
      fee: tx.fee,
      status: tx.status,
      counterparty: counterpartyUser ? this.toCounterpartyDto(counterpartyUser) : null,
      note: tx.failureReason ?? null,
      createdAt: tx.createdAt,
      icon: ICON_MAP[tx.type] ?? '💳',
    };
  }

  private toCounterpartyDto(user: User): CounterpartyDto {
    return {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      walletAddress: user.walletAddress,
    };
  }
}

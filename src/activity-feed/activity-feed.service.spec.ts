import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Brackets, SelectQueryBuilder } from 'typeorm';
import { Transaction, TransactionStatus, TransactionType } from '../transactions/entities/transaction.entity';
import { User } from '../users/entities/user.entity';
import { ActivityFeedService } from './activity-feed.service';

// ── Fixtures ───────────────────────────────────────────────────────────────

const WALLET = '0xabc';

const makeTx = (overrides: Partial<Transaction> = {}): Transaction =>
  ({
    id: 'tx-1',
    fromAddress: WALLET,
    toAddress: '0xdef',
    amount: '10.0000000',
    fee: '0.0000100',
    status: TransactionStatus.CONFIRMED,
    type: TransactionType.TRANSFER,
    txHash: 'hash-1',
    network: 'stellar_mainnet',
    ledger: null,
    failureReason: null,
    confirmedAt: new Date('2025-01-15'),
    createdAt: new Date('2025-01-15'),
    updatedAt: new Date('2025-01-15'),
    conversationId: null,
    messageId: null,
    tokenId: 'USDC',
    ...overrides,
  } as Transaction);

const makeUser = (overrides: Partial<User> = {}): User =>
  ({
    id: 'user-1',
    walletAddress: '0xdef',
    username: 'alice',
    displayName: 'Alice',
    avatarUrl: null,
    ...overrides,
  } as User);

// ── Query builder mock factory ─────────────────────────────────────────────

const makeQb = (results: Transaction[] = [], single: Transaction | null = null) => {
  const qb: Partial<SelectQueryBuilder<Transaction>> = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(results),
    getManyAndCount: jest.fn().mockResolvedValue([results, results.length]),
    getOne: jest.fn().mockResolvedValue(single),
  };
  return qb as SelectQueryBuilder<Transaction>;
};

// ── Tests ──────────────────────────────────────────────────────────────────

describe('ActivityFeedService', () => {
  let service: ActivityFeedService;
  let txRepo: any;
  let userRepo: any;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ActivityFeedService,
        {
          provide: getRepositoryToken(Transaction),
          useValue: {
            findOne: jest.fn(),
            createQueryBuilder: jest.fn(),
          },
        },
        {
          provide: getRepositoryToken(User),
          useValue: {
            findOne: jest.fn(),
            createQueryBuilder: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(ActivityFeedService);
    txRepo = module.get(getRepositoryToken(Transaction));
    userRepo = module.get(getRepositoryToken(User));
  });

  // ── getFeed ────────────────────────────────────────────────────────────────

  describe('getFeed', () => {
    it('returns empty feed when no transactions', async () => {
      txRepo.createQueryBuilder.mockReturnValue(makeQb([]));
      userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      const result = await service.getFeed(WALLET, { limit: 20 });

      expect(result.items).toHaveLength(0);
      expect(result.hasMore).toBe(false);
      expect(result.nextCursor).toBeNull();
    });

    it('returns items and sets hasMore when more exist', async () => {
      // Return limit+1 rows to trigger hasMore
      const txs = Array.from({ length: 3 }, (_, i) => makeTx({ id: `tx-${i}` }));
      txRepo.createQueryBuilder.mockReturnValue(makeQb(txs));
      userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      const result = await service.getFeed(WALLET, { limit: 2 });

      expect(result.items).toHaveLength(2);
      expect(result.hasMore).toBe(true);
      expect(result.nextCursor).toBe('tx-1');
    });

    it('applies cursor when after is provided', async () => {
      const cursor = makeTx({ id: 'cursor-id', createdAt: new Date('2025-01-10') });
      txRepo.findOne.mockResolvedValue(cursor);
      txRepo.createQueryBuilder.mockReturnValue(makeQb([makeTx()]));
      userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      const result = await service.getFeed(WALLET, { limit: 20, after: 'cursor-id' });

      expect(txRepo.findOne).toHaveBeenCalledWith({ where: { id: 'cursor-id' } });
      expect(result.items).toHaveLength(1);
    });

    it('enriches items with counterparty data via batch load', async () => {
      const tx = makeTx({ fromAddress: WALLET, toAddress: '0xdef' });
      const user = makeUser({ walletAddress: '0xdef' });

      txRepo.createQueryBuilder.mockReturnValue(makeQb([tx]));
      const userQb = makeQb([]);
      (userQb.getMany as jest.Mock).mockResolvedValue([user]);
      userRepo.createQueryBuilder.mockReturnValue(userQb);

      const result = await service.getFeed(WALLET, { limit: 20 });

      expect(result.items[0].counterparty).not.toBeNull();
      expect(result.items[0].counterparty!.username).toBe('alice');
    });

    it('caps limit at 50', async () => {
      txRepo.createQueryBuilder.mockReturnValue(makeQb([]));
      userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      const qb = makeQb([]);
      txRepo.createQueryBuilder.mockReturnValue(qb);

      await service.getFeed(WALLET, { limit: 100 });

      // take() should be called with 51 (50+1 for hasMore detection)
      expect(qb.take).toHaveBeenCalledWith(51);
    });

    it('maps correct icon and displayType for each transaction type', async () => {
      const types = [
        TransactionType.TRANSFER,
        TransactionType.TIP,
        TransactionType.SPLIT,
        TransactionType.TREASURY,
      ];

      for (const type of types) {
        const tx = makeTx({ type });
        txRepo.createQueryBuilder.mockReturnValue(makeQb([tx]));
        userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

        const result = await service.getFeed(WALLET, { limit: 20 });
        expect(result.items[0].icon).toBeTruthy();
        expect(result.items[0].displayType).toBeTruthy();
      }
    });
  });

  // ── getDetail ──────────────────────────────────────────────────────────────

  describe('getDetail', () => {
    it('returns detail with blockchain metadata', async () => {
      const tx = makeTx();
      txRepo.findOne.mockResolvedValue(tx);
      userRepo.findOne.mockResolvedValue(makeUser());

      const result = await service.getDetail(WALLET, 'tx-1');

      expect(result.txHash).toBe('hash-1');
      expect(result.network).toBe('stellar_mainnet');
      expect(result.counterparty).not.toBeNull();
    });

    it('throws NotFoundException for unknown id', async () => {
      txRepo.findOne.mockResolvedValue(null);
      await expect(service.getDetail(WALLET, 'bad-id')).rejects.toThrow(NotFoundException);
    });

    it('returns null counterparty when no matching user', async () => {
      txRepo.findOne.mockResolvedValue(makeTx());
      userRepo.findOne.mockResolvedValue(null);

      const result = await service.getDetail(WALLET, 'tx-1');
      expect(result.counterparty).toBeNull();
    });
  });

  // ── getSummary ─────────────────────────────────────────────────────────────

  describe('getSummary', () => {
    it('calculates inflow, outflow, count, and average', async () => {
      const txs = [
        makeTx({ fromAddress: '0xother', toAddress: WALLET, amount: '100.0000000' }),
        makeTx({ fromAddress: WALLET, toAddress: '0xother', amount: '40.0000000' }),
        makeTx({ fromAddress: '0xother', toAddress: WALLET, amount: '60.0000000' }),
      ];

      const qb = makeQb(txs);
      txRepo.createQueryBuilder.mockReturnValue(qb);

      const result = await service.getSummary(WALLET);

      expect(result.transactionCount).toBe(3);
      expect(parseFloat(result.totalInflow)).toBeCloseTo(160, 2);
      expect(parseFloat(result.totalOutflow)).toBeCloseTo(40, 2);
      expect(parseFloat(result.averageTransactionValue)).toBeCloseTo(200 / 3, 2);
    });

    it('returns zeros when no transactions', async () => {
      txRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      const result = await service.getSummary(WALLET);

      expect(result.transactionCount).toBe(0);
      expect(result.totalInflow).toBe('0.0000000');
      expect(result.totalOutflow).toBe('0.0000000');
      expect(result.averageTransactionValue).toBe('0.0000000');
    });
  });

  // ── getMonthlyBreakdown ────────────────────────────────────────────────────

  describe('getMonthlyBreakdown', () => {
    it('returns exactly 6 months in chronological order', async () => {
      txRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      const result = await service.getMonthlyBreakdown(WALLET);

      expect(result.months).toHaveLength(6);
      // Months should be in ascending order
      for (let i = 1; i < result.months.length; i++) {
        expect(result.months[i].month >= result.months[i - 1].month).toBe(true);
      }
    });

    it('aggregates incoming and outgoing per month', async () => {
      const now = new Date();
      const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

      const txs = [
        makeTx({ fromAddress: '0xother', toAddress: WALLET, amount: '50.0000000', createdAt: now }),
        makeTx({ fromAddress: WALLET, toAddress: '0xother', amount: '20.0000000', createdAt: now }),
      ];

      txRepo.createQueryBuilder.mockReturnValue(makeQb(txs));

      const result = await service.getMonthlyBreakdown(WALLET);
      const current = result.months.find((m) => m.month === thisMonth);

      expect(current).toBeDefined();
      expect(parseFloat(current!.incoming)).toBeCloseTo(50, 2);
      expect(parseFloat(current!.outgoing)).toBeCloseTo(20, 2);
      expect(current!.count).toBe(2);
    });

    it('fills empty months with zeros', async () => {
      txRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      const result = await service.getMonthlyBreakdown(WALLET);

      for (const m of result.months) {
        expect(m.incoming).toBe('0.0000000');
        expect(m.outgoing).toBe('0.0000000');
        expect(m.count).toBe(0);
      }
    });
  });

  // ── Filtering ──────────────────────────────────────────────────────────────

  describe('filtering', () => {
    it('applies type filter to query builder', async () => {
      const qb = makeQb([]);
      txRepo.createQueryBuilder.mockReturnValue(qb);
      userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      await service.getFeed(WALLET, { limit: 20, type: TransactionType.TIP });

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('tx.type'),
        expect.objectContaining({ type: TransactionType.TIP }),
      );
    });

    it('applies status filter to query builder', async () => {
      const qb = makeQb([]);
      txRepo.createQueryBuilder.mockReturnValue(qb);
      userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      await service.getFeed(WALLET, { limit: 20, status: TransactionStatus.PENDING });

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('tx.status'),
        expect.objectContaining({ status: TransactionStatus.PENDING }),
      );
    });

    it('applies date range filters', async () => {
      const qb = makeQb([]);
      txRepo.createQueryBuilder.mockReturnValue(qb);
      userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      await service.getFeed(WALLET, {
        limit: 20,
        from: '2025-01-01',
        to: '2025-01-31',
      });

      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('tx.createdAt >='),
        expect.any(Object),
      );
      expect(qb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('tx.createdAt <='),
        expect.any(Object),
      );
    });

    it('applies search filter to query builder', async () => {
      const qb = makeQb([]);
      txRepo.createQueryBuilder.mockReturnValue(qb);
      userRepo.createQueryBuilder.mockReturnValue(makeQb([]));

      await service.getFeed(WALLET, { limit: 20, search: 'alice' });

      // search triggers andWhere with a Brackets instance
      expect(qb.andWhere).toHaveBeenCalledWith(expect.any(Brackets));
    });
  });
});

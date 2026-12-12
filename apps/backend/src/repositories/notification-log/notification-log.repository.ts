import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class NotificationLogRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Throttling check: was an alert with this dedup key already sent since `since`? */
  async wasSentSince(dedupKey: string, since: Date): Promise<boolean> {
    const recent = await this.prisma.notificationLog.findFirst({
      where: { dedupKey, sentAt: { gte: since } },
    });
    return recent !== null;
  }

  /** Last send time of every dedup key starting with `prefix`, sent since `since`. */
  async lastSentByPrefix(prefix: string, since: Date): Promise<Map<string, Date>> {
    const rows = await this.prisma.notificationLog.groupBy({
      by: ['dedupKey'],
      where: { dedupKey: { startsWith: prefix }, sentAt: { gte: since } },
      _max: { sentAt: true },
    });
    return new Map(rows.map((r) => [r.dedupKey, r._max.sentAt!]));
  }

  async record(dedupKey: string): Promise<void> {
    await this.prisma.notificationLog.create({ data: { dedupKey } });
  }
}

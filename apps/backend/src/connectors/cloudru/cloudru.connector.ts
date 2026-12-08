import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Account, Connector, PaymentData, ServiceData } from '../connector.interface';

export const cloudRuCredentialsSchema = z.object({
  accountId: z.string().trim().min(1),
  token: z.string().trim().min(1),
  secretKey: z.string().trim().min(1),
});

type CloudRuCredentials = z.infer<typeof cloudRuCredentialsSchema>;

const pageSchema = z.object({
  consumptions: z.array(
    z.intersection(
      z.object({ id: z.string().optional(), encode_id: z.string().optional() }),
      z.discriminatedUnion('is_delete', [
        z.object({ is_delete: z.literal(true) }),
        z.object({
          is_delete: z.literal(false).optional(),
          usedate: z.iso.datetime({ offset: true }),
          servname: z.string().min(1),
          amount_nds: z.number(),
        }),
      ]),
    ),
  ),
  next_page_token: z.string().optional(),
});

type Consumption = z.infer<typeof pageSchema>['consumptions'][number];

export class CloudRuConnector implements Connector {
  private readonly http = createHttp({ timeout: REQUEST_TIMEOUT_MS, maxRedirects: 0 });
  private readonly credentials: CloudRuCredentials;
  private payments?: Promise<PaymentData[]>;
  readonly paymentReconciliationWindow: { from: Date; to: Date };

  constructor(credentials: unknown) {
    const parsed = cloudRuCredentialsSchema.safeParse(credentials);
    if (!parsed.success) throw new Error('Cloud.ru: incomplete credentials');
    this.credentials = parsed.data;

    const to = new Date();
    to.setUTCHours(0, 0, 0, 0);
    const from = new Date(to);
    from.setUTCDate(from.getUTCDate() - 60);
    this.paymentReconciliationWindow = { from, to };
  }

  kind(): string {
    return 'cloudru';
  }

  async fetchAccount(signal: AbortSignal): Promise<Account> {
    // Verify access to the actual billing scope so an invalid agreement fails the sync.
    await this.fetchPayments(signal);
    return { balance: null, currency: 'RUB' };
  }

  async fetchServices(): Promise<ServiceData[]> {
    return [];
  }

  fetchPayments(signal: AbortSignal): Promise<PaymentData[]> {
    this.payments ??= this.loadPayments(signal).catch((error) => {
      this.payments = undefined;
      throw error;
    });
    return this.payments;
  }

  private async loadPayments(signal: AbortSignal): Promise<PaymentData[]> {
    const { accountId, token, secretKey } = this.credentials;
    const { data: auth } = await this.http.post<{ access_token?: string }>(
      'https://iam.api.cloud.ru/api/v1/auth/token',
      { keyId: token, secret: secretKey },
      { signal },
    );
    if (typeof auth?.access_token !== 'string' || !auth.access_token.trim()) {
      throw new Error('Cloud.ru: missing IAM access token');
    }

    const { from, to } = this.paymentReconciliationWindow;
    const records = new Map<string, Consumption>();
    const seenTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const { data } = await this.http.get('https://organization.api.cloud.ru/v2/consumption', {
        headers: { Authorization: `Bearer ${auth.access_token}` },
        params: {
          agreement_id: accountId,
          start_date: from.toISOString(),
          end_date: to.toISOString(),
          'page_filter.page_size': 5000,
          'page_filter.page_token': pageToken,
        },
        signal,
      });
      const parsed = pageSchema.safeParse(data);
      if (!parsed.success) throw new Error('Cloud.ru: invalid consumption response');

      for (const row of parsed.data.consumptions) {
        const id = row.id || row.encode_id;
        if (!id) throw new Error('Cloud.ru: missing consumption ID');
        if (!records.get(id)?.is_delete) records.set(id, row);
      }

      pageToken = parsed.data.next_page_token;
      if (pageToken) {
        if (seenTokens.has(pageToken)) throw new Error('Cloud.ru: repeated pagination token');
        seenTokens.add(pageToken);
      }
    } while (pageToken);

    const totals = new Map<string, PaymentData>();
    for (const row of records.values()) {
      if (row.is_delete) continue;
      // Bill by the calendar day Cloud.ru reports, not its UTC shift (+03:00 midnight is the day before in UTC).
      const date = new Date(`${row.usedate.slice(0, 10)}T00:00:00Z`);
      if (date < from || date >= to) continue;

      // Sum before rounding to kopecks. Individual metering rows can cost less than a kopeck.
      const key = JSON.stringify([date.toISOString(), row.servname]);
      const payment = totals.get(key);
      if (payment) {
        payment.amount = payment.amount.plus(row.amount_nds);
      } else {
        const hash = createHash('sha256').update(key).digest('hex');
        totals.set(key, {
          externalId: `cloudru:charge:${hash}`,
          type: 'charge',
          amount: new Decimal(row.amount_nds),
          currency: 'RUB',
          date,
          description: row.servname,
        });
      }
    }
    return [...totals.values()].filter((payment) => !payment.amount.toDecimalPlaces(2).isZero());
  }
}

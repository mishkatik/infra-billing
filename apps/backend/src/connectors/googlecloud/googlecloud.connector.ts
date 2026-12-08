import { isAxiosError } from 'axios';
import { sign } from 'jsonwebtoken';
import { createHttp, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Connector } from '../connector.interface';
import { invoiceMonth, mapGoogleCloudCosts } from './googlecloud.mapper';
import { type BigQueryResults, googleCloudCredentialsSchema } from './googlecloud.types';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const BIGQUERY_URL = 'https://bigquery.googleapis.com/bigquery/v2';

export class GoogleCloudConnector implements Connector {
  private readonly http = createHttp({ timeout: REQUEST_TIMEOUT_MS, maxRedirects: 0 });
  private readonly credentials;
  private readonly now = new Date();
  private costs?: ReturnType<typeof mapGoogleCloudCosts>;

  constructor(credentials: unknown) {
    const parsed = googleCloudCredentialsSchema.safeParse(credentials);
    if (!parsed.success)
      throw new Error('Google Cloud: invalid billing export table or service account key');
    this.credentials = parsed.data;
  }

  kind(): string {
    return 'googlecloud';
  }

  async fetchAccount(signal: AbortSignal) {
    return (await this.fetchCosts(signal)).account;
  }

  async fetchServices(signal: AbortSignal) {
    return (await this.fetchCosts(signal)).services;
  }

  async fetchPayments(signal: AbortSignal) {
    return (await this.fetchCosts(signal)).payments;
  }

  private async fetchCosts(signal: AbortSignal) {
    if (this.costs) return this.costs;
    const current = invoiceMonth(this.now, 0);
    try {
      const rows = await this.queryCosts(invoiceMonth(this.now, -1), current, signal);
      this.costs = mapGoogleCloudCosts(rows, current);
      return this.costs;
    } catch (error) {
      // Axios error objects contain auth headers and the signed assertion in the request config.
      if (!isAxiosError(error)) throw error;
      const status = error.response?.status;
      const operation = error.config?.url === TOKEN_URL ? 'OAuth token exchange' : 'BigQuery query';
      throw new Error(`Google Cloud: ${operation} failed${status ? ` (HTTP ${status})` : ''}`);
    }
  }

  private async queryCosts(previous: string, current: string, signal: AbortSignal) {
    const { accountId: table, token: key } = this.credentials;
    const project = table.split('.')[0];
    const assertion = sign({ scope: 'https://www.googleapis.com/auth/bigquery' }, key.private_key, {
      algorithm: 'RS256',
      issuer: key.client_email,
      audience: TOKEN_URL,
      expiresIn: '1h',
    });
    const token = await this.http.post<{ access_token: string }>(
      TOKEN_URL,
      new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      { signal },
    );
    const headers = { Authorization: `Bearer ${token.data.access_token}` };
    const queryUrl = `${BIGQUERY_URL}/projects/${project}/queries`;
    const query = [
      "SELECT invoice.month, COALESCE(service.id, 'unallocated'),",
      "  COALESCE(MAX(NULLIF(service.description, '')), 'Unallocated'), currency,",
      '  SUM(CAST(cost AS NUMERIC) + COALESCE(',
      '    (SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) AS c), 0))',
      `FROM \`${table}\``,
      'WHERE invoice.month BETWEEN @previous AND @current',
      "GROUP BY invoice.month, COALESCE(service.id, 'unallocated'), currency",
    ].join('\n');
    const options = { headers, signal };
    const parameter = (name: string, value: string) => ({
      name,
      parameterType: { type: 'STRING' },
      parameterValue: { value },
    });
    let { data: page } = await this.http.post<BigQueryResults>(
      queryUrl,
      {
        query,
        useLegacySql: false,
        timeoutMs: 10_000,
        parameterMode: 'NAMED',
        queryParameters: [parameter('previous', previous), parameter('current', current)],
      },
      options,
    );
    const job = page.jobReference;
    const rows = [...(page.jobComplete ? (page.rows ?? []) : [])];
    while (!page.jobComplete || page.pageToken) {
      if (!job?.jobId) throw new Error('Google Cloud: BigQuery did not return a job ID');
      const result = await this.http.get<BigQueryResults>(
        `${queryUrl}/${encodeURIComponent(job.jobId)}`,
        {
          ...options,
          params: { location: job.location, pageToken: page.pageToken, timeoutMs: 10_000 },
        },
      );
      page = result.data;
      if (page.jobComplete) rows.push(...(page.rows ?? []));
    }
    return rows;
  }
}

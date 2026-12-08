import { auth, cloudasset, type cloudasset_v1 } from '@googleapis/cloudasset';
import { bigquery, type bigquery_v2 } from '@googleapis/bigquery';
import { proxyAgent, REQUEST_TIMEOUT_MS } from '../common/http';
import type { Connector } from '../connector.interface';
import { ASSET_TYPES, invoiceMonth, mapGoogleCloudCosts } from './googlecloud.mapper';
import { googleCloudCredentialsSchema, type BigQueryResults } from './googlecloud.types';

export class GoogleCloudConnector implements Connector {
  private readonly credentials;
  private readonly now = new Date();
  readonly paymentReconciliationWindow = {
    from: new Date(Date.UTC(this.now.getUTCFullYear(), this.now.getUTCMonth() - 1, 1)),
    to: new Date(Date.UTC(this.now.getUTCFullYear(), this.now.getUTCMonth() + 1, 1)),
  };
  private data?: ReturnType<typeof mapGoogleCloudCosts>;

  constructor(credentials: unknown) {
    const parsed = googleCloudCredentialsSchema.safeParse(credentials);
    if (!parsed.success)
      throw new Error('Google Cloud: invalid project, billing export table or service account key');
    this.credentials = parsed.data;
  }

  kind(): string {
    return 'googlecloud';
  }
  async fetchAccount(signal: AbortSignal) {
    return (await this.fetchData(signal)).account;
  }
  async fetchServices(signal: AbortSignal) {
    return (await this.fetchData(signal)).services;
  }
  async fetchPayments(signal: AbortSignal) {
    return (await this.fetchData(signal)).payments;
  }

  private async fetchData(signal: AbortSignal) {
    if (this.data) return this.data;
    const { token, projectName, accountId } = this.credentials;
    const agent = proxyAgent();
    const options = {
      signal,
      timeout: REQUEST_TIMEOUT_MS,
      retry: false,
      ...(agent ? { agent } : {}),
    };
    const jwt = new auth.JWT({
      email: token.client_email,
      key: token.private_key,
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
      transporterOptions: options,
    });
    const inventory = cloudasset({ version: 'v1', auth: jwt });
    const bq = bigquery({ version: 'v2', auth: jwt });
    const assets: cloudasset_v1.Schema$ResourceSearchResult[] = [];
    let next: string | undefined;
    let operation = 'Cloud Asset Inventory';
    try {
      do {
        const result = await inventory.v1.searchAllResources(
          {
            scope: `projects/${projectName}`,
            assetTypes: Object.keys(ASSET_TYPES),
            pageSize: 500,
            pageToken: next,
          },
          options,
        );
        assets.push(...(result.data.results ?? []));
        next = result.data.nextPageToken || undefined;
      } while (next);
      operation = 'BigQuery';
      const current = invoiceMonth(this.now, 0);
      const query = [
        "SELECT invoice.month, COALESCE(service.id, 'unallocated'),",
        "COALESCE(MAX(NULLIF(service.description, '')), 'Unallocated'), currency,",
        "COALESCE(resource.global_name, ''),",
        'SUM(CAST(cost AS NUMERIC) + COALESCE((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(credits) AS c), 0))',
        `FROM \`${accountId}\``,
        'WHERE invoice.month BETWEEN @previous AND @current AND project.id = @project',
        "GROUP BY invoice.month, COALESCE(service.id, 'unallocated'), currency, COALESCE(resource.global_name, '')",
      ].join('\n');
      const projectId = accountId.split('.')[0];
      const parameter = (name: string, value: string) => ({
        name,
        parameterType: { type: 'STRING' },
        parameterValue: { value },
      });
      const initial = await bq.jobs.query(
        {
          projectId,
          requestBody: {
            query,
            useLegacySql: false,
            timeoutMs: 10000,
            parameterMode: 'NAMED',
            queryParameters: [
              parameter('previous', invoiceMonth(this.now, -1)),
              parameter('current', current),
              parameter('project', projectName),
            ],
          },
        },
        options,
      );
      let page: bigquery_v2.Schema$QueryResponse | bigquery_v2.Schema$GetQueryResultsResponse =
        initial.data;
      const job = initial.data.jobReference;
      const rows = [...(page.jobComplete ? (page.rows ?? []) : [])];
      while (!page.jobComplete || page.pageToken) {
        if (!job?.jobId) throw new Error('Google Cloud: BigQuery did not return a job ID');
        const result = await bq.jobs.getQueryResults(
          {
            projectId,
            jobId: job.jobId,
            location: job.location ?? undefined,
            pageToken: page.pageToken ?? undefined,
            timeoutMs: 10000,
          },
          options,
        );
        page = result.data;
        if (page.jobComplete) rows.push(...(page.rows ?? []));
      }
      this.data = mapGoogleCloudCosts(
        assets,
        rows as NonNullable<BigQueryResults['rows']>,
        current,
      );
      return this.data;
    } catch (error) {
      if (signal.aborted) throw error;
      const status = (error as { response?: { status?: number } })?.response?.status;
      throw new Error(
        `Google Cloud: ${operation} request failed${status ? ` (HTTP ${status})` : ''}`,
      );
    }
  }
}

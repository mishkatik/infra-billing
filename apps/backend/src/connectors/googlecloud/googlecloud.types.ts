import { createPrivateKey } from 'node:crypto';
import { z } from 'zod';

const serviceAccountSchema = z.object({
  type: z.literal('service_account'),
  client_email: z.string().email(),
  private_key: z.string().refine((pem) => {
    try {
      return createPrivateKey(pem).asymmetricKeyType === 'rsa';
    } catch {
      return false;
    }
  }),
});

// Restrict the table path before interpolating it as a quoted BigQuery identifier.
export const googleCloudCredentialsSchema = z.object({
  accountId: z
    .string()
    .trim()
    .regex(
      /^[a-z][a-z0-9-]{4,28}[a-z0-9]\.[A-Za-z0-9_]+\.gcp_billing_export_resource_v1_[A-Za-z0-9_]+$/,
    ),
  projectName: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  token: z.string().transform((raw, ctx) => {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      // The schema below handles invalid JSON and invalid keys the same way.
    }
    const result = serviceAccountSchema.safeParse(value);
    if (result.success) return result.data;
    ctx.addIssue({ code: 'custom', message: 'Invalid Google Cloud service account JSON key' });
    return z.NEVER;
  }),
});

export interface BigQueryResults {
  jobComplete?: boolean;
  jobReference?: { projectId: string; jobId: string; location?: string };
  pageToken?: string;
  rows?: { f: { v: string | null }[] }[];
}

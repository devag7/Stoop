import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import type { Env } from './env.js';

/**
 * Object storage.
 *
 * The app creates its own bucket at boot. The alternative — a `mc` sidecar to
 * run one `mb` command — would be a fifth container, and the four-container
 * rule outranks the convenience. See docs/PROJECT.md §13.
 */

export function createStorageClient(env: Env): S3Client {
  return new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });
}

/**
 * Ensure the bucket exists, creating it if not.
 *
 * Idempotent, and tolerant of the race where two replicas boot together and
 * both try to create it — whichever loses sees the bucket already owned by the
 * winner, which is success, not failure.
 */
export async function ensureBucket(client: S3Client, bucket: string): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    return;
  } catch (error) {
    if (!isMissingBucket(error)) throw error;
  }

  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (isAlreadyOwned(error)) return;
    throw error;
  }
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const meta = (error as { $metadata?: { httpStatusCode?: number } }).$metadata;
  return meta?.httpStatusCode;
}

function nameOf(error: unknown): string {
  if (typeof error !== 'object' || error === null) return '';
  return (error as { name?: string }).name ?? '';
}

function isMissingBucket(error: unknown): boolean {
  const name = nameOf(error);
  return name === 'NotFound' || name === 'NoSuchBucket' || statusOf(error) === 404;
}

function isAlreadyOwned(error: unknown): boolean {
  const name = nameOf(error);
  return name === 'BucketAlreadyOwnedByYou' || name === 'BucketAlreadyExists';
}

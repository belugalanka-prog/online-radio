import "server-only";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const uploadLimit = 100 * 1024 * 1024;
let client: S3Client | null = null;

function r2Settings() {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET_NAME;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error("Cloudflare R2 is not configured. Add R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET_NAME in Vercel.");
  }
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

function getClient() {
  const { accountId, accessKeyId, secretAccessKey } = r2Settings();
  if (!client) client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });
  return client;
}

export async function createR2UploadUrl(key: string, contentType: string) {
  const { bucket } = r2Settings();
  const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType });
  return getSignedUrl(getClient(), command, { expiresIn: 600 });
}

export async function createR2ReadUrl(key: string) {
  const { bucket } = r2Settings();
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  return getSignedUrl(getClient(), command, { expiresIn: 3600 });
}

export async function deleteR2Audio(key: string) {
  const { bucket } = r2Settings();
  await getClient().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export function isAudioUploadAllowed(fileName: string, contentType: string, size: number) {
  const extensionOk = /\.(mp3|aac|wav|m4a|ogg|flac)$/i.test(fileName);
  return Number.isFinite(size) && size > 0 && size <= uploadLimit && (contentType.toLowerCase().startsWith("audio/") || extensionOk);
}

export function normalizedAudioContentType(contentType: string) {
  const value = contentType.toLowerCase().split(";")[0].trim();
  return value.startsWith("audio/") ? value : "audio/mpeg";
}

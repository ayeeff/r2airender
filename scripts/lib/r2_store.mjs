// Cloudflare R2 helpers for the R2-native v12 (iso3d_batch) pipeline.
// Tiles are streamed from R2 into RAM Buffers, processed in memory, and results
// are uploaded straight back to R2. No local disk persistence.
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
  HeadObjectCommand,
  DeleteObjectsCommand,
} from "@aws-sdk/client-s3";

export const DEFAULT_R2_BUCKET = "globe";

export function normalizePrefix(prefix) {
  let s = String(prefix || "").trim().replace(/^\/+/, "");
  if (s && !s.endsWith("/")) s += "/";
  return s;
}

export function stripR2Uri(uri) {
  const s = String(uri || "").trim();
  if (/^r2:\/\//i.test(s)) return s.replace(/^r2:\/\/[^/]+\//i, "");
  if (/^r2:/i.test(s)) return s.slice(3).replace(/^\/+/, "");
  return s;
}

export function r2Uri(bucket, key) {
  return `r2://${bucket}/${String(key || "").replace(/^\/+/, "")}`;
}

export function resolveR2Config(env = process.env) {
  const accountId = env.R2_ACCOUNT_ID || env.R2_DATALAKE_ACCOUNT_ID || env.CLOUDFLARE_ACCOUNT_ID || "";
  const accessKeyId = env.R2_ACCESS_KEY_ID || env.R2_DATALAKE_ACCESS_KEY_ID || env.Access_Key_ID || "";
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY || env.R2_DATALAKE_SECRET_ACCESS_KEY || env.Secret_Access_Key || "";
  const bucket = env.R2_BUCKET || DEFAULT_R2_BUCKET;
  const endpoint = env.R2_ENDPOINT || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");
  return { accountId, accessKeyId, secretAccessKey, bucket, endpoint };
}

function isNotFound(err) {
  return !!err && (err.name === "NoSuchKey" || err.name === "NotFound" || err?.$metadata?.httpStatusCode === 404);
}

export function createR2Store({ bucket, env = process.env, client: injectedClient } = {}) {
  const cfg = resolveR2Config(env);
  const bucketName = bucket || cfg.bucket || DEFAULT_R2_BUCKET;
  let client = injectedClient || null;
  if (!client) {
    if (!cfg.endpoint) throw new Error("R2 endpoint missing: set R2_ACCOUNT_ID / CLOUDFLARE_ACCOUNT_ID / R2_DATALAKE_ACCOUNT_ID or R2_ENDPOINT");
    if (!cfg.accessKeyId || !cfg.secretAccessKey) throw new Error("R2 credentials missing: set R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY (or R2_DATALAKE_ACCESS_KEY_ID + R2_DATALAKE_SECRET_ACCESS_KEY, or Access_Key_ID + Secret_Access_Key)");
    client = new S3Client({
      region: env.R2_REGION || "auto",
      endpoint: cfg.endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }
  return {
    bucket: bucketName,
    client,
    async listKeys(prefix = "") {
      const keys = [];
      let token;
      do {
        const res = await client.send(new ListObjectsV2Command({ Bucket: bucketName, Prefix: prefix, ContinuationToken: token }));
        for (const obj of res.Contents || []) if (obj.Key) keys.push(obj.Key);
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (token);
      keys.sort();
      return keys;
    },
    async getBuffer(key, { optional = false } = {}) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucketName, Key: key }));
        const bytes = await res.Body.transformToByteArray();
        return Buffer.from(bytes);
      } catch (err) {
        if (optional && isNotFound(err)) return null;
        throw err;
      }
    },
    async putBuffer(key, buf, contentType = "application/octet-stream") {
      const body = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      await client.send(new PutObjectCommand({ Bucket: bucketName, Key: key, Body: body, ContentType: contentType, ContentLength: body.length }));
      return r2Uri(bucketName, key);
    },
    async exists(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucketName, Key: key }));
        return true;
      } catch (err) {
        if (isNotFound(err)) return false;
        throw err;
      }
    },
    async deleteKeys(keys) {
      const list = (keys || []).filter(Boolean);
      for (let i = 0; i < list.length; i += 1000) {
        const chunk = list.slice(i, i + 1000);
        await client.send(new DeleteObjectsCommand({ Bucket: bucketName, Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true } }));
      }
    },
  };
}

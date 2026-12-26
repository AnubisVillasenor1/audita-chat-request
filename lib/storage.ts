import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

const bucket = 'song-audio'
const endpoint = process.env.AWS_ENDPOINT_URL_S3

const client = endpoint
  ? new S3Client({
      endpoint,
      region: process.env.AWS_REGION ?? 'us-east-1',
      forcePathStyle: true,
      credentials:
        process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
          ? {
              accessKeyId: process.env.AWS_ACCESS_KEY_ID,
              secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
            }
          : undefined,
    })
  : null

function assertPrivateKey(key: string, ownerId: string) {
  if (!key || key.startsWith('/') || key.includes('..') || !key.startsWith(`${ownerId}/`)) {
    throw new Error('Invalid private object key.')
  }
}

export async function storePrivateAudio(ownerId: string, key: string, body: Uint8Array, contentType: string) {
  assertPrivateKey(key, ownerId)
  if (!client) throw new Error('Neon object storage is not configured.')
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }))
}

export async function getPrivateAudio(ownerId: string, key: string, maxBytes = 25 * 1024 * 1024): Promise<Uint8Array> {
  assertPrivateKey(key, ownerId)
  if (!client) throw new Error('Neon object storage is not configured.')
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
  const declared = Number(object.ContentLength ?? 0)
  if (declared > maxBytes) throw new Error('Private audio exceeds the size limit.')
  const bytes = await object.Body?.transformToByteArray()
  if (!bytes) throw new Error('Private audio object is empty.')
  if (bytes.byteLength > maxBytes) throw new Error('Private audio exceeds the size limit.')
  return bytes
}

export async function signPrivateAudio(ownerId: string, key: string, expiresIn = 3600) {
  assertPrivateKey(key, ownerId)
  if (!client) throw new Error('Neon object storage is not configured.')
  return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
    expiresIn: Math.min(3600, Math.max(60, expiresIn)),
  })
}

export async function deletePrivateAudio(ownerId: string, key: string) {
  assertPrivateKey(key, ownerId)
  if (!client) throw new Error('Neon object storage is not configured.')
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
}

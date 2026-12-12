import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createVapidJwt,
  decodeBase64Url,
  encodeBase64Url,
  encryptWebPushPayload,
} from '../supabase/functions/mobile-push/webpush.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const toBuffer = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

test('createVapidJwt creates a valid ES256 token scoped to the push endpoint origin', async () => {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey)
  const rawPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey))

  const jwt = await createVapidJwt(
    'https://web.push.apple.com/QSomeSubscriptionPath',
    {
      publicKey: encodeBase64Url(rawPublic),
      privateKey: jwk.d!,
      subject: 'mailto:support@dayclose.example',
    },
    1_700_000_000,
  )

  const parts = jwt.split('.')
  assert.equal(parts.length, 3)
  const header = JSON.parse(decoder.decode(decodeBase64Url(parts[0])))
  const claims = JSON.parse(decoder.decode(decodeBase64Url(parts[1])))
  assert.deepEqual(header, { typ: 'JWT', alg: 'ES256' })
  assert.deepEqual(claims, {
    aud: 'https://web.push.apple.com',
    exp: 1_700_043_200,
    sub: 'mailto:support@dayclose.example',
  })

  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    keyPair.publicKey,
    toBuffer(decodeBase64Url(parts[2])),
    toBuffer(encoder.encode(`${parts[0]}.${parts[1]}`)),
  )
  assert.equal(valid, true)
})

test('encryptWebPushPayload encrypts RFC 8291 aes128gcm content that a subscriber decrypts cleanly', async () => {
  const subscriber = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )
  const uaPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', subscriber.publicKey))
  const authSecret = crypto.getRandomValues(new Uint8Array(16))

  const original = JSON.stringify({
    kind: 'chat',
    event: 'message:42',
    owner: '10000000-0000-0000-0000-000000000001',
    group: '20000000-0000-0000-0000-000000000002',
    push_id: '7',
    chat_access: '0'.repeat(64),
  })

  const packet = await encryptWebPushPayload(
    {
      endpoint: 'https://web.push.apple.com/test',
      keys: {
        p256dh: encodeBase64Url(uaPublicBytes),
        auth: encodeBase64Url(authSecret),
      },
    },
    original,
  )

  const salt = packet.subarray(0, 16)
  const rs = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getUint32(16, false)
  const idLen = packet[20]
  assert.equal(rs, 4096)
  assert.equal(idLen, 65)
  const asPublicBytes = packet.subarray(21, 21 + idLen)
  const ciphertext = packet.subarray(21 + idLen)

  const asPublicKey = await crypto.subtle.importKey(
    'raw',
    toBuffer(asPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: asPublicKey },
    subscriber.privateKey,
    256,
  )
  const info = new Uint8Array(14 + uaPublicBytes.length + asPublicBytes.length)
  info.set(encoder.encode('WebPush: info\0'), 0)
  info.set(uaPublicBytes, 14)
  info.set(asPublicBytes, 14 + uaPublicBytes.length)

  const ikmKey = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits'])
  const ikm = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: toBuffer(authSecret), info: toBuffer(info) },
    ikmKey,
    256,
  )
  const prkKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const cek = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: toBuffer(salt), info: toBuffer(encoder.encode('Content-Encoding: aes128gcm\0')) },
    prkKey,
    128,
  )
  const nonce = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: toBuffer(salt), info: toBuffer(encoder.encode('Content-Encoding: nonce\0')) },
    prkKey,
    96,
  )

  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt'])
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aesKey, toBuffer(ciphertext)))
  assert.equal(padded[padded.length - 1], 0x02)
  assert.equal(decoder.decode(padded.subarray(0, padded.length - 1)), original)
})

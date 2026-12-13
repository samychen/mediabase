import { Duplex } from 'node:stream'
import type net from 'node:net'
import type tls from 'node:tls'
import { afterEach, describe, expect, it } from 'vitest'
import {
  encodeFrame,
  encodeJsonFrame,
  FrameDecoder,
  FrameType,
  OpsGateway,
  verifyClientCertificate,
  verifyToken,
  type MuxStream,
  type OpsNodeSnapshot,
} from '../packages/host/ops-core/src/index.js'
import { OpsAgent } from '../packages/host/ops-agent/src/index.js'

function waitForEvent<T>(emitter: NodeJS.EventEmitter, event: string, timeoutMs = 5000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, onEvent)
      reject(new Error(`timed out waiting for event "${event}"`))
    }, timeoutMs)
    const onEvent = (value: T) => {
      clearTimeout(timer)
      resolve(value)
    }
    emitter.once(event, onEvent)
  })
}

/**
 * Create a bidirectional in-memory Duplex pair behaving like two connected TCP sockets.
 * Allows full end-to-end wire protocol, handshake, mux, and reconnect testing without binding OS ports.
 */
function createMemorySocketPair(): [net.Socket, net.Socket] {
  let peerA: Duplex
  let peerB: Duplex

  const makeEnd = (getOther: () => Duplex) => {
    const end = new Duplex({
      read() {
        // pushed directly by peer._write
      },
      write(chunk, _encoding, callback) {
        const other = getOther()
        if (!other.destroyed) {
          other.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        }
        callback()
      },
      final(callback) {
        const other = getOther()
        if (!other.destroyed) other.push(null)
        callback()
      },
      destroy(err, callback) {
        const other = getOther()
        if (!other.destroyed) {
          other.push(null)
          other.destroy()
        }
        callback(err)
      },
    })
    ;(end as unknown as { remoteAddress: string }).remoteAddress = '127.0.0.1'
    return end
  }

  peerA = makeEnd(() => peerB)
  peerB = makeEnd(() => peerA)
  return [peerA as unknown as net.Socket, peerB as unknown as net.Socket]
}

describe('ops-core protocol & auth', () => {
  it('decodes fragmented and coalesced binary frames cleanly', () => {
    const f1 = encodeJsonFrame(FrameType.PING, 0, { seq: 1, ts: 100 })
    const f2 = encodeFrame(FrameType.STREAM_DATA, 3, Buffer.from('hello-mux'))
    const combined = Buffer.concat([f1, f2])

    const decoder = new FrameDecoder()
    const out = []
    for (let i = 0; i < combined.length; i += 3) {
      out.push(...decoder.push(combined.subarray(i, i + 3)))
    }
    expect(out).toHaveLength(2)
    expect(out[0]?.type).toBe(FrameType.PING)
    expect(out[1]?.type).toBe(FrameType.STREAM_DATA)
    expect(out[1]?.streamId).toBe(3)
    expect(out[1]?.payload.toString('utf8')).toBe('hello-mux')
  })

  it('rejects invalid magic bytes and oversized payloads', () => {
    const badMagic = Buffer.from([0x00, 0x00, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(() => new FrameDecoder().push(badMagic)).toThrow(/invalid frame magic/)

    const huge = encodeFrame(FrameType.STREAM_DATA, 1, Buffer.alloc(64))
    expect(() => new FrameDecoder(16).push(huge)).toThrow(/exceeds max/)
  })

  it('verifies registration tokens in constant time', () => {
    expect(verifyToken('secret-token-1', ['secret-token-1', 'secret-token-2'])).toBe(true)
    expect(verifyToken('secret-token-2', ['secret-token-1', 'secret-token-2'])).toBe(true)
    expect(verifyToken('wrong-token', ['secret-token-1'])).toBe(false)
    expect(verifyToken('', ['secret-token-1'])).toBe(false)
    expect(verifyToken(undefined, ['secret-token-1'])).toBe(false)
  })

  it('verifies mTLS client certificates and optional SHA-256 fingerprint allowlist', () => {
    const fakeAuthorizedSocket = {
      authorized: true,
      getPeerCertificate: () => ({
        subject: { CN: 'agent-mtls-01' },
        fingerprint256: 'AA:BB:CC:DD',
      }),
    } as unknown as tls.TLSSocket

    expect(verifyClientCertificate(fakeAuthorizedSocket)).toEqual({
      authorized: true,
      subjectCn: 'agent-mtls-01',
      fingerprint256: 'AA:BB:CC:DD',
    })
    expect(verifyClientCertificate(fakeAuthorizedSocket, ['aa:bb:cc:dd']).authorized).toBe(true)
    expect(verifyClientCertificate(fakeAuthorizedSocket, ['11:22:33:44']).authorized).toBe(false)

    const fakeUnauthorizedSocket = {
      authorized: false,
      authorizationError: new Error('DEPTH_ZERO_SELF_SIGNED_CERT'),
      getPeerCertificate: () => ({}),
    } as unknown as tls.TLSSocket
    expect(verifyClientCertificate(fakeUnauthorizedSocket).authorized).toBe(false)
  })
})

describe('ops-core & ops-agent end-to-end multiplexed session', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!
      await fn()
    }
  })

  it('authenticates agent, tracks heartbeat RTT, multiplexes concurrent streams, and reconnects after disconnect', async () => {
    const gateway = new OpsGateway({
      tokens: ['dev-secret-token'],
      heartbeatIntervalMs: 5000,
      heartbeatTimeoutMs: 15000,
    })
    cleanups.push(() => gateway.stop())

    const agent = new OpsAgent({
      host: '127.0.0.1',
      port: 9443,
      nodeId: 'worker-linux-01',
      token: 'dev-secret-token',
      labels: { role: 'encoder', region: 'lab' },
      reconnectMinMs: 40,
      reconnectMaxMs: 200,
      connectTransport: async () => {
        const [clientEnd, serverEnd] = createMemorySocketPair()
        gateway.attachSocket(serverEnd, false)
        return clientEnd
      },
    })
    cleanups.push(() => agent.stop())

    // Register a multiplexed echo channel on the agent
    agent.registerChannelHandler('echo', (stream: MuxStream) => {
      stream.on('data', (chunk: Buffer) => {
        stream.send(Buffer.concat([Buffer.from('ack:'), chunk]))
      })
    })

    const connectedPromise = waitForEvent<OpsNodeSnapshot>(gateway, 'node-connected')
    agent.start()
    const snapshot = await connectedPromise

    expect(snapshot.nodeId).toBe('worker-linux-01')
    expect(snapshot.status).toBe('online')
    expect(snapshot.labels).toEqual({ role: 'encoder', region: 'lab' })
    expect(gateway.listNodes()).toHaveLength(1)

    // Active ping
    const rttMs = await gateway.pingNode('worker-linux-01')
    expect(rttMs).toBeGreaterThanOrEqual(0)

    // Two concurrent multiplexed streams over the same connection
    const s1 = gateway.openNodeStream('worker-linux-01', 'echo')
    const s2 = gateway.openNodeStream('worker-linux-01', 'echo')
    const r1 = waitForEvent<Buffer>(s1, 'data')
    const r2 = waitForEvent<Buffer>(s2, 'data')
    s1.send('stream-one')
    s2.send('stream-two')
    expect((await r1).toString('utf8')).toBe('ack:stream-one')
    expect((await r2).toString('utf8')).toBe('ack:stream-two')
    s1.close()
    s2.close()

    // Backoff calculation check
    expect(agent.computeBackoffMs(0, 0)).toBe(40)
    expect(agent.computeBackoffMs(1, 0)).toBe(80)
    expect(agent.computeBackoffMs(10, 0)).toBe(200)

    // Administrative disconnect triggers automatic agent reconnect
    const reconnected = waitForEvent<OpsNodeSnapshot>(gateway, 'node-connected')
    expect(gateway.disconnectNode('worker-linux-01')).toBe(true)
    const afterReconnect = await reconnected
    expect(afterReconnect.nodeId).toBe('worker-linux-01')
    expect(afterReconnect.sessionId).not.toBe(snapshot.sessionId)
  })

  it('rejects agents with invalid registration tokens', async () => {
    const gateway = new OpsGateway({
      tokens: ['expected-token'],
    })
    cleanups.push(() => gateway.stop())

    const badAgent = new OpsAgent({
      host: '127.0.0.1',
      port: 9443,
      nodeId: 'rogue-node',
      token: 'wrong-token',
      connectTransport: async () => {
        const [clientEnd, serverEnd] = createMemorySocketPair()
        gateway.attachSocket(serverEnd, false)
        return clientEnd
      },
    })
    cleanups.push(() => badAgent.stop())

    const authErrPromise = waitForEvent<Error>(badAgent, 'auth-error')
    badAgent.start()
    const err = await authErrPromise
    expect(err.message).toMatch(/INVALID_TOKEN/)
    expect(gateway.listNodes()).toHaveLength(0)
  })
})

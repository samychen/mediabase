// @mediabase/ops-agent — allowlist-guarded TCP port forwarding over MuxStream.

import net from 'node:net'
import type { Duplex } from 'node:stream'
import type { MuxStream } from '../../ops-core/src/protocol.js'
import { PortForwardPolicy, type PortForwardPolicyOptions } from '../../ops-core/src/security.js'

export interface PortForwardHandlerOptions {
  policy?: PortForwardPolicy | PortForwardPolicyOptions
  /** Optional custom dialer (useful for unit tests or Unix socket targets). */
  dialTarget?: (host: string, port: number) => Promise<Duplex>
}

function defaultDial(host: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port }, () => {
      socket.off('error', onErr)
      resolve(socket)
    })
    const onErr = (err: Error) => {
      socket.destroy()
      reject(err)
    }
    socket.once('error', onErr)
  })
}

/**
 * Create a MuxStream channel handler for the `'portfwd'` channel.
 * Validates `{ targetHost, targetPort }` against PortForwardPolicy before dialing.
 */
export function createPortForwardChannelHandler(
  options: PortForwardHandlerOptions = {},
): (stream: MuxStream) => void {
  const policy =
    options.policy instanceof PortForwardPolicy ? options.policy : new PortForwardPolicy(options.policy)
  const dial = options.dialTarget ?? defaultDial

  return (stream: MuxStream) => {
    const targetHost = typeof stream.metadata['targetHost'] === 'string' ? stream.metadata['targetHost'] : ''
    const targetPort = typeof stream.metadata['targetPort'] === 'number' ? stream.metadata['targetPort'] : 0

    const verdict = policy.evaluate(targetHost, targetPort)
    if (!verdict.allowed) {
      try {
        stream.sendJson({ type: 'portfwd-denied', reason: verdict.reason ?? 'port forward denied' })
      } catch {
        // ignore
      }
      stream.close()
      return
    }

    const pendingChunks: Buffer[] = []
    let targetSocket: Duplex | null = null
    let closed = false

    const onStreamData = (chunk: Buffer) => {
      if (closed) return
      if (targetSocket) {
        targetSocket.write(chunk)
      } else {
        pendingChunks.push(chunk)
      }
    }
    stream.on('data', onStreamData)

    stream.once('close', () => {
      closed = true
      if (targetSocket && !targetSocket.destroyed) {
        targetSocket.end()
        targetSocket.destroy()
      }
    })

    void dial(targetHost, targetPort)
      .then((sock) => {
        if (closed || stream.isClosed) {
          sock.destroy()
          return
        }
        targetSocket = sock
        for (const buf of pendingChunks) {
          sock.write(buf)
        }
        pendingChunks.length = 0

        sock.on('data', (chunk: Buffer) => {
          if (!stream.isClosed) {
            try {
              stream.send(chunk)
            } catch {
              sock.destroy()
            }
          }
        })
        sock.once('error', () => {
          if (!stream.isClosed) stream.close()
        })
        sock.once('close', () => {
          if (!stream.isClosed) stream.close()
        })
      })
      .catch((err) => {
        if (!stream.isClosed) {
          try {
            stream.sendJson({
              type: 'portfwd-error',
              message: err instanceof Error ? err.message : String(err),
            })
          } catch {
            // ignore
          }
          stream.close()
        }
      })
  }
}

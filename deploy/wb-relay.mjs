// deploy/wb-relay.mjs — one TCP hop that makes the HOST-side WorkBuddy gateway
// reachable from the compose containers. magpie-gui-bin binds 127.0.0.1:3425
// (loopback only), so no docker network path can reach it; a relay bound on all
// interfaces forwards to the loopback address. No secrets: the gateway handles
// upstream credentials itself (a plaintext HTTP proxy hop on a trusted LAN).
import net from 'node:net'

const LISTEN = Number(process.env.WB_RELAY_PORT ?? 34250)
const TARGET_HOST = process.env.WB_RELAY_TARGET_HOST ?? '127.0.0.1'
const TARGET_PORT = Number(process.env.WB_RELAY_TARGET_PORT ?? 3425)

const server = net.createServer((socket) => {
  const upstream = net.connect(TARGET_PORT, TARGET_HOST)
  socket.pipe(upstream).pipe(socket)
  const bye = () => { socket.destroy(); upstream.destroy() }
  socket.on('error', bye); upstream.on('error', bye)
  socket.setTimeout(600_000, bye)   // long idle budget: chat completions stream slowly
  upstream.setTimeout(600_000, bye)
})
server.listen(LISTEN, '0.0.0.0', () => {
  console.log(`[wb-relay] 0.0.0.0:${LISTEN} -> ${TARGET_HOST}:${TARGET_PORT}`)
})

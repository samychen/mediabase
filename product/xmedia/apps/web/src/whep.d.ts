export interface WhepOptions {
  audio?: boolean
  signal?: AbortSignal
}

export interface WhepSession {
  pc: RTCPeerConnection
  location: string | null
  close: () => Promise<void>
}

export function startWhep(
  url: string,
  video: HTMLVideoElement,
  options?: WhepOptions,
): Promise<WhepSession>

export function nativeHlsSupported(): boolean

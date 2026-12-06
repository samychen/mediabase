declare module 'mp4box' {
  export interface MP4BoxTrack {
    id: number
    codec: string
    type?: string
    name?: string
    timescale?: number
    duration?: number
    nb_samples?: number
    video?: { width: number; height: number }
    audio?: { sample_rate: number; channel_count: number; sample_size: number }
  }

  export interface MP4BoxInfo {
    mime?: string
    hasMoov: boolean
    isFragmented: boolean
    tracks: MP4BoxTrack[]
    videoTracks: MP4BoxTrack[]
    audioTracks: MP4BoxTrack[]
  }

  export type MP4BoxArrayBuffer = ArrayBuffer & { fileStart: number }

  export interface MP4BoxFile {
    onReady: ((info: MP4BoxInfo) => void) | null
    onError: ((e: string) => void) | null
    appendBuffer(data: MP4BoxArrayBuffer): number
    flush(): void
  }

  export function createFile(keepMdatData?: boolean): MP4BoxFile

  const MP4Box: {
    createFile: typeof createFile
  }
  export default MP4Box
}

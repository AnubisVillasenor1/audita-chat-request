/** Contrato interno común de generación musical. */
export type MusicProviderId = 'huggingface' | 'replicate' | 'fal' | 'local' | 'suno' | 'sonic'
export type MusicTaskStatus = 'queued' | 'processing' | 'completed' | 'failed'
export interface GenerateMusicRequest {
  prompt: string
  lyrics?: string
  customMode?: boolean
  instrumental?: boolean
  duration?: number
  callbackUrl?: string
  title?: string
  genre?: string
  ownerId?: string
}
export interface MusicTask {
  taskId: string
  status: MusicTaskStatus
  provider: MusicProviderId
  model?: string
  audioUrl?: string
  error?: string
  createdAt: string
  updatedAt: string
  metadata?: Record<string, unknown>
}
export interface ProviderGenerateResult {
  taskId: string
  provider: MusicProviderId
  model?: string
  audioUrl?: string
  storagePath?: string
  status?: MusicTaskStatus
}
export interface MusicProvider {
  id: MusicProviderId
  generate(request: GenerateMusicRequest): Promise<ProviderGenerateResult>
}

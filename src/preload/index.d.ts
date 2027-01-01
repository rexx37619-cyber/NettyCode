import type { NettyApi } from '@shared/types'

declare global {
  interface Window {
    netty: NettyApi
  }
}

export {}

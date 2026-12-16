import type { FacetApi } from './index'

declare global {
  interface Window {
    facet: FacetApi
  }
}

export {}

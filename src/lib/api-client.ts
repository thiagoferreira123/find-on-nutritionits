import type {
  CatalogListFilters,
  CatalogListResponse,
  CatalogProfile,
  CatalogQuestionsResponse,
  CreateLeadInput,
  CreateMetricInput,
  CreateQuestionInput,
  CreateReviewInput,
  CreatedResponse,
  ReviewLinkProfile,
} from './types'

const PUBLIC_ERROR = 'Não foi possível carregar os dados agora.'
const PUBLIC_LIST_TTL_MS = 90_000
const PUBLIC_PROFILE_TTL_MS = 30_000
const PUBLIC_PROFILE_CACHE_LIMIT = 256
type CatalogRequest = Omit<RequestInit, 'headers'> & { headers?: Record<string, string> }

export class CatalogApiError extends Error {
  constructor(public readonly status: number, message = PUBLIC_ERROR) {
    super(message)
    this.name = 'CatalogApiError'
  }
}

export class CatalogApi {
  private readonly baseUrl: string
  private publicList?: { response: CatalogListResponse; expiresAt: number }
  private publicListLoad?: Promise<CatalogListResponse>
  private readonly publicProfiles = new Map<string, { promise: Promise<CatalogProfile>; expiresAt: number }>()

  constructor(baseUrl = process.env.API_BASE_URL ?? 'https://api.dietsystem.com.br/api') {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
  }

  async list(filters: CatalogListFilters): Promise<CatalogListResponse> {
    try {
      return await this.listRequest(filters)
    } catch (error) {
      if (!(error instanceof CatalogApiError) || error.status !== 400 || filters.page === undefined) throw error
      return this.listLegacyPage(filters)
    }
  }

  async listAll(seed?: string): Promise<CatalogListResponse> {
    if (seed !== undefined) return this.loadCompleteList(seed)
    if (this.publicList && this.publicList.expiresAt > Date.now()) return this.publicList.response

    // One complete scan consumes most of the public API's per-minute limit.
    this.publicListLoad ??= this.loadCompleteList().then((response) => {
      this.publicList = { response, expiresAt: Date.now() + PUBLIC_LIST_TTL_MS }
      return response
    }).finally(() => {
      this.publicListLoad = undefined
    })

    return this.publicListLoad
  }

  private async loadCompleteList(seed?: string): Promise<CatalogListResponse> {
    const items: CatalogListResponse['items'] = []
    const seenIds = new Set<string>()
    const seenCursors = new Set<string>()
    let cursor: string | undefined
    let stableSeed = seed

    for (let requestCount = 0; requestCount < 100; requestCount += 1) {
      const response = await this.listRequest({ seed: stableSeed, cursor })
      stableSeed = response.seed

      for (const item of response.items) {
        const key = `${item.id}:${item.slug}`
        if (!seenIds.has(key)) {
          seenIds.add(key)
          items.push(item)
        }
      }

      if (!response.nextCursor) {
        return { items, seed: stableSeed, nextCursor: null }
      }
      if (seenCursors.has(response.nextCursor)) throw new CatalogApiError(503)

      seenCursors.add(response.nextCursor)
      cursor = response.nextCursor
    }

    throw new CatalogApiError(503)
  }

  private listRequest(filters: CatalogListFilters): Promise<CatalogListResponse> {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    return this.request(`/public/nutritionists?${params.toString()}`)
  }

  private async listLegacyPage(filters: CatalogListFilters): Promise<CatalogListResponse> {
    const { page = 1, ...legacyFilters } = filters
    if (legacyFilters.cursor) return this.listRequest(legacyFilters)

    let cursor: string | undefined
    let previousSeed = legacyFilters.seed ?? ''
    for (let current = 1; current <= page; current += 1) {
      const response = await this.listRequest({ ...legacyFilters, cursor })
      previousSeed = response.seed
      if (current === page) return response
      cursor = response.nextCursor ?? undefined
      if (!cursor) return { items: [], seed: previousSeed, nextCursor: null }
    }
    return { items: [], seed: previousSeed, nextCursor: null }
  }

  profile(slug: string): Promise<CatalogProfile> {
    const cached = this.publicProfiles.get(slug)
    if (cached && cached.expiresAt > Date.now()) return cached.promise
    this.publicProfiles.delete(slug)

    const entry = {
      expiresAt: Infinity,
      promise: this.request<CatalogProfile>(`/public/nutritionists/${encodeURIComponent(slug)}`)
        .then((profile) => {
          entry.expiresAt = Date.now() + PUBLIC_PROFILE_TTL_MS
          return profile
        })
        .catch((error: unknown) => {
          if (this.publicProfiles.get(slug) === entry) this.publicProfiles.delete(slug)
          throw error
        }),
    }
    this.publicProfiles.set(slug, entry)

    if (this.publicProfiles.size > PUBLIC_PROFILE_CACHE_LIMIT) {
      const oldest = this.publicProfiles.keys().next().value
      if (oldest !== undefined) this.publicProfiles.delete(oldest)
    }
    return entry.promise
  }

  async listPublicProfilePaths(): Promise<Set<string>> {
    const response = await this.requestResponse('/public/nutritionists/sitemap.xml', {
      headers: { Accept: 'application/xml' },
    })
    const sitemap = await response.text()
    const profiles = sitemap.matchAll(/<loc>https?:\/\/[^/\s<>]+(\/nutricionistas\/[^/?#<>\s]+)<\/loc>/g)
    const paths = new Set<string>()
    for (const [, path] of profiles) {
      if (path) paths.add(path)
    }
    return paths
  }

  questions(page: number, search?: string): Promise<CatalogQuestionsResponse> {
    const params = new URLSearchParams({ page: String(page) })
    if (search) params.set('search', search)
    return this.request(`/public/questions?${params.toString()}`)
  }

  reviewLink(token: string): Promise<ReviewLinkProfile> {
    return this.request(`/public/review-links/${encodeURIComponent(token)}`)
  }

  createLead(input: CreateLeadInput, captchaToken?: string): Promise<CreatedResponse> {
    return this.request('/public/leads', { method: 'POST', body: JSON.stringify(input) }, captchaToken)
  }

  createQuestion(input: CreateQuestionInput, captchaToken?: string): Promise<CreatedResponse> {
    return this.request('/public/questions', { method: 'POST', body: JSON.stringify(input) }, captchaToken)
  }

  createReview(token: string, input: CreateReviewInput, captchaToken?: string): Promise<CreatedResponse> {
    return this.request(`/public/reviews/${encodeURIComponent(token)}`, { method: 'POST', body: JSON.stringify(input) }, captchaToken)
  }

  createMetric(input: CreateMetricInput): Promise<CreatedResponse> {
    return this.request('/public/metrics', { method: 'POST', body: JSON.stringify(input) })
  }

  private async request<T>(path: string, init: CatalogRequest = {}, captchaToken?: string): Promise<T> {
    const response = await this.requestResponse(path, init, captchaToken)
    return response.json() as Promise<T>
  }

  private async requestResponse(
    path: string,
    init: CatalogRequest = {},
    captchaToken?: string,
  ): Promise<Response> {
    const headers: Record<string, string> = { Accept: 'application/json', ...init.headers }
    if (init.body) headers['Content-Type'] = 'application/json'
    if (captchaToken) headers['x-captcha-token'] = captchaToken
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        signal: AbortSignal.timeout(8_000),
      })
    } catch {
      throw new CatalogApiError(503)
    }
    if (!response.ok) throw new CatalogApiError(response.status)
    return response
  }
}

export const catalogApi = new CatalogApi()

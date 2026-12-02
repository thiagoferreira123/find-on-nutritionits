import { afterEach, describe, expect, it, vi } from 'vitest'
import { CatalogApi, CatalogApiError } from './api-client'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('CatalogApi', () => {
  it('codifica apenas filtros definidos ao listar profissionais', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [], seed: 's', nextCursor: null }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const api = new CatalogApi('https://api.example.com/api')
    await api.list({ city: 'Cuiabá', state: 'MT', online: true, page: 2 })

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/public/nutritionists?city=Cuiab%C3%A1&state=MT&online=true&page=2',
      expect.objectContaining({ headers: expect.objectContaining({ Accept: 'application/json' }) }),
    )
  })

  it('aplica timeout e não vaza o detalhe interno em erro público', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('segredo interno', { status: 500 })))
    const api = new CatalogApi('https://api.example.com/api')

    await expect(api.profile('ana')).rejects.toEqual(expect.objectContaining({ status: 500, message: 'Não foi possível carregar os dados agora.' }))
  })

  it('distingue perfil inexistente por status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 404 })))
    const api = new CatalogApi('https://api.example.com/api')

    await expect(api.profile('inexistente')).rejects.toBeInstanceOf(CatalogApiError)
    await expect(api.profile('inexistente')).rejects.toMatchObject({ status: 404 })
  })

  it('encaminha CAPTCHA somente ao backend e nunca o persiste na URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: '1' }), { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new CatalogApi('https://api.example.com/api')

    await api.createLead({ catalogProfileId: 1, name: 'Ana', email: 'a@b.com', phone: '65999990000', objective: 'Consulta' }, 'captcha-secret')

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/public/leads',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'x-captcha-token': 'captcha-secret' }),
      }),
    )
  })

  it('mantém paginação compatível enquanto a API antiga ainda rejeita page', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: '1' }], seed: 's', nextCursor: 'cursor-1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: '2' }], seed: 's', nextCursor: null }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new CatalogApi('https://api.example.com/api')

    const page = await api.list({ seed: 's', page: 2 })

    expect(page.items).toEqual([{ id: '2' }])
    expect(fetchMock).toHaveBeenLastCalledWith(
      'https://api.example.com/api/public/nutritionists?seed=s&cursor=cursor-1',
      expect.any(Object),
    )
  })

  it('carrega o catálogo completo sem enviar filtros de interface à API', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: '1', slug: 'ana' }], seed: 's', nextCursor: 'cursor-1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: '2', slug: 'bia' }], seed: 's', nextCursor: null }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new CatalogApi('https://api.example.com/api')

    const catalog = await api.listAll('s')

    expect(catalog.items).toEqual([{ id: '1', slug: 'ana' }, { id: '2', slug: 'bia' }])
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://api.example.com/api/public/nutritionists?seed=s', expect.any(Object))
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://api.example.com/api/public/nutritionists?seed=s&cursor=cursor-1', expect.any(Object))
  })

  it('compartilha a listagem sem seed entre chamadas simultâneas e atualiza após 90 segundos', async () => {
    const original = { items: [{ id: '1', slug: 'ana' }, { id: '2', slug: 'bia' }], seed: 'initial', nextCursor: null }
    const updated = { items: [{ id: '3', slug: 'caio' }], seed: 'updated', nextCursor: null }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...original, items: original.items.slice(0, 1), nextCursor: 'second' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...original, items: original.items.slice(1) })))
      .mockResolvedValueOnce(new Response(JSON.stringify(updated)))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const api = new CatalogApi('https://api.example.com/api')

    await expect(Promise.all([api.listAll(), api.listAll()])).resolves.toEqual([original, original])
    expect(fetchMock).toHaveBeenCalledTimes(2)

    vi.mocked(Date.now).mockReturnValue(189_999)
    await expect(api.listAll()).resolves.toEqual(original)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    vi.mocked(Date.now).mockReturnValue(190_000)
    await expect(api.listAll()).resolves.toEqual(updated)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('descarta uma leitura parcial com erro e permite uma nova tentativa', async () => {
    const complete = { items: [{ id: '2', slug: 'bia' }], seed: 'retry', nextCursor: null }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: '1', slug: 'ana' }], seed: 'partial', nextCursor: 'second' })))
      .mockResolvedValueOnce(new Response('{}', { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(complete)))
    vi.stubGlobal('fetch', fetchMock)
    const api = new CatalogApi('https://api.example.com/api')

    await expect(api.listAll()).rejects.toMatchObject({ status: 429 })
    await expect(api.listAll()).resolves.toEqual(complete)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock).toHaveBeenLastCalledWith('https://api.example.com/api/public/nutritionists?', expect.any(Object))
  })

  it('shares simultaneous profile requests and refreshes the public data after 30 seconds', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ displayName: 'Ana' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ displayName: 'Ana Souza' })))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const api = new CatalogApi('https://api.example.com/api')

    await expect(Promise.all([api.profile('ana'), api.profile('ana')])).resolves.toEqual([
      { displayName: 'Ana' }, { displayName: 'Ana' },
    ])
    vi.mocked(Date.now).mockReturnValue(129_999)
    await expect(api.profile('ana')).resolves.toEqual({ displayName: 'Ana' })
    expect(fetchMock).toHaveBeenCalledOnce()

    vi.mocked(Date.now).mockReturnValue(130_000)
    await expect(api.profile('ana')).resolves.toEqual({ displayName: 'Ana Souza' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('retries profile reads after a transient error', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ displayName: 'Ana' })))
    vi.stubGlobal('fetch', fetchMock)
    const api = new CatalogApi('https://api.example.com/api')

    await expect(api.profile('ana')).rejects.toMatchObject({ status: 503 })
    await expect(api.profile('ana')).resolves.toEqual({ displayName: 'Ana' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('encodes title search with the questions page', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: [], nextPage: null }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new CatalogApi('https://api.example.com/api')

    await api.questions(2, 'Vitamin D & calcium')

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/public/questions?page=2&search=Vitamin+D+%26+calcium',
      expect.any(Object),
    )
  })

  it('returns only encoded paths of public profiles listed in the API sitemap', async () => {
    const sitemap = `<urlset>
      <url><loc>https://dietsystem.com.br/nutricionistas</loc></url>
      <url><loc>https://dietsystem.com.br/nutricionistas/cuiaba/mt</loc></url>
      <url><loc>https://dietsystem.com.br/nutricionistas/ana-souza</loc></url>
      <url><loc>https://dietsystem.com.br/nutricionistas/bia-%C3%A1vila</loc></url>
    </urlset>`
    const fetchMock = vi.fn().mockResolvedValue(new Response(sitemap, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const api = new CatalogApi('https://api.example.com/api')

    await expect(api.listPublicProfilePaths()).resolves.toEqual(new Set([
      '/nutricionistas/ana-souza',
      '/nutricionistas/bia-%C3%A1vila',
    ]))
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/api/public/nutritionists/sitemap.xml',
      expect.objectContaining({ headers: { Accept: 'application/xml' } }),
    )
  })
})

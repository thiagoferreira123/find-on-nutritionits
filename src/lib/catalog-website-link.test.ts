import { describe, expect, it } from 'vitest'
import { catalogWebsiteLink } from './catalog-website-link'

describe('links publicados no perfil', () => {
  it.each(['app', 'my'])('identifica o acesso de pacientes no host %s', (host) => {
    const href = `https://${host}.dietsystem.com.br/p/ana-souza/?utm_source=perfil`

    expect(catalogWebsiteLink(href)).toEqual({
      href,
      label: 'Área do paciente',
      rel: 'noreferrer nofollow',
      isPatientPortal: true,
    })
  })

  it('publica o acesso geral sem a chave de autenticação individual', () => {
    const link = catalogWebsiteLink('https://my.dietsystem.com.br/p/ana-souza?k=chave-exemplo&utm_source=perfil')

    expect(link?.href).toBe('https://my.dietsystem.com.br/p/ana-souza?utm_source=perfil')
  })

  it.each([
    'https://my.dietsystem.com.br/agendar/ana-souza',
    'https://app.dietsystem.com.br.exemplo.com/p/ana-souza',
    'https://exemplo.com/p/ana-souza',
  ])('mantém sites e agendas públicas como links normais para %s', (href) => {
    expect(catalogWebsiteLink(href)).toEqual({ href, label: 'Site', rel: 'noreferrer', isPatientPortal: false })
  })

  it('não exibe um link sem endereço', () => {
    expect(catalogWebsiteLink(null)).toBeNull()
  })
})

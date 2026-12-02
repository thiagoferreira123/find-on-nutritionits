import { safeExternalUrl } from './catalog'

const patientPortalHosts = new Set(['app.dietsystem.com.br', 'my.dietsystem.com.br'])

export function catalogWebsiteLink(value: string | null | undefined) {
  const href = safeExternalUrl(value)
  if (!href) return null

  const url = new URL(href)
  const isPatientPortal = patientPortalHosts.has(url.host) && /^\/p\/[^/]+\/?$/.test(url.pathname)

  if (isPatientPortal) {
    // A shortcut copied from the dashboard can contain an individual access key.
    if (url.searchParams.has('k')) url.searchParams.delete('k')
    return { href: url.href, label: 'Área do paciente', rel: 'noreferrer nofollow', isPatientPortal }
  }

  return { href, label: 'Site', rel: 'noreferrer', isPatientPortal }
}

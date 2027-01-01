import { PartialBikeTagConfiguration } from './types'
import { BikeTagClient } from '../client'
import { AUTHORIZE_ENDPOINT } from './endpoints'
import { getApiUrl } from '../biketag/helpers'

// Helper to decode payload and check exp:
const decodeJwtPayload = (token: string): any => {
  const parts = token.split('.')
  if (parts.length !== 3) return null

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const payload = JSON.parse(
      typeof window !== 'undefined'
        ? atob(base64)
        : Buffer.from(base64, 'base64').toString('utf-8')
    )
    return payload
  } catch {
    return null
  }
}

// These are cache consistency checks. Only the server can verify the JWT.
export const isUsableToken = (token: string, playerId?: string): boolean => {
  const payload = decodeJwtPayload(token)
  return (
    typeof payload?.exp === 'number' &&
    payload.exp > Math.floor(Date.now() / 1000) &&
    (playerId === undefined || payload.p_id === playerId)
  )
}

export async function getAuthorizationHeader(
  client: BikeTagClient
): Promise<string> {
  const config = client.config()
  const token = config.biketag?.clientToken
  const clientKey = config.biketag?.clientKey

  if (token && isUsableToken(token, config.biketag?.clientPlayerId)) {
    return `JWT ${token}`
  }

  if (clientKey) {
    const jwt = await retrieveBiketagJwt(client, clientKey)
    return `JWT ${jwt}`
  }

  throw new Error('Unable to determine appropriate authorization header')
}

// Internal helper to run the biketag auth flow:
export const retrieveBiketagJwt = async (
  client: BikeTagClient,
  clientAssertionOverride?: string,
  clientPlayerId?: string
): Promise<string> => {
  if (clientPlayerId !== undefined) {
    if (!clientPlayerId.trim()) throw new Error('Missing BikeTag player ID')
    client.config({ biketag: { clientPlayerId } })
  }
  const config = client.config()
  const playerId = config.biketag?.clientPlayerId

  const rawHost =
    typeof window !== 'undefined'
      ? window.location.hostname
      : config.biketag?.host || 'localhost'

  const baseHost = rawHost
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')

  const stripFirstSubdomain = (host: string) => {
    const parts = host.split('.')
    return parts.length > 2 ? parts.slice(1).join('.') : host
  }

  const origin = stripFirstSubdomain(baseHost)

  const clientAssertion = clientAssertionOverride || config.biketag?.clientKey
  const previousToken = config.biketag?.clientToken

  const authorizePayload = {
    p_id: playerId,
    client_id: origin,
    client_assertion: clientAssertion,
    grant_type: 'biketag_origin_assertion',
  }

  const response = await client.plainRequest({
    url: getApiUrl(config.biketag?.host, AUTHORIZE_ENDPOINT),
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    data: authorizePayload,
  })

  if (!response.data) {
    throw new Error('Failed to retrieve biketag JWT')
  }

  const clientToken = response.data
  const current = client.config().biketag
  if (current?.clientPlayerId !== playerId) {
    throw new Error('BikeTag player changed during authorization')
  }
  if (playerId !== undefined && !isUsableToken(clientToken, playerId)) {
    throw new Error('BikeTag credential does not match the active player')
  }

  if (clientPlayerId !== undefined || current?.clientToken === previousToken) {
    client.config({ biketag: { clientToken } })
  }

  return clientToken
}

/** Explicit player requests force renewal. A matching token may also need renewal. */
export async function getClaims(
  client: BikeTagClient,
  authorization?: string
): Promise<PartialBikeTagConfiguration | Record<string, never>> {
  const config = client.config()
  const token = config.biketag?.clientToken
  const clientKey = config.biketag?.clientKey

  if (!authorization) {
    return {} // 🔒 No auth provided = reject.
  }

  const getValidToken = async (
    p_id?: string,
    forceNew = false
  ): Promise<string | null> => {
    if (
      !forceNew &&
      token &&
      isUsableToken(token, config.biketag?.clientPlayerId)
    ) {
      return token
    } else if (clientKey) {
      return await retrieveBiketagJwt(client, clientKey, p_id)
    }
    return null
  }

  if (authorization.startsWith('player-id ')) {
    const playerId = authorization.replace('player-id ', '')
    const validToken = await getValidToken(playerId, true)
    return validToken ? { biketag: { clientToken: validToken } } : {}
  }

  if (token === authorization) {
    const validToken = await getValidToken()
    return validToken ? { biketag: { clientToken: validToken } } : {}
  }

  if (config.aws?.secretAccessKey == authorization) {
    return {
      aws: config.aws,
    }
  }

  if (config.imgur?.refreshToken === authorization) {
    return {
      imgur: config.imgur,
    }
  }

  if (config.sanity?.token === authorization) {
    return {
      sanity: config.sanity,
    }
  }

  return {}
}

import { BikeTagClient } from '../client'
import { isUsableToken } from '../common/auth'
import { TOKEN_ENDPOINT } from '../common/endpoints'
import { AvailableApis, HttpStatusCode } from '../common/enums'
import { fetchSignedUrlPayload } from '../common/payloads'
import { getApiUrl } from './helpers'
import { BikeTagApiResponse } from '../common/types'

export async function fetchSignedUrl(
  client: BikeTagClient,
  payload: fetchSignedUrlPayload
): Promise<BikeTagApiResponse<string>> {
  let data,
    error,
    success = false

  const { clientPlayerId, clientToken } = client.config().biketag ?? {}
  if (!payload.key) {
    error = 'Missing key for signed URL request'
  } else if (
    !payload.p_id?.trim() ||
    (clientPlayerId !== undefined
      ? clientPlayerId !== payload.p_id
      : !clientToken || !isUsableToken(clientToken, payload.p_id))
  ) {
    error = 'Missing or mismatched BikeTag player credentials'
  } else {
    const opts = {
      url: getApiUrl(payload.host, TOKEN_ENDPOINT, payload.game),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: payload,
    }

    const response = await client.request(opts)

    if (response.status !== 200 || !response.data) {
      error = `Failed to fetch signed URL for key: ${payload.key}`
    } else {
      success = true
      data = response.data
    }
  }

  return {
    data,
    success,
    error,
    source: AvailableApis[AvailableApis.biketag],
    status: success ? HttpStatusCode.Ok : HttpStatusCode.BadRequest,
  }
}

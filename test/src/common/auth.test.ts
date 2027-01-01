import { describe, expect, test, vi } from 'vitest'
import { fetchSignedUrl } from '../../../src/biketag/fetchSignedUrl'
import { BikeTagClient } from '../../../src/client'
import { getAuthorizationHeader } from '../../../src/common/auth'

function token(p_id?: string, exp = Math.floor(Date.now() / 1000) + 600) {
  return `header.${Buffer.from(JSON.stringify({ p_id, exp })).toString('base64url')}.signature`
}

function setup(clientToken?: string) {
  const client = new BikeTagClient({
    game: 'test',
    clientKey: 'test-key',
    clientToken,
  })
  const authorize = vi.spyOn(client, 'plainRequest').mockImplementation(
    async ({ data }) =>
      ({
        data: token(data.p_id),
      }) as any
  )
  return { client, authorize }
}

describe('BikeTag credential renewal', () => {
  test('renews an expired player token once and reuses the result', async () => {
    const id = 'oauth2|discord|123'
    const { client, authorize } = setup()
    await client.fetchCredentials('player-id ' + id)
    client.config({ biketag: { clientToken: token('old', 1) } })
    authorize.mockClear()
    await getAuthorizationHeader(client)
    expect(authorize.mock.calls[0][0].data.p_id).toBe(id)
    expect(await getAuthorizationHeader(client)).toBe(
      `JWT ${client.config().biketag.clientToken}`
    )
    expect(authorize).toHaveBeenCalledTimes(1)
  })

  test('an expired token alone cannot supply a player for renewal', async () => {
    const expired = token('device-id', 1)
    const { client, authorize } = setup(expired)
    await client.fetchCredentials(expired)
    expect(authorize.mock.calls[0][0].data.p_id).toBeUndefined()
  })

  test('an explicit player replaces the previous identity', async () => {
    const { client, authorize } = setup(token('previous'))
    await client.fetchCredentials('player-id next')
    expect(authorize.mock.calls[0][0].data.p_id).toBe('next')
  })

  test('a late anonymous renewal cannot overwrite a player login', async () => {
    const { client, authorize } = setup(token(undefined, 1))
    let finish!: () => void
    authorize.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ data: token() } as any)
        })
    )
    const pending = getAuthorizationHeader(client)
    expect(authorize.mock.calls[0][0].data.p_id).toBeUndefined()
    const login = await client.fetchCredentials('player-id current')
    finish()
    await expect(pending).rejects.toThrow('player changed')
    expect(client.config().biketag.clientToken).toBe(login.biketag?.clientToken)
  })

  test.each([undefined, 'other'])(
    'replaces an unexpired JWT for %s on a copied upload client',
    async (id) => {
      const { client } = setup()
      await client.fetchCredentials('player-id device-id')
      client.config({ biketag: { clientToken: token(id) } })
      const upload = new BikeTagClient(client.config())
      const authorize = vi
        .spyOn(upload, 'plainRequest')
        .mockResolvedValue({ data: token('device-id') } as any)
      await getAuthorizationHeader(upload)
      expect(authorize.mock.calls[0][0].data.p_id).toBe('device-id')
    }
  )

  test.each([undefined, 'other'])(
    'rejects a renewal response for %s without caching it',
    async (id) => {
      const { client, authorize } = setup()
      authorize.mockResolvedValueOnce({ data: token(id) } as any)
      await expect(
        client.fetchCredentials('player-id current')
      ).rejects.toThrow('does not match')
      expect(client.config().biketag.clientToken).toBeUndefined()
    }
  )

  const upload = {
    game: 'test',
    key: 'queue/image',
    bucket: 'test-biketag',
    contentType: 'image/jpeg',
    p_id: 'player',
  }

  test('the signing request uses the refreshed credential on its first try', async () => {
    const { client, authorize } = setup()
    await client.fetchCredentials('player-id player')
    client.config({ biketag: { clientToken: token() } })
    const renewed = token('player')
    authorize.mockResolvedValueOnce({ data: renewed } as any)
    const adapter = vi.fn(async (config) => ({
      config,
      status: 200,
      statusText: 'OK',
      headers: {},
      data: 'signed',
    }))
    const request = client.request.bind(client)
    vi.spyOn(client, 'request').mockImplementation((options) =>
      request({ ...options, adapter })
    )
    expect((await fetchSignedUrl(client, upload)).success).toBe(true)
    expect(adapter).toHaveBeenCalledTimes(1)
    expect(adapter.mock.calls[0][0].headers.get('Authorization')).toBe(
      'JWT ' + renewed
    )
  })

  test('an identity-free token can read but cannot sign a player upload', async () => {
    const generic = token()
    const { client, authorize } = setup(generic)
    expect(await getAuthorizationHeader(client)).toBe('JWT ' + generic)
    const request = vi.spyOn(client, 'request')
    const response = await fetchSignedUrl(client, upload)
    expect(response.success).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(authorize).not.toHaveBeenCalled()
  })
})

describe('player access tokens', () => {
  test('only requests fresh proof when authorizing a player, including on a copied client', async () => {
    const { client, authorize } = setup()
    const getPlayerAccessToken = vi.fn(async () => 'login')
    client.config({ biketag: { getPlayerAccessToken } })
    await getAuthorizationHeader(client)
    expect(getPlayerAccessToken).not.toHaveBeenCalled()
    await client.fetchCredentials('player-id rider')
    expect(authorize.mock.calls[1][0].headers.Authorization).toBe(
      'Bearer login'
    )
    await getAuthorizationHeader(client)
    expect(getPlayerAccessToken).toHaveBeenCalledTimes(1)
    const copy = new BikeTagClient(client.config())
    copy.config({ biketag: { clientToken: token(undefined, 1) } })
    getPlayerAccessToken.mockResolvedValueOnce('renewed')
    const request = vi
      .spyOn(copy, 'plainRequest')
      .mockResolvedValue({ data: token('rider') } as any)
    expect(await getAuthorizationHeader(copy)).toBe(
      'JWT ' + copy.config().biketag.clientToken
    )
    expect(getPlayerAccessToken).toHaveBeenLastCalledWith('rider')
    expect(request.mock.calls[0][0].headers.Authorization).toBe(
      'Bearer renewed'
    )
  })
})

import { describe, expect, test, vi } from 'vitest'
import { BikeTagClient } from '../../../src/client'
import { getAuthorizationHeader } from '../../../src/common/auth'

function token(p_id?: string, exp = Math.floor(Date.now() / 1000) + 600) {
  return `header.${Buffer.from(JSON.stringify({ p_id, exp })).toString('base64url')}.signature`
}

function setup(clientToken?: string) {
  const client = new BikeTagClient({ clientKey: 'test-key', clientToken })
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
    const { client, authorize } = setup(token(id, 1))
    await getAuthorizationHeader(client)
    expect(authorize.mock.calls[0][0].data.p_id).toBe(id)
    expect(await getAuthorizationHeader(client)).toBe(
      `JWT ${client.config().biketag.clientToken}`
    )
    expect(authorize).toHaveBeenCalledTimes(1)
  })

  test('fetchCredentials also retains the player when renewing by token', async () => {
    const expired = token('device-id', 1)
    const { client, authorize } = setup(expired)
    await client.fetchCredentials(expired)
    expect(authorize.mock.calls[0][0].data.p_id).toBe('device-id')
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
    await pending
    expect(client.config().biketag.clientToken).toBe(login.biketag?.clientToken)
  })
})

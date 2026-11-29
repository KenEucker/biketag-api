import { getAwsBucketName } from './helpers'
import { S3Client } from '@aws-sdk/client-s3'
import { getQueuePayload } from '../common/payloads'
import { BikeTagApiResponse } from '../common/types'
import { Tag } from '../common/schema'
import { AvailableApis, HttpStatusCode } from '../common/enums'
import {
  loadIndex,
  saveIndex,
  resizeAndSaveVariants,
  listAllS3Objects,
  loadQueueTagsFromImages,
} from './helpers'
import { sortTags } from '../common/methods'

export async function getQueue(
  client: S3Client,
  payload: getQueuePayload
): Promise<BikeTagApiResponse<Tag[]>> {
  const { game, reindex, resize, cached, region } = payload
  // AWS queue repair can target individual storage objects without widening the shared payload API.
  const resizeKeys = (payload as getQueuePayload & { resizeKeys?: string[] }).resizeKeys
  const bucket = getAwsBucketName(game)
  const folder = 'queue'

  const logVerbose = payload.verbose ? console.log : () => {}

  let queuedTags: Tag[] = []
  let success = true
  let error: string | undefined
  let needsRebuild = reindex

  try {
    if (!reindex) {
      try {
        logVerbose('[getQueue] Attempting to load index...')
        queuedTags = await loadIndex(
          client,
          bucket,
          folder,
          region!,
          cached,
          reindex
        )
        logVerbose(`[getQueue] Loaded ${queuedTags.length} tags from index.`)
      } catch (err) {
        logVerbose('[getQueue] Failed to load index. Rebuilding...')
        needsRebuild = true
      }
    }

    if (needsRebuild) {
      logVerbose('[getQueue] Listing all S3 objects...')
      const list = await listAllS3Objects(client, {
        Bucket: bucket,
        Prefix: `${folder}/`,
      })
      const files = list.map((obj) => obj.Key).filter(Boolean) as string[]
      logVerbose(`[getQueue] Found ${files.length} files in ${folder}/`)

      logVerbose('[getQueue] Rebuilding queue tags from images...')
      queuedTags = await loadQueueTagsFromImages(
        client,
        bucket,
        folder,
        region!
      )
      logVerbose(`[getQueue] Grouped into ${queuedTags.length} tag(s)`)

      if (resize) {
        logVerbose('[getQueue] Resizing missing image variants...')
        for (let i = 0; i < queuedTags.length; i++) {
          const tag = queuedTags[i]
          const types: ('mystery' | 'found')[] = []
          if (tag.mysteryImageUrl) types.push('mystery')
          if (tag.foundImageUrl) types.push('found')

          for (const type of types) {
            const url =
              type === 'mystery' ? tag.mysteryImageUrl! : tag.foundImageUrl!
            const imageKey = decodeURIComponent(new URL(url).pathname.slice(1))
            if (resizeKeys?.length && !resizeKeys.includes(imageKey)) continue

            const filename = imageKey.split('/').pop() || ''
            const base = filename.replace(/\.(webp|jpg|jpeg|png)$/i, '')

            const hasWebpOriginal = files.includes(`${folder}/${base}.webp`)
            const hasVariants =
              files.includes(`${folder}/${base}_medium.webp`) &&
              files.includes(`${folder}/${base}_small.webp`)

            if (!hasWebpOriginal || !hasVariants) {
              logVerbose(
                `Resizing ${type} image for tag #${tag.tagnumber} (${base})`
              )
              const newUrl = await resizeAndSaveVariants({
                client,
                tag,
                imageType: type,
                resizeHost: payload.host,
              })
              if (type === 'mystery') queuedTags[i].mysteryImageUrl = newUrl
              else queuedTags[i].foundImageUrl = newUrl
            }
          }
        }
      }

      logVerbose('[getQueue] Saving index...')
      await saveIndex(client, bucket, folder, queuedTags)
    }
  } catch (err: any) {
    success = false
    error = err.message
    logVerbose('[getQueue] Error during getQueue:', error)
  }

  return {
    data: sortTags(queuedTags, 'relevance'),
    success,
    error,
    source: AvailableApis[AvailableApis.aws],
    status: success ? HttpStatusCode.Ok : HttpStatusCode.BadRequest,
  }
}

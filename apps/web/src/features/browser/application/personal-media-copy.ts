import {normalizeManualCoordinates,prepareMediaPrivateFields} from '../../media/domain/media-crypto'
import type {ManualCoordinates,MediaPrivateFields} from '../../media/domain/media-crypto'

/**
 * A separate, private MediaFile derivative. Metadata is encrypted by the
 * existing Media Outbox; this is NOT an in-place signed-manifest revision.
 * Assignment/provenance, measured GPS, TTL and ACL are intentionally not inherited.
 * Only manually entered points may be included as private coordinates.
 */
export function mayCopyPersonalMediaSource(
  row:{capture?:unknown;assignmentImport?:unknown;assignmentEdit?:unknown;assignmentCatalogBinding?:unknown;expiresAt:number;state:'queued'|'retry'|'synced'|'conflict'}|undefined,
  now=Date.now(),
):boolean{
  // A copied contribution would evade its signed assignment rules. A
  // remotely fetched file has no authenticated local capture provenance.
  return !!row&&row.capture===undefined&&row.assignmentImport===undefined&&row.assignmentEdit===undefined&&row.assignmentCatalogBinding===undefined&&row.expiresAt>now
    &&row.state!=='conflict'
}
export type PersonalMediaCopyDraft={
  name:string
  description:string
  category:string
  tags:string[]
  coordinates?:string
}
export type ValidatedPersonalMediaCopy={
  name:string
  fields:MediaPrivateFields
}
export function parsePersonalCoordinates(value:string):ManualCoordinates|undefined{
  if(!value.trim())return undefined
  const pieces=value.trim().split(',')
  const decimal=/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/
  if(pieces.length!==2||!pieces.every(part=>decimal.test(part.trim())))
    throw Error('media.invalid_coordinates')
  return normalizeManualCoordinates({latitude:Number(pieces[0]),longitude:Number(pieces[1])})
}

export function validatePersonalMediaCopy(
  sourceFileName:string,draft:PersonalMediaCopyDraft,
):ValidatedPersonalMediaCopy{
  if(typeof draft.name!=='string')throw Error('copy.name_required')
  const name=draft.name.trim()
  if(!name||name.length>160
    ||/[\x00-\x1f\x7f/\\\u202a-\u202e\u2066-\u2069]/u.test(name)
    ||name==='.'||name==='..')
    throw Error('copy.name_invalid')
  // Never disguise executable or incompatible content under a new extension.
  // Exact MIME is retained separately by the caller and E2EE contract.
  const extension=sourceFileName.match(/\.[a-z0-9]{1,12}$/i)?.[0].toLowerCase()
  if(extension&&!name.toLowerCase().endsWith(extension))
    throw Error('copy.extension_unchanged')
  const fields=prepareMediaPrivateFields({
    description:draft.description,category:draft.category,tags:draft.tags,
    coordinates:parsePersonalCoordinates(draft.coordinates??''),
  })
  return {name,fields}
}
export function isPersonalMediaCopyChanged(
  original:PersonalMediaCopyDraft,draft:PersonalMediaCopyDraft,
):boolean{
  return original.name!==draft.name||original.description!==draft.description
    ||original.category!==draft.category
    ||(original.coordinates??'')!==(draft.coordinates??'')
    ||JSON.stringify(original.tags)!==JSON.stringify(draft.tags)
}

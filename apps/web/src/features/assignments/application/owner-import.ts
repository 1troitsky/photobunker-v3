import {requireSession,activeSession} from '../../identity/application/session'
import {sameSessionDevice} from '../../identity/application/session-device'
import {digest,hex} from '../../identity/infrastructure/crypto'
import {enqueueEncryptedMedia} from '../../media/application/media-outbox'
import {mediaTypeForMime,prepareMediaPrivateFields,validateMediaPrivateRequirements,type MediaPrivateFields} from '../../media/domain/media-crypto'
import {validateAdvancedFields} from '../domain/advanced-rules'
import {signedImportAllowed} from '../domain/assignment-import-policy'
import {getCachedAssignmentForEdit,assignmentFilesOpenAt,schedulePermitsAt,signedAllowedAssignmentMedia,
  signedPolicyRequirements,signedMediaRequirements,signedAdvancedRequirements} from './assignment-outbox'

/** Offline admission is provisional; the server requires the exact current
 * signed import policy after upload. Never turn imports into camera claims. */
export async function requireOwnerImportPolicy(assignmentId:string){
  const s=requireSession()
  const row=await getCachedAssignmentForEdit(assignmentId)
  if(!sameSessionDevice(s,activeSession.value))throw Error('identity.changed')
  const now=Date.now()
  if(!row||row.state!=='active'||!assignmentFilesOpenAt(row,now)||!schedulePermitsAt(row,now))
    throw Error('assignment.import_not_permitted')
  if(!signedImportAllowed(row))throw Error('assignment.import_disabled')
  return row
}

export async function enqueueOwnerAssignmentImport(assignmentId:string,file:File,fields:MediaPrivateFields,
  assertCurrent:()=>void=()=>{}):Promise<string>{
  const s=requireSession()
  assertCurrent()
  const row=await requireOwnerImportPolicy(assignmentId)
  const kind=mediaTypeForMime(file.type)
  if(!signedAllowedAssignmentMedia(row).includes(kind))throw Error('assignment.media_not_allowed')
  const canonical=prepareMediaPrivateFields(fields,Date.now())
  validateMediaPrivateRequirements(canonical,kind==='photo'?signedPolicyRequirements(row):signedMediaRequirements(row,kind))
  validateAdvancedFields(canonical,signedAdvancedRequirements(row,kind))
  const policyHash=hex(await digest(new TextEncoder().encode(row.policyAmendmentContract??row.policyContract)))
  if(!sameSessionDevice(s,activeSession.value))throw Error('identity.changed')
  assertCurrent()
  return enqueueEncryptedMedia(file,undefined,fields,assertCurrent,{
    assignmentId,ownerAccountId:s.accountId,policyRevision:row.policyRevision,policyHash,mediaType:kind,
  })
}

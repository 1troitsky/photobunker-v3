import type {ReceivedMediaGrant} from '../../media/application/media-grants'
import type {RecipientPhoto} from '../../sharing/grant-flow'
import type {CatalogFilter,CatalogView} from './catalog'
export type ReceivedFile={protocol:'photo';grant:RecipientPhoto;type:'photo';id:string}
  |{protocol:'media';grant:ReceivedMediaGrant;type:'photo'|'video'|'audio';id:string}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
type GrantBase={grantId:string;ownerAccountId:string;expiresAt:number;assignmentId?:string}
export function appendReceivedPage<T extends GrantBase>(
  previous:T[],page:{items:T[];nextCursor:string|null},after:string|null,
  valid:(row:T)=>boolean,
):{items:T[];nextCursor:string|null}{
  if(!page||!Array.isArray(page.items)||page.items.length>50
    ||after!==null&&!uuid.test(after)
    ||page.nextCursor!==null&&(typeof page.nextCursor!=='string'||!uuid.test(page.nextCursor)
      ||page.nextCursor<=(after??'')))throw Error('browser.invalid_received_page')
  const seen=new Set(previous.map(x=>x.grantId))
  let last=after??''
  for(const row of page.items){
    if(!row||!uuid.test(row.grantId)||!uuid.test(row.ownerAccountId)
      ||row.grantId<=last||seen.has(row.grantId)||!Number.isSafeInteger(row.expiresAt)
      ||row.expiresAt<=0||(row.assignmentId!==undefined&&!uuid.test(row.assignmentId))
      ||!valid(row))throw Error('browser.invalid_received_page')
    seen.add(row.grantId);last=row.grantId
  }
  // Server cursors represent the last RAW scanned grant (denied rows omitted).
  if(page.nextCursor!==null&&page.nextCursor<last)throw Error('browser.invalid_received_page')
  return {items:[...previous,...page.items],nextCursor:page.nextCursor}
}
export const validPhotoGrant=(row:RecipientPhoto)=>uuid.test(row.photoId)
export const validMediaGrant=(row:ReceivedMediaGrant)=>uuid.test(row.mediaId)
  &&['photo','video','audio'].includes(row.mediaType)
  &&(row.scope==='read'||(row.scope==='safe_read'||row.scope==='preview_read')&&row.mediaType==='photo')
  &&(row.scope!=='preview_read'||row.assignmentId!==undefined)
export const receivedKey=(row:ReceivedFile)=>row.protocol+':'+row.grant.grantId
export function filterReceivedFiles(rows:readonly ReceivedFile[],assignmentId:string|null,type:CatalogFilter,query:string,now:number):ReceivedFile[]{
  const search=query.trim().toLowerCase()
  return rows.filter(row=>row.grant.expiresAt>now
    &&(assignmentId===null||row.grant.assignmentId===assignmentId)
    &&(type==='all'||row.type===type)
    &&(!search||row.id.includes(search)||row.grant.ownerAccountId.includes(search)))
}

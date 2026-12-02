/** The alias is independent of encrypted original filename and ciphertext.
 * It is assigned only after server acceptance, never guessed offline. */
export function signedNumberFiles(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return false
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7].includes(c.version as number))return false
  if((c.version!==8&&c.version!==9&&c.version!==10&&c.version!==11&&c.version!==12)||typeof c.numberFiles!=='boolean')throw Error('assignment.invalid_numbering_policy')
  return c.numberFiles
}
export type AssignmentCatalogBinding={assignmentId:string;fileNumber?:number}
const assignmentUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export function catalogAssignmentBinding(row:{assignmentId?:unknown;assignmentFileNumber?:unknown}):AssignmentCatalogBinding|undefined{
  if(typeof row.assignmentId!=='string'||!assignmentUuid.test(row.assignmentId))return
  const n=row.assignmentFileNumber
  return {assignmentId:row.assignmentId,...(typeof n==='number'&&Number.isSafeInteger(n)&&n>0?{fileNumber:n}:{})}
}
const mimeExtensions:Record<string,string>={
  'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp',
  'video/mp4':'.mp4','video/webm':'.webm','video/quicktime':'.mov',
  'audio/mp4':'.m4a','audio/mpeg':'.mp3','audio/webm':'.webm',
  'audio/wav':'.wav','audio/x-wav':'.wav','audio/aac':'.aac','audio/ogg':'.ogg',
}
export function assignmentFileName(assignmentId:unknown,number:unknown,originalName='',mime?:string):string|undefined{
  if(typeof assignmentId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(assignmentId)
    ||typeof number!=='number'||!Number.isSafeInteger(number)||number<1)return
  const ext=(mime?mimeExtensions[mime]:undefined)??originalName.match(/\.(jpe?g|png|webp|mp4|webm|mov|m4a|mp3|wav|aac|ogg)$/i)?.[0].toLowerCase()??''
  return assignmentId+'-'+String(number).padStart(4,'0')+ext
}

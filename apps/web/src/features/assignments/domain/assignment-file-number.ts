/** The alias is independent of encrypted original filename and ciphertext.
 * It is assigned only after server acceptance, never guessed offline. */
export function signedNumberFiles(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return false
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7].includes(c.version as number))return false
  if(c.version!==8||typeof c.numberFiles!=='boolean')throw Error('assignment.invalid_numbering_policy')
  return c.numberFiles
}
export function assignmentFileName(assignmentId:unknown,number:unknown,originalName=''):string|undefined{
  if(typeof assignmentId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(assignmentId)
    ||typeof number!=='number'||!Number.isSafeInteger(number)||number<1)return
  const ext=originalName.match(/\.(jpe?g|png|webp|mp4|webm|mov|m4a|mp3|wav|aac|ogg)$/i)?.[0].toLowerCase()??''
  return assignmentId+'-'+String(number).padStart(4,'0')+ext
}

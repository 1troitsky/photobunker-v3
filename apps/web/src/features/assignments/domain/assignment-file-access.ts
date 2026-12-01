/** Consume only an independently verified assignment snapshot. */
export function signedEditAllowed(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return true
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7,8].includes(c.version as number))return true
  if((c.version!==9&&c.version!==10)||typeof c.allowEdit!=='boolean')throw Error('assignment.invalid_edit_policy')
  return c.allowEdit
}

/** Legacy policies always retain originals. A v10 replacement permission is
 * scoped to owner-owned P2 photos and cannot widen editing or media access. */
export function signedReplaceOriginal(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return false
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7,8,9].includes(c.version as number))return false
  if(c.version!==10||typeof c.replaceOriginal!=='boolean'
    ||typeof c.allowEdit!=='boolean'||(c.replaceOriginal&&(!c.allowEdit
      ||!Array.isArray(c.allowedMedia)||!c.allowedMedia.includes('photo'))))
    throw Error('assignment.invalid_replacement_policy')
  return c.replaceOriginal
}

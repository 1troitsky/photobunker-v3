/** Consume only an independently verified assignment snapshot. */
export function signedEditAllowed(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return true
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7,8].includes(c.version as number))return true
  if((c.version!==9&&c.version!==10&&c.version!==11&&c.version!==12)||typeof c.allowEdit!=='boolean')throw Error('assignment.invalid_edit_policy')
  return c.allowEdit
}

/** Legacy policies always retain originals. A v10 replacement permission is
 * scoped to owner-owned P2 photos and cannot widen editing or media access. */
export function signedReplaceOriginal(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return false
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7,8,9].includes(c.version as number))return false
  if((c.version!==10&&c.version!==11&&c.version!==12)||typeof c.replaceOriginal!=='boolean'
    ||typeof c.allowEdit!=='boolean'||(c.replaceOriginal&&(!c.allowEdit
      ||!Array.isArray(c.allowedMedia)||!c.allowedMedia.includes('photo'))))
    throw Error('assignment.invalid_replacement_policy')
  return c.replaceOriginal
}

export type AssignmentViewMode='none'|'preview'|'full'
export function validViewMode(value:unknown):value is AssignmentViewMode{
  return value==='none'||value==='preview'||value==='full'
}
export function signedViewMode(item:{policyRevision:number;policyAmendmentContract?:string|null}):AssignmentViewMode{
  if(item.policyRevision===1)return 'full'
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7,8,9,10].includes(c.version as number))return 'full'
  if((c.version!==11&&c.version!==12)||!validViewMode(c.viewMode))throw Error('assignment.invalid_view_policy')
  return c.viewMode
}

/** New discretionary transfer permission; not a submission or read grant. */
export function signedShareAllowed(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return true
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7,8,9,10,11].includes(c.version as number))return true
  if(c.version!==12||typeof c.allowShare!=='boolean')throw Error('assignment.invalid_share_policy')
  return c.allowShare
}

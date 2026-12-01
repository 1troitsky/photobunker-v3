/** Consume only an independently verified assignment snapshot. */
export function signedEditAllowed(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return true
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6,7,8].includes(c.version as number))return true
  if(c.version!==9||typeof c.allowEdit!=='boolean')throw Error('assignment.invalid_edit_policy')
  return c.allowEdit
}

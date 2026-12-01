/** Only consume authenticated assignment snapshots. Root and legacy v1-v6
 * policies permit personal imports; malformed/new unknown versions fail closed. */
export function signedImportAllowed(item:{policyRevision:number;policyAmendmentContract?:string|null}):boolean{
  if(item.policyRevision===1)return true
  if(!item.policyAmendmentContract)throw Error('assignment.policy_revision_not_authenticated')
  const c=JSON.parse(item.policyAmendmentContract) as Record<string,unknown>
  if([1,2,3,4,5,6].includes(c.version as number))return true
  if((c.version!==7&&c.version!==8&&c.version!==9&&c.version!==10&&c.version!==11&&c.version!==12)||typeof c.allowImport!=='boolean')throw Error('assignment.invalid_import_policy')
  return c.allowImport
}

import {requireSession} from '../../identity/application/session'
import {importSpki,verify} from '../../identity/infrastructure/crypto'
import {jsonApi} from '../../identity/infrastructure/api'
import {PUBLIC_POLICY_FIELDS,type PublicPolicyField} from './public-card-fields'

export const PUBLIC_POLICY_DOMAIN='pb3.public-card-policy.v1\n'
export type {PublicPolicyField} from './public-card-fields'
export type PublicPolicyKind='assignment'|'photo'|'media'
export type PublicPolicyFields=Record<PublicPolicyField,boolean>
export type PublicPolicyDraft={enabled:boolean;fields:PublicPolicyFields}
export type PublicPolicyContract=PublicPolicyDraft&{
  version:1;kind:PublicPolicyKind;subjectId:string;accountId:string;revision:number;previousHash:string
}
export type PublicPolicyReceipt={hash:string;contract:string;signature:string}
export type PublicationSource={
  sourceContractHash:string;expiresAt:number;assignmentId:string|null;assignmentReady:boolean;modifiedAt:number|null
  submittedPhoto?:boolean
  ceilingEnabled:boolean;ceilingFields:PublicPolicyFields;filePolicy:PublicPolicyReceipt|null
  fileDefaults:PublicPolicyFields;enabled:boolean;fields:PublicPolicyFields;hash:string
}
export const ZERO_POLICY_HASH='0'.repeat(64)
export function defaultAssignmentPublicPolicy():PublicPolicyDraft{
  return {enabled:true,fields:{
    authorTeam:false,addedAt:false,modifiedAt:false,gps:true,description:true,tags:false,metadata:false,
  }}
}
export function publicPolicyPath(kind:PublicPolicyKind,id:string):string{
  return '/public-cards/v1/policy/'+kind+'/'+encodeURIComponent(id)
}
export function validPublicPolicyFields(raw:unknown):raw is PublicPolicyFields{
  return !!raw&&typeof raw==='object'&&Object.keys(raw).length===PUBLIC_POLICY_FIELDS.length
    &&PUBLIC_POLICY_FIELDS.every(field=>typeof (raw as PublicPolicyFields)[field]==='boolean')
}
export async function verifyPublicPolicy(
  receipt:Pick<PublicPolicyReceipt,'contract'|'signature'>,kind:PublicPolicyKind,id:string,
):Promise<PublicPolicyContract>{
  const s=requireSession()
  const c=JSON.parse(receipt.contract) as PublicPolicyContract
  if(c.version!==1||c.kind!==kind||c.subjectId!==id||c.accountId!==s.accountId
    ||!Number.isSafeInteger(c.revision)||c.revision<1||typeof c.enabled!=='boolean'
    ||!validPublicPolicyFields(c.fields)
    ||!await verify(await importSpki(s.pkg.accountSpki),PUBLIC_POLICY_DOMAIN+receipt.contract,receipt.signature))
    throw Error('public_card.invalid_policy')
  return c
}
export function requestPublicPolicy(kind:PublicPolicyKind,id:string){
  return jsonApi<{policy:PublicPolicyReceipt|null}>(publicPolicyPath(kind,id))
}

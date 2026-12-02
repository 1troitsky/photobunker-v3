import {
  b64, unb64, random, exchangeKey, exportECDHPublic,
} from '../../identity/infrastructure/crypto'
import type { PackageV2 } from '../../identity/infrastructure/crypto'

import {validateAssignmentCameraPreset} from '../domain/assignment-camera-preset'
import type {AssignmentCameraPreset} from '../domain/assignment-camera-preset'

const encoder=new TextEncoder()
const decoder=new TextDecoder('utf-8',{fatal:true})

export type PrivateAssignmentV1={
  version:1;title:string;instructions:string
}
/** P1-22: encrypted-only per-media instructions, preserving v1 read compatibility. */
export type PrivateAssignmentV2={
  version:2;title:string;instructions:string
  photoInstructions:string;videoInstructions:string;audioInstructions:string
}
export type PrivateAssignmentV3=Omit<PrivateAssignmentV2,'version'>&{
  version:3;teamId:string|null
}
export type PrivateAssignmentV4=Omit<PrivateAssignmentV3,'version'>&{
  version:4;cameraPreset:AssignmentCameraPreset|null
}
export type PrivateAssignment=PrivateAssignmentV1|PrivateAssignmentV2|PrivateAssignmentV3|PrivateAssignmentV4

export function upgradePrivateAssignment(value:PrivateAssignment):PrivateAssignmentV2|PrivateAssignmentV3|PrivateAssignmentV4{
  if(value.version===3||value.version===4)return value
  return {
    version:2,title:value.title,instructions:value.instructions,
    photoInstructions:value.version===2?value.photoInstructions:'',
    videoInstructions:value.version===2?value.videoInstructions:'',
    audioInstructions:value.version===2?value.audioInstructions:'',
  }
}
export type AssignmentEnvelope={
  version:1;iv:string;ciphertext:string
  wrappedKey:{iv:string;ciphertext:string}
}
export type AssignmentInviteEnvelope={
  ephemeralSpki:string;salt:string;iv:string;ciphertext:string
}

function keyScope(ownerAccountId:string,assignmentId:string):Uint8Array<ArrayBuffer> {
  return encoder.encode('pb3.assignment-owner-key.v1\n'+ownerAccountId+'\n'+assignmentId)
}
function contentScope(ownerAccountId:string,assignmentId:string):Uint8Array<ArrayBuffer>{
  return encoder.encode('pb3.assignment-private.v1\n'+ownerAccountId+'\n'+assignmentId)
}
function grantScope(input:{
  assignmentId:string;inviteId:string;ownerAccountId:string
  recipientAccountId:string;role:'contributor'|'viewer'|'curator';expiresAt:number
}):string{
  return 'pb3.assignment-invite-dek.v1\n'+JSON.stringify({version:1,...input})
}
export function validatePrivateAssignment(value:PrivateAssignment):void {
  if(!value||![1,2,3,4].includes(value.version)
    ||typeof value.title!=='string'||value.title.trim().length<1
    ||value.title.length>120||typeof value.instructions!=='string'
    ||value.instructions.length>4000)
    throw Error('assignment.invalid_text')
  if(value.version!==1){
    const keys='version|title|instructions|photoInstructions|videoInstructions|audioInstructions'
    if(Object.keys(value).join('|')!==(value.version===4?keys+'|teamId|cameraPreset':value.version===3?keys+'|teamId':keys)
      ||[value.photoInstructions,value.videoInstructions,value.audioInstructions]
        .some(v=>typeof v!=='string'||v.length>2000))
      throw Error('assignment.invalid_media_instructions')
  }
  if((value.version===3||value.version===4)&&value.teamId!==null
    &&(typeof value.teamId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.teamId)))
    throw Error('assignment.invalid_team')
  if(value.version===4&&value.cameraPreset!==null)validateAssignmentCameraPreset(value.cameraPreset)
}

async function unwrapOwnerKey<T>(
  owner:PackageV2,assignmentId:string,envelope:AssignmentEnvelope,
  operation:(raw:Uint8Array<ArrayBuffer>)=>Promise<T>,
):Promise<T>{
  if(envelope.version!==1)throw new Error('assignment.invalid_envelope')
  const akek=unb64(owner.akek,32)
  try{
    const key=await crypto.subtle.importKey('raw',akek,
      {name:'AES-GCM'},false,['decrypt'])
    const raw=new Uint8Array(await crypto.subtle.decrypt({
      name:'AES-GCM',iv:unb64(envelope.wrappedKey.iv,12),
      additionalData:keyScope(owner.accountId,assignmentId),tagLength:128,
    },key,unb64(envelope.wrappedKey.ciphertext,48)))
    try{
      if(raw.byteLength!==32)throw new Error('assignment.invalid_key')
      return await operation(raw)
    }finally{raw.fill(0)}
  }finally{akek.fill(0)}
}

async function openContent(
  raw:Uint8Array<ArrayBuffer>,ownerAccountId:string,assignmentId:string,
  envelope:AssignmentEnvelope,
):Promise<PrivateAssignment>{
  const key=await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['decrypt'])
  const plain=await crypto.subtle.decrypt({
    name:'AES-GCM',iv:unb64(envelope.iv,12),
    additionalData:contentScope(ownerAccountId,assignmentId),tagLength:128,
  },key,unb64(envelope.ciphertext))
  const parsed=JSON.parse(decoder.decode(plain)) as PrivateAssignment
  validatePrivateAssignment(parsed)
  return parsed
}

export async function sealAssignment(
  owner:PackageV2,assignmentId:string,values:PrivateAssignment,
):Promise<AssignmentEnvelope>{
  validatePrivateAssignment(values)
  const raw=random(32),akek=unb64(owner.akek,32)
  try{
    const dek=await crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt'])
    const wrap=await crypto.subtle.importKey('raw',akek,{name:'AES-GCM'},false,['encrypt'])
    const iv=random(12),wrapIv=random(12)
    const [cipher,wrapped]=await Promise.all([
      crypto.subtle.encrypt({
        name:'AES-GCM',iv,additionalData:contentScope(owner.accountId,assignmentId),tagLength:128,
      },dek,encoder.encode(JSON.stringify(values))),
      crypto.subtle.encrypt({
        name:'AES-GCM',iv:wrapIv,additionalData:keyScope(owner.accountId,assignmentId),tagLength:128,
      },wrap,raw),
    ])
    return {version:1,iv:b64(iv),ciphertext:b64(cipher),
      wrappedKey:{iv:b64(wrapIv),ciphertext:b64(wrapped)}}
  }finally{raw.fill(0);akek.fill(0)}
}

/**
 * The signed creation envelope is the immutable DEK trust anchor.
 * A later owner-signed private amendment changes ONLY the ciphertext and IV.
 * This keeps every existing invitation's ECDH-wrapped DEK usable.
 */
export async function openOwnerAssignment(
  owner:PackageV2,assignmentId:string,envelope:AssignmentEnvelope,
  effective:AssignmentEnvelope=envelope,
):Promise<PrivateAssignment>{
  if(JSON.stringify(effective.wrappedKey)!==JSON.stringify(envelope.wrappedKey))
    throw Error('assignment.private_key_rotation_forbidden')
  return unwrapOwnerKey(owner,assignmentId,envelope,
    raw=>openContent(raw,owner.accountId,assignmentId,effective))
}
export async function resealOwnerAssignment(
  owner:PackageV2,assignmentId:string,root:AssignmentEnvelope,
  values:PrivateAssignment,
):Promise<AssignmentEnvelope>{
  validatePrivateAssignment(values)
  return unwrapOwnerKey(owner,assignmentId,root,async raw=>{
    const key=await crypto.subtle.importKey('raw',raw,
      {name:'AES-GCM'},false,['encrypt'])
    const iv=random(12)
    const encrypted=await crypto.subtle.encrypt({
      name:'AES-GCM',iv,
      additionalData:contentScope(owner.accountId,assignmentId),
      tagLength:128,
    },key,encoder.encode(JSON.stringify(values)))
    return {
      version:1 as const,iv:b64(iv),ciphertext:b64(encrypted),
      wrappedKey:{...root.wrappedKey},
    }
  })
}

export async function wrapAssignmentForRecipient(
  owner:PackageV2,assignmentId:string,envelope:AssignmentEnvelope,
  invite:{
    inviteId:string;recipientAccountId:string;expiresAt:number;role:'contributor'|'viewer'|'curator'
  },recipientECDHSpki:string,
):Promise<AssignmentInviteEnvelope>{
  const context={
    assignmentId,inviteId:invite.inviteId,
    ownerAccountId:owner.accountId,recipientAccountId:invite.recipientAccountId,
    role:invite.role,expiresAt:invite.expiresAt,
  }
  const info=grantScope(context)
  return unwrapOwnerKey(owner,assignmentId,envelope,async raw=>{
    const temporary=await crypto.subtle.generateKey(
      {name:'ECDH',namedCurve:'P-256'},false,['deriveBits'])
    const salt=random(16),iv=random(12)
    const wrap=await exchangeKey(temporary.privateKey,recipientECDHSpki,info,salt)
    const ciphertext=await crypto.subtle.encrypt({
      name:'AES-GCM',iv,additionalData:encoder.encode(info),tagLength:128,
    },wrap,raw)
    return {
      ephemeralSpki:await exportECDHPublic(temporary.publicKey),
      salt:b64(salt),iv:b64(iv),ciphertext:b64(ciphertext),
    }
  })
}

/**
 * Caller MUST verify owner account signature and pinned safety fingerprint
 * before using this decryptor. A plain invite envelope is NOT authentication.
 */
export async function openRecipientAssignment(
  recipientECDHPrivate:CryptoKey,
  context:{
    assignmentId:string;inviteId:string
    ownerAccountId:string;recipientAccountId:string
    role:'contributor'|'viewer'|'curator';expiresAt:number
  },
  shared:AssignmentInviteEnvelope,
  privateEnvelope:AssignmentEnvelope,
):Promise<PrivateAssignment>{
  const info=grantScope(context)
  const key=await exchangeKey(recipientECDHPrivate,shared.ephemeralSpki,
    info,unb64(shared.salt,16))
  const raw=new Uint8Array(await crypto.subtle.decrypt({
    name:'AES-GCM',iv:unb64(shared.iv,12),
    additionalData:encoder.encode(info),tagLength:128,
  },key,unb64(shared.ciphertext,48)))
  try{
    if(raw.byteLength!==32)throw new Error('assignment.invalid_shared_key')
    return await openContent(raw,context.ownerAccountId,context.assignmentId,privateEnvelope)
  }finally{raw.fill(0)}
}

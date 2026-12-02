import { queueAssignmentPolicyChange, signedAllowedAssignmentMedia, signedAdvancedRequirements,
  signedMediaRequirements, signedPolicyGoals, signedPolicyRequirements } from './assignment-outbox'
import type { AssignmentListing, AllowedAssignmentMedia } from './assignment-outbox'
import {signedEditAllowed,signedReplaceOriginal,signedViewMode,signedShareAllowed,type AssignmentViewMode} from '../domain/assignment-file-access'
import {signedNumberFiles} from '../domain/assignment-file-number'
import {signedImportAllowed} from '../domain/assignment-import-policy'
import { parseRulesCsv } from '../domain/advanced-rules'

export type EditorDraft={
  photoGoal:string;videoGoal:string;audioGoal:string
  photo:boolean;video:boolean;audio:boolean;allowImport:boolean;numberFiles:boolean;allowEdit:boolean;replaceOriginal:boolean;viewMode:AssignmentViewMode;allowShare:boolean
  photoRequiredCategory:boolean;photoDescriptionMin:number;photoGps:boolean
  videoRequiredCategory:boolean;videoDescriptionMin:number;videoGps:boolean
  audioRequiredCategory:boolean;audioDescriptionMin:number;audioGps:boolean
  photoCategories:string;photoTags:string
  videoCategories:string;videoTags:string
  audioCategories:string;audioTags:string
}
export const blankEditorDraft=():EditorDraft=>({
  photoGoal:'',videoGoal:'',audioGoal:'',photo:true,video:false,audio:false,allowImport:true,numberFiles:false,allowEdit:true,replaceOriginal:false,viewMode:'full',allowShare:true,
  photoRequiredCategory:false,photoDescriptionMin:0,photoGps:false,
  videoRequiredCategory:false,videoDescriptionMin:0,videoGps:false,
  audioRequiredCategory:false,audioDescriptionMin:0,audioGps:false,
  photoCategories:'',photoTags:'',videoCategories:'',videoTags:'',
  audioCategories:'',audioTags:'',
})
export function editorDraftFromListing(row:AssignmentListing):EditorDraft{
  const kinds=signedAllowedAssignmentMedia(row)
  const goals=signedPolicyGoals(row)
  const photo=signedPolicyRequirements(row)
  const video=signedMediaRequirements(row,'video')
  const audio=signedMediaRequirements(row,'audio')
  const pa=signedAdvancedRequirements(row,'photo')
  const va=signedAdvancedRequirements(row,'video')
  const aa=signedAdvancedRequirements(row,'audio')
  // The Rules tab edits common values. When photo is disabled, use an
  // enabled kind as the baseline without signing any disabled photo rules.
  const common=kinds.includes('photo')?photo:kinds.includes('video')?video:audio
  const commonAdvanced=kinds.includes('photo')?pa:kinds.includes('video')?va:aa
  return {
    photoGoal:goals.photoGoal===null?'':String(goals.photoGoal),
    videoGoal:goals.videoGoal===null?'':String(goals.videoGoal),
    audioGoal:goals.audioGoal===null?'':String(goals.audioGoal),
    photo:kinds.includes('photo'),video:kinds.includes('video'),audio:kinds.includes('audio'),
    allowImport:signedImportAllowed(row),numberFiles:signedNumberFiles(row),allowEdit:signedEditAllowed(row),replaceOriginal:signedReplaceOriginal(row),viewMode:signedViewMode(row),allowShare:signedShareAllowed(row),
    photoRequiredCategory:common.requiredCategory,
    photoDescriptionMin:common.descriptionMinLength,photoGps:common.requiredGps,
    videoRequiredCategory:video.requiredCategory,
    videoDescriptionMin:video.descriptionMinLength,videoGps:video.requiredGps,
    audioRequiredCategory:audio.requiredCategory,
    audioDescriptionMin:audio.descriptionMinLength,audioGps:audio.requiredGps,
    photoCategories:commonAdvanced.allowedCategories.join(', '),photoTags:commonAdvanced.requiredTags.join(', '),
    videoCategories:va.allowedCategories.join(', '),videoTags:va.requiredTags.join(', '),
    audioCategories:aa.allowedCategories.join(', '),audioTags:aa.requiredTags.join(', '),
  }
}
function positiveGoal(value:string,max:number):number|null{
  if(String(value).trim()==='')return null
  const n=Number(value)
  if(!Number.isInteger(n)||n<1||n>max)throw Error('assignment.invalid_goal')
  return n
}
function minLength(value:number):number{
  const n=Number(value)
  if(!Number.isInteger(n)||n<0||n>4000)
    throw Error('assignment.invalid_capture_requirements')
  return n
}
function advanced(categories:string,tags:string):{
  allowedCategories:string[];requiredTags:string[]
}{
  return {
    allowedCategories:parseRulesCsv(categories.replace(/\r?\n/g,','),16,64),
    requiredTags:parseRulesCsv(tags.replace(/\r?\n/g,','),12,48),
  }
}
export function buildEditorPolicy(
  draft:EditorDraft,previous?:EditorDraft,
):Parameters<typeof queueAssignmentPolicyChange>[1]{
  const allowedMedia:AllowedAssignmentMedia=draft.photo?['photo']:[]
  if(draft.video)allowedMedia.push('video')
  if(draft.audio)allowedMedia.push('audio')
  if(!allowedMedia.length)throw Error('assignment.invalid_allowed_media')
  function captureFields(kind:'video'|'audio'){
    // A changed field in the shared Rules tab applies to every enabled
    // medium. Keep older per-medium values when the owner leaves it alone.
    function field<Suffix extends 'RequiredCategory'|'DescriptionMin'|'Gps'|'Categories'|'Tags'>(suffix:Suffix){
      const common=`photo${suffix}` as const
      const specific=`${kind}${suffix}` as const
      const shared=previous&&(!previous[kind]||draft[common]!==previous[common])
      return draft[shared?common:specific]
    }
    const enabled=draft[kind]
    return {
      requirements:{
        requiredCategory:enabled&&field('RequiredCategory'),
        descriptionMinLength:enabled?minLength(field('DescriptionMin')):0,
        requiredGps:enabled&&field('Gps'),
      },
      advanced:enabled?advanced(field('Categories'),field('Tags')):{allowedCategories:[],requiredTags:[]},
    }
  }
  const video=captureFields('video'),audio=captureFields('audio')
  return {
    photoGoal:draft.photo?positiveGoal(draft.photoGoal,9999):null,
    videoGoal:draft.video?positiveGoal(draft.videoGoal,999):null,
    audioGoal:draft.audio?positiveGoal(draft.audioGoal,999):null,
    allowedMedia,allowImport:draft.allowImport,numberFiles:draft.numberFiles,allowEdit:draft.allowEdit,replaceOriginal:draft.photo&&draft.allowEdit&&draft.replaceOriginal,viewMode:draft.viewMode,allowShare:draft.allowShare,
    requiredCategory:draft.photo&&draft.photoRequiredCategory,
    descriptionMinLength:draft.photo?minLength(draft.photoDescriptionMin):0,
    requiredGps:draft.photo&&draft.photoGps,
    videoRequirements:video.requirements,
    audioRequirements:audio.requirements,
    photoAdvanced:draft.photo?advanced(draft.photoCategories,draft.photoTags):{allowedCategories:[],requiredTags:[]},
    videoAdvanced:video.advanced,
    audioAdvanced:audio.advanced,
  }
}

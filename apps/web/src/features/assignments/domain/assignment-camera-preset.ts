import type {CameraPreset} from '../../media/application/camera-presets'
import {AUDIO_TARGET_BITRATES} from '../../media/domain/recording-options'
import type {AudioTargetBitrate} from '../../media/domain/recording-options'

/** Portable encrypted format preferences, never device permissions or keys. */
export type AssignmentCameraPreset={
  name:string
  photoAspect:'1:1'|'4:3'|'3:2'|'16:9'
  photoQuality:'maximum'|'high'|'medium'|'low'
  videoQuality:'480p'|'720p'|'1080p'
  videoAudioEnabled:boolean
  videoMaxSeconds:number
  audioMaxSeconds:number
  audioTargetBitrate:AudioTargetBitrate
}
export function validateAssignmentCameraPreset(value:unknown):AssignmentCameraPreset{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('assignment.invalid_camera_preset')
  const v=value as Record<string,unknown>
  const keys='name|photoAspect|photoQuality|videoQuality|videoAudioEnabled|videoMaxSeconds|audioMaxSeconds|audioTargetBitrate'
  if(Object.keys(v).join('|')!==keys
    ||typeof v.name!=='string'||!v.name.trim()||v.name!==v.name.trim()||v.name.length>36
    ||!['1:1','4:3','3:2','16:9'].includes(v.photoAspect as string)
    ||!['maximum','high','medium','low'].includes(v.photoQuality as string)
    ||!['480p','720p','1080p'].includes(v.videoQuality as string)
    ||typeof v.videoAudioEnabled!=='boolean'
    ||!Number.isInteger(v.videoMaxSeconds)||(v.videoMaxSeconds as number)<5||(v.videoMaxSeconds as number)>300
    ||!Number.isInteger(v.audioMaxSeconds)||(v.audioMaxSeconds as number)<5||(v.audioMaxSeconds as number)>3000
    ||!(AUDIO_TARGET_BITRATES as readonly number[]).includes(v.audioTargetBitrate as number))
    throw Error('assignment.invalid_camera_preset')
  return {...v} as AssignmentCameraPreset
}
export function portableAssignmentPreset(p:CameraPreset):AssignmentCameraPreset{
  const s=p.settings
  return validateAssignmentCameraPreset({
    name:p.name,photoAspect:s.photoAspect,photoQuality:s.photoQuality,
    videoQuality:s.videoQuality,videoAudioEnabled:s.videoAudioEnabled,
    videoMaxSeconds:s.videoMaxSeconds,audioMaxSeconds:s.audioMaxSeconds,
    audioTargetBitrate:s.audioTargetBitrate,
  })
}

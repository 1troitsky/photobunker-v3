import {describe,it,expect} from 'vitest'
import {stripAssignmentPhotoPreviewMetadata,assertAssignmentPhotoPreview} from './assignment-photo-preview'
const segment=(marker:number,data:number[])=>[255,marker,0,data.length+2,...data]
const frame=segment(192,[8,0,80,0,80,1,1,17,0])
const scan=segment(218,[1,1,0,0,63,0])
const jpeg=(...parts:number[][])=>new Blob([new Uint8Array([255,216,...parts.flat(),255,217])],{type:'image/jpeg'})
describe('80px preview metadata stripping',()=>{
  it('removes all application/comment segments, including after a scan',async()=>{
    const metadata=segment(226,[73,67,67,95,80,82,79,70,73,76,69,0])
    const comment=segment(254,[115,101,99,114,101,116])
    const data=[12,255,0,22,255,208,30]
    const cleaned=await stripAssignmentPhotoPreviewMetadata(jpeg(metadata,frame,scan,data,comment))
    expect([...new Uint8Array(await cleaned.arrayBuffer())]).toEqual([255,216,...frame,...scan,...data,255,217])
    await expect(assertAssignmentPhotoPreview(jpeg(metadata,frame,scan,data))).rejects.toThrow('assignment.preview_invalid')
  })
  it('rejects wrong dimensions, truncation and bytes after end-of-image',async()=>{
    const wrong=segment(192,[8,0,81,0,80,1,1,17,0])
    for(const bad of [jpeg(wrong,scan,[12]),jpeg(frame),new Blob([new Uint8Array([255,216,...frame,...scan,12,255,217,0])],{type:'image/jpeg'})])
      await expect(stripAssignmentPhotoPreviewMetadata(bad)).rejects.toThrow('assignment.preview_invalid')
  })
})

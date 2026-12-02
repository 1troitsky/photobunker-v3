import type {MediaMetadata} from './media-crypto'

export const ASSIGNMENT_PREVIEW_FILENAME='preview.jpg'
export const ASSIGNMENT_PREVIEW_MAX_BYTES=65536

function invalid():never{throw Error('assignment.preview_invalid')}

/** Walk every segment and scan, including progressive JPEGs. Canvas encoders
 * may include ICC/Exif/JFIF application segments even after re-encoding.
 * The sender strips them rather than rejecting an otherwise valid JPEG.
 * On receipt, reject metadata, trailing bytes and unsupported frame sizes. */
function canonicalPreview(bytes:Uint8Array,strip:boolean):Uint8Array<ArrayBuffer>{
  if(bytes[0]!==0xff||bytes[1]!==0xd8)invalid()
  const out=new Uint8Array(bytes.length)
  out.set(bytes.subarray(0,2))
  let written=2,pos=2,found=false,scan=false,entropy=false
  const copy=(start:number,end:number)=>{
    out.set(bytes.subarray(start,end),written);written+=end-start
  }
  while(pos<bytes.length){
    if(entropy){
      const start=pos
      while(pos<bytes.length){
        if(bytes[pos]!==0xff){pos++;continue}
        const mark=pos
        while(bytes[pos]===0xff)pos++
        const code=bytes[pos]
        if(code===0||(code!==undefined&&code>=0xd0&&code<=0xd7)){pos++;continue}
        pos=mark
        break
      }
      copy(start,pos);entropy=false
      if(pos===bytes.length)invalid()
    }
    const start=pos
    if(bytes[pos++]!==0xff)invalid()
    while(bytes[pos]===0xff)pos++
    const marker=bytes[pos++]
    if(marker===0xd9){
      if(!found||!scan||pos!==bytes.length)invalid()
      copy(start,pos)
      if(written>ASSIGNMENT_PREVIEW_MAX_BYTES)invalid()
      return out.slice(0,written)
    }
    if(marker===undefined||pos+2>bytes.length)invalid()
    const size=(bytes[pos]!<<8)|bytes[pos+1]!
    if(size<2||pos+size>bytes.length)invalid()
    const end=pos+size
    if((marker>=0xe0&&marker<=0xef)||marker===0xfe){
      // Compatibility for previously issued minimal JFIF (no thumbnail).
      const jfif=marker===0xe0&&size===16
        &&String.fromCharCode(...bytes.slice(pos+2,pos+7))==='JFIF\0'
        &&bytes[pos+14]===0&&bytes[pos+15]===0
      if(!strip){if(!jfif)invalid();copy(start,end)}
    }else{
      if([0xc0,0xc1,0xc2].includes(marker)){
        if(found||size<8||((bytes[pos+3]!<<8)|bytes[pos+4]!)!==80
          ||((bytes[pos+5]!<<8)|bytes[pos+6]!)!==80)invalid()
        found=true
      }else if(marker===0xda){
        if(!found||size<6)invalid()
        scan=true;entropy=true
      }else if(![0xc4,0xdb,0xdd].includes(marker))invalid()
      copy(start,end)
    }
    pos=end
  }
  return invalid()
}
export async function stripAssignmentPhotoPreviewMetadata(blob:Blob):Promise<Blob>{
  if(blob.type!=='image/jpeg'||blob.size<4||blob.size>180*1024)invalid()
  return new Blob([canonicalPreview(new Uint8Array(await blob.arrayBuffer()),true)],{type:'image/jpeg'})
}

/** A newly encoded 80×80 JPEG, not a resized display of an original.
 * Encrypted pixels cannot be attested by the server; this verifies the
 * payload on the receiving client before it is returned to the UI. */
export async function assertAssignmentPhotoPreview(blob:Blob,metadata?:MediaMetadata):Promise<void>{
  if(blob.type!=='image/jpeg'||blob.size<4||blob.size>ASSIGNMENT_PREVIEW_MAX_BYTES)
    throw Error('assignment.preview_invalid')
  if(metadata&&(metadata.fileName!==ASSIGNMENT_PREVIEW_FILENAME
    ||metadata.mime!=='image/jpeg'||metadata.plainBytes!==blob.size
    ||metadata.category!==undefined||metadata.description!==undefined
    ||metadata.gps!==undefined||metadata.coordinates!==undefined||metadata.tags!==undefined))
    throw Error('assignment.preview_invalid')
  canonicalPreview(new Uint8Array(await blob.arrayBuffer()),false)
  if(typeof createImageBitmap==='function'){
    const image=await createImageBitmap(blob)
    try{if(image.width!==80||image.height!==80)throw Error('assignment.preview_invalid')}
    finally{image.close()}
  }else{
    const image=new Image(),url=URL.createObjectURL(blob)
    try{
      await new Promise<void>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('assignment.preview_invalid')),8000)
        image.onload=()=>{clearTimeout(timer);resolve()}
        image.onerror=()=>{clearTimeout(timer);reject(Error('assignment.preview_invalid'))}
        image.src=url
      })
      if(image.naturalWidth!==80||image.naturalHeight!==80)throw Error('assignment.preview_invalid')
    }finally{image.onload=null;image.onerror=null;image.src='';URL.revokeObjectURL(url)}
  }
}

/** Decode one still frame, never play audio or expose the original URL to UI.
 * The result is subject to the same canonical JPEG validation as photo previews.
 * Session guard runs before drawing and after encoding; all exits revoke the URL. */
export async function makeAssignmentVideoStill(source:Blob,guard:()=>void):Promise<Blob>{
  if(!/^video\/(?:mp4|webm|quicktime)$/.test(source.type)
    ||source.size<1||source.size>128*1024*1024)invalid()
  guard()
  const video=document.createElement('video')
  video.muted=true;video.playsInline=true;video.preload='auto'
  const url=URL.createObjectURL(source)
  try{
    await new Promise<void>((resolve,reject)=>{
      let settled=false
      const finish=(error?:Error)=>{
        if(settled)return
        settled=true;clearTimeout(timer)
        video.onloadeddata=null;video.onerror=null
        if(error)reject(error);else resolve()
      }
      const timer=setTimeout(()=>finish(Error('assignment.preview_invalid')),8000)
      video.onloadeddata=()=>finish()
      video.onerror=()=>finish(Error('assignment.preview_invalid'))
      video.src=url
    })
    guard()
    const width=video.videoWidth,height=video.videoHeight
    if(width<1||height<1||width>16384||height>16384)invalid()
    const canvas=document.createElement('canvas')
    canvas.width=80;canvas.height=80
    const context=canvas.getContext('2d')
    if(!context)invalid()
    const crop=Math.min(width,height)
    context.drawImage(video,Math.floor((width-crop)/2),Math.floor((height-crop)/2),crop,crop,0,0,80,80)
    const result=await new Promise<Blob>((resolve,reject)=>{
      canvas.toBlob(blob=>blob?resolve(blob):reject(Error('assignment.preview_invalid')),'image/jpeg',0.68)
    })
    guard()
    return result
  }finally{
    video.onloadeddata=null;video.onerror=null
    video.removeAttribute('src');video.load();URL.revokeObjectURL(url)
  }
}

/** A type-only audio preview: no source bytes or private metadata enter this
 * function. It does not represent the audio's waveform or actual duration. */
export async function makeAssignmentAudioTile(guard:()=>void):Promise<Blob>{
  guard()
  const canvas=document.createElement('canvas')
  canvas.width=80;canvas.height=80
  const context=canvas.getContext('2d')
  if(!context)invalid()
  context.fillStyle='#242428';context.fillRect(0,0,80,80)
  context.fillStyle='#eeeeee'
  // Conventional music-note icon, deliberately independent of the recording.
  context.fillRect(47,17,5,39);context.fillRect(30,17,22,5)
  context.beginPath();context.ellipse(40,55,12,8,0,0,Math.PI*2);context.fill()
  const result=await new Promise<Blob>((resolve,reject)=>{
    canvas.toBlob(blob=>blob?resolve(blob):reject(Error('assignment.preview_invalid')),'image/jpeg',0.68)
  })
  guard()
  return result
}

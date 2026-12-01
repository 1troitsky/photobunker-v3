import type {MediaMetadata} from './media-crypto'

export const ASSIGNMENT_PREVIEW_FILENAME='preview.jpg'
export const ASSIGNMENT_PREVIEW_MAX_BYTES=65536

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
  const bytes=new Uint8Array(await blob.arrayBuffer())
  if(bytes[0]!==0xff||bytes[1]!==0xd8)throw Error('assignment.preview_invalid')
  let pos=2,found=false,scan=false
  while(pos+4<=bytes.length){
    if(bytes[pos++]!==0xff)throw Error('assignment.preview_invalid')
    while(bytes[pos]===0xff)pos++
    const marker=bytes[pos++]!
    if(marker===0xda){if(!found)throw Error('assignment.preview_invalid');scan=true;break}
    if(marker===0xd9||marker===0||marker===0xd8)throw Error('assignment.preview_invalid')
    const size=(bytes[pos]!<<8)|bytes[pos+1]!
    if(size<2||pos+size>bytes.length)throw Error('assignment.preview_invalid')
    if((marker>=0xe1&&marker<=0xef)||marker===0xfe)throw Error('assignment.preview_invalid')
    if(marker===0xe0&&(size!==16||String.fromCharCode(...bytes.slice(pos+2,pos+7))!=='JFIF\0'))
      throw Error('assignment.preview_invalid')
    if([0xc0,0xc1,0xc2].includes(marker)){
      if(found||size<8||((bytes[pos+3]!<<8)|bytes[pos+4]!)!==80
        ||((bytes[pos+5]!<<8)|bytes[pos+6]!)!==80)throw Error('assignment.preview_invalid')
      found=true
    }
    pos+=size
  }
  if(!found||!scan||bytes[bytes.length-2]!==0xff||bytes[bytes.length-1]!==0xd9)
    throw Error('assignment.preview_invalid')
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

export const PUBLIC_POLICY_FIELDS=['authorTeam','addedAt','modifiedAt','gps','description','tags','metadata'] as const
export type PublicPolicyField=typeof PUBLIC_POLICY_FIELDS[number]

export type PublicCardCoordinates=Readonly<{latitude:number;longitude:number}>

export type PublicCardFields=Readonly<{
  coordinates?:PublicCardCoordinates
  capturedAt?:number
  addedAt?:number
  modifiedAt?:number
  tags?:readonly string[]
  authorTeam?:string
  showDimensions?:true
}>

const fieldNames=new Set(['coordinates','capturedAt','addedAt','modifiedAt','tags','authorTeam','showDimensions'])
function invalid():never{throw Error('public_card.invalid_fields')}
function record(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value))invalid()
  return value as Record<string,unknown>
}

function validText(value:unknown,max:number):value is string{
  return typeof value==='string'&&value.length>0&&value.length<=max
    &&value===value.trim()&&!/[\x00-\x1f\x7f]/.test(value)
}

export function parsePublicCardFields(value:unknown):PublicCardFields{
  const fields=record(value)
  if(Object.keys(fields).some(key=>!fieldNames.has(key)))invalid()
  const result:{-readonly [K in keyof PublicCardFields]:PublicCardFields[K]}={}
  if('coordinates' in fields){
    const point=record(fields.coordinates)
    if(Object.keys(point).sort().join('|')!=='latitude|longitude'
      ||typeof point.latitude!=='number'||!Number.isFinite(point.latitude)||Math.abs(point.latitude)>90
      ||typeof point.longitude!=='number'||!Number.isFinite(point.longitude)||Math.abs(point.longitude)>180)invalid()
    result.coordinates={latitude:point.latitude,longitude:point.longitude}
  }
  for(const name of ['capturedAt','addedAt','modifiedAt'] as const){
    if(!(name in fields))continue
    const date=fields[name]
    if(typeof date!=='number'||!Number.isSafeInteger(date)||date<=0||date>253402300799999)invalid()
    result[name]=date
  }
  if('tags' in fields){
    const tags=fields.tags
    if(!Array.isArray(tags)||tags.length===0||tags.length>30||!tags.every(tag=>validText(tag,48)))invalid()
    result.tags=[...tags]
  }
  if('authorTeam' in fields){
    if(!validText(fields.authorTeam,120))invalid()
    result.authorTeam=fields.authorTeam
  }
  if('showDimensions' in fields){
    if(fields.showDimensions!==true)invalid()
    result.showDimensions=true
  }
  return result
}

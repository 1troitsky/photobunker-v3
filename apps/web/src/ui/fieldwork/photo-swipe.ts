export type SwipePoint = Readonly<{identifier:number;clientX:number;clientY:number}>
export type PhotoSwipe = 'previous'|'next'|'dismiss'

/** One finger, one gesture. Pinch, cancellation and unmatched touch identifiers
 * must never navigate an authenticated media viewer. */
export function createPhotoSwipe(){
  let origin:SwipePoint|null=null
  return {
    start(touches:ArrayLike<SwipePoint>):void{
      const touch=touches.length===1?touches[0]:undefined
      origin=touch?{identifier:touch.identifier,clientX:touch.clientX,clientY:touch.clientY}:null
    },
    move(touches:ArrayLike<SwipePoint>):void{
      if(touches.length!==1||touches[0]?.identifier!==origin?.identifier)origin=null
    },
    cancel():void{origin=null},
    end(changed:ArrayLike<SwipePoint>,remaining:number,allowDismiss:boolean):PhotoSwipe|null{
      const start=origin
      origin=null
      const finish=changed.length===1?changed[0]:undefined
      if(!start||!finish||remaining!==0||finish.identifier!==start.identifier)return null
      const dx=finish.clientX-start.clientX,dy=finish.clientY-start.clientY
      if(Math.abs(dx)>75&&Math.abs(dx)>Math.abs(dy)*1.4)return dx>0?'previous':'next'
      if(allowDismiss&&Math.abs(dy)>100&&Math.abs(dy)>Math.abs(dx)*1.4)return 'dismiss'
      return null
    },
  }
}

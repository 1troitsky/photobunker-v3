import {describe,expect,it} from 'vitest'
import {createPhotoSwipe} from './photo-swipe'

const finger=(identifier:number,clientX:number,clientY:number)=>({identifier,clientX,clientY})
describe('photo swipe recognition',()=>{
  it('navigates once in the intended direction',()=>{
    const swipe=createPhotoSwipe()
    swipe.start([finger(1,150,100)])
    expect(swipe.end([finger(1,55,104)],0,false)).toBe('next')
    expect(swipe.end([finger(1,55,104)],0,false)).toBeNull()
    swipe.start([finger(2,50,100)])
    expect(swipe.end([finger(2,150,90)],0,false)).toBe('previous')
  })
  it('does not interpret taps, diagonal or ordinary vertical scrolling as navigation',()=>{
    const swipe=createPhotoSwipe()
    for(const [x,y] of [[102,102],[180,180],[104,240]]){
      swipe.start([finger(1,100,100)])
      expect(swipe.end([finger(1,x!,y!)],0,false)).toBeNull()
    }
  })
  it('dismisses only when fullscreen dismissal is allowed',()=>{
    const swipe=createPhotoSwipe()
    swipe.start([finger(1,100,100)])
    expect(swipe.end([finger(1,101,230)],0,true)).toBe('dismiss')
  })
  it('discards canceled and unmatched touches',()=>{
    const swipe=createPhotoSwipe()
    swipe.start([finger(1,150,100)])
    swipe.cancel()
    expect(swipe.end([finger(1,0,100)],0,true)).toBeNull()
    swipe.start([finger(1,150,100)])
    expect(swipe.end([finger(2,0,100)],0,true)).toBeNull()
  })
  it('never turns a pinch or remaining finger into a swipe',()=>{
    const swipe=createPhotoSwipe()
    swipe.start([finger(1,150,100)])
    swipe.move([finger(1,140,100),finger(2,160,110)])
    swipe.move([finger(1,30,100)])
    expect(swipe.end([finger(1,0,100)],0,true)).toBeNull()
    swipe.start([finger(1,150,100),finger(2,160,110)])
    expect(swipe.end([finger(1,0,100)],1,true)).toBeNull()
    swipe.start([finger(1,150,100)])
    expect(swipe.end([finger(1,0,100)],1,true)).toBeNull()
  })
})

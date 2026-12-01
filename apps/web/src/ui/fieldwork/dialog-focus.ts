import {nextTick,onBeforeUnmount,onDeactivated,watch,type Ref} from 'vue'

const focusableSelector='a[href],button,input,select,textarea,[tabindex],[contenteditable="true"]'

export function dialogTabStops(dialog:HTMLElement):HTMLElement[]{
  return Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter(el=>
    el.tabIndex>=0&&!el.matches(':disabled')&&!el.closest('[hidden],[inert],[aria-hidden="true"]')&&
    el.getClientRects().length>0&&getComputedStyle(el).visibility==='visible')
}

export function containDialogTab(event:KeyboardEvent):void{
  if(event.key!=='Tab'||!(event.currentTarget instanceof HTMLElement))return
  const dialog=event.currentTarget
  const stops=dialogTabStops(dialog)
  const first=stops[0],last=stops[stops.length-1]
  if(!first||!last){event.preventDefault();dialog.focus({preventScroll:true});return}
  const active=document.activeElement
  if(!stops.some(el=>el===active)){
    event.preventDefault();(event.shiftKey?last:first).focus()
  }else if(event.shiftKey&&active===first){
    event.preventDefault();last.focus()
  }else if(!event.shiftKey&&active===last){
    event.preventDefault();first.focus()
  }
}

/** Enter and restore focus without delaying unmount, keeping prior private DOM,
 * intercepting routing, or persisting any state. One owner per dialog stack. */
export function useDialogFocus(
  kind:Readonly<Ref<string|null>>,
  root:Readonly<Ref<HTMLElement|null>>,
):{rememberOpener:(element:EventTarget|null)=>void;onDialogKeydown:(event:KeyboardEvent)=>void}{
  let opener:HTMLElement|null=null
  let revision=0
  function rememberOpener(element:EventTarget|null):void{
    if(!kind.value&&element instanceof HTMLElement)opener=element
  }
  watch(kind,(current,previous)=>{
    const token=++revision
    if(current&&!previous&&!opener&&document.activeElement instanceof HTMLElement
      &&document.activeElement!==document.body)opener=document.activeElement
    void nextTick(()=>{
      if(token!==revision||!root.value?.isConnected)return
      if(current){
        const dialog=Array.from(root.value.querySelectorAll<HTMLElement>('[data-assignment-sheet]'))
          .find(el=>el.dataset.assignmentSheet===current)
        if(!dialog)return
        const first=dialogTabStops(dialog)[0]
        ;(first??dialog).focus({preventScroll:true})
      }else{
        const target=opener
        opener=null
        if(target?.isConnected&&!target.matches(':disabled'))target.focus({preventScroll:true})
      }
    })
  })
  function releaseFocus():void{revision++;opener=null}
  onDeactivated(releaseFocus)
  onBeforeUnmount(releaseFocus)
  return {rememberOpener,onDialogKeydown:containDialogTab}
}

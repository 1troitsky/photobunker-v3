// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {createApp,defineComponent,h,nextTick,ref,type App} from 'vue'
import {containDialogTab,dialogTabStops,useDialogFocus} from './dialog-focus'

let host:HTMLElement
let app:App|undefined
beforeEach(()=>{
  host=document.createElement('div')
  document.body.append(host)
  // JSDOM does not lay out elements. Simulate visible controls only.
  vi.spyOn(HTMLElement.prototype,'getClientRects').mockImplementation(function(this:HTMLElement){
    return {length:this.closest('[hidden]')?0:1} as DOMRectList
  })
})
afterEach(()=>{app?.unmount();app=undefined;host.remove();vi.restoreAllMocks()})

describe('dialog focus lifecycle',()=>{
  it('excludes hidden, inert, disabled and negative tabindex controls',()=>{
    host.innerHTML='<section><button id="first">First</button><button disabled>Disabled</button><div hidden><button>Hidden</button></div><div inert><button>Inert</button></div><button tabindex="-1">Skip</button><a href="#ok" id="last">Last</a></section>'
    expect(dialogTabStops(host.querySelector('section')!).map(el=>el.id)).toEqual(['first','last'])
  })
  it('wraps Tab and Shift+Tab within the sheet',()=>{
    host.innerHTML='<section tabindex="-1"><button id="first">First</button><button id="last">Last</button></section>'
    const dialog=host.querySelector('section')!
    dialog.addEventListener('keydown',containDialogTab)
    const first=host.querySelector<HTMLButtonElement>('#first')!,last=host.querySelector<HTMLButtonElement>('#last')!
    last.focus()
    const forward=new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true})
    last.dispatchEvent(forward)
    expect(forward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(first)
    const backward=new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true})
    first.dispatchEvent(backward)
    expect(backward.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(last)
  })
  it('keeps the original opener across sheet switches and restores it on close',async()=>{
    const kind=ref<string|null>(null)
    app=createApp(defineComponent({setup(){
      const root=ref<HTMLElement|null>(null)
      const {rememberOpener}=useDialogFocus(kind,root)
      return ()=>h('div',{ref:root},[
        h('button',{id:'opener',onClick:(e:MouseEvent)=>{rememberOpener(e.currentTarget);kind.value='menu'}},'Open'),
        kind.value?h('section',{'data-assignment-sheet':kind.value,tabindex:-1,key:kind.value},
          [h('button',{id:'close'},'Close')]):null
      ])
    }}))
    app.mount(host)
    const opener=host.querySelector<HTMLButtonElement>('#opener')!
    opener.click()
    await nextTick();await nextTick()
    expect(document.activeElement?.id).toBe('close')
    kind.value='detail'
    await nextTick();await nextTick()
    expect(document.activeElement?.id).toBe('close')
    kind.value=null
    await nextTick();await nextTick()
    expect(document.activeElement).toBe(opener)
  })
})

import {describe,expect,it} from 'vitest'
import {createDockTabMemory,dockRoot} from './dock-tab-memory'

function route(fullPath:string){
  return {fullPath,path:fullPath.split(/[?#]/u,1)[0]!}
}
const photo='/browser/file/photo/00000000-0000-4000-8000-000000000001'
const next='/browser/file/photo/00000000-0000-4000-8000-000000000002'
function memory(){
  const tabs=createDockTabMemory()
  tabs.setEnabled(true)
  return tabs
}
describe('independent Dock navigation',()=>{
  it('resumes the last confirmed location of each tab, including its query',()=>{
    const tabs=memory(),browser=route('/browser?assignmentId=opaque'),settings=route('/settings'),appearance=route('/settings/appearance'),contacts=route('/contacts?tab=contacts')
    tabs.record(browser)
    tabs.record(route(photo),browser)
    tabs.record(settings,route(photo))
    tabs.record(appearance,settings)
    tabs.record(contacts,appearance)
    expect(tabs.destination('/browser')).toBe(photo)
    expect(tabs.destination('/settings')).toBe('/settings/appearance')
    expect(tabs.destination('/contacts')).toBe(contacts.fullPath)
    tabs.record(route(photo),contacts)
    expect(tabs.parent(route(photo))).toBe(browser.fullPath)
    tabs.record(browser,route(photo))
    expect(tabs.destination('/browser')).toBe(browser.fullPath)
    expect(tabs.parent(browser)).toBeNull()
    expect(tabs.destination('/settings')).toBe(appearance.fullPath)
  })
  it('retains nested Settings history despite a switch to another tab',()=>{
    const tabs=memory(),root=route('/settings'),search=route('/settings/search?q=language'),appearance=route('/settings/appearance'),camera=route('/camera')
    tabs.record(root);tabs.record(search,root);tabs.record(appearance,search)
    tabs.record(camera,appearance);tabs.record(appearance,camera)
    expect(tabs.parent(appearance)).toBe(search.fullPath)
    tabs.record(search,appearance)
    expect(tabs.parent(search)).toBe(root.fullPath)
  })
  it('does not make a new back level for adjacent Viewer files',()=>{
    const tabs=memory(),root=route('/browser')
    tabs.record(root);tabs.record(route(photo),root);tabs.record(route(next),route(photo))
    expect(tabs.destination('/browser')).toBe(next)
    expect(tabs.parent(route(next))).toBe('/browser')
    tabs.record(route(next+'/edit'),route(next))
    expect(tabs.parent(route(next+'/edit'))).toBe(next)
  })
  it('updates query-only navigation without adding a level',()=>{
    const tabs=memory(),root=route('/settings'),search=route('/settings/search?q=a'),changed=route('/settings/search?q=b')
    tabs.record(root);tabs.record(search,root);tabs.record(changed,search)
    expect(tabs.parent(changed)).toBe(root.fullPath)
    expect(tabs.destination('/settings')).toBe(changed.fullPath)
  })
  it('clears all private routes and view state when locked; rejects stale writes after unlock',()=>{
    const tabs=memory(),lease=tabs.lease()
    tabs.record(route(photo))
    tabs.save(lease,'assignments',{filter:'finished',sorting:'files',search:'local text',showSearch:true,detailId:null,scrollTop:123})
    expect(tabs.read(lease,'assignments')?.scrollTop).toBe(123)
    tabs.setEnabled(false)
    expect(tabs.destination('/browser')).toBeNull()
    expect(tabs.read(lease,'assignments')).toBeUndefined()
    tabs.setEnabled(true)
    tabs.save(lease,'camera',{route:'/camera',mode:'video'})
    expect(tabs.read(tabs.lease(),'camera')).toBeUndefined()
    expect(tabs.destination('/browser')).toBeNull()
  })
  it('does not register public, welcome or unrelated paths as Dock tabs',()=>{
    const tabs=memory()
    for(const path of ['/p/token','/welcome','/install','/settings-other','/camera-other']){
      expect(dockRoot(path)).toBeNull()
      tabs.record(route(path))
      expect(tabs.destination(path)).toBeNull()
    }
  })
})

describe('explicit Dock suspension',()=>{
  it('recognizes only the exact cross-section click and expires the intent',()=>{
    const tabs=memory(),editor=route('/settings/profile/edit'),browser=route('/browser'),camera=route('/camera')
    const finish=tabs.beginSwitch(editor,browser)
    expect(tabs.isSwitch(editor,browser)).toBe(true)
    expect(tabs.isSwitch(editor,camera)).toBe(false)
    expect(tabs.isSwitch(route('/settings'),browser)).toBe(false)
    finish()
    expect(tabs.isSwitch(editor,browser)).toBe(false)
  })
  it('rejects same-section navigation and clears suspended drafts on lock',()=>{
    const tabs=memory(),lease=tabs.lease(),editor=route('/settings/appearance'),browser=route('/browser')
    tabs.beginSwitch(editor,route('/settings'))
    expect(tabs.isSwitch(editor,route('/settings'))).toBe(false)
    const finish=tabs.beginSwitch(editor,browser)
    tabs.save(lease,'appearance',{route:editor.fullPath,dock:['assignments','browser','settings'],
      launch:'tasks',visual:{theme:'dark',accent:'green',size:'normal',language:'ru'},baseline:'saved',scrollTop:100})
    tabs.setEnabled(false)
    tabs.setEnabled(true)
    expect(tabs.isSwitch(editor,browser)).toBe(false)
    expect(tabs.take(tabs.lease(),'appearance')).toBeUndefined()
    finish()
  })
  it('takes a suspended draft once; old switch completion cannot clear a newer intent',()=>{
    const tabs=memory(),lease=tabs.lease(),editor=route('/settings/profile/edit'),browser=route('/browser'),camera=route('/camera')
    const first=tabs.beginSwitch(editor,browser)
    const second=tabs.beginSwitch(editor,camera)
    first()
    expect(tabs.isSwitch(editor,camera)).toBe(true)
    const baseline={version:1,name:'',username:'',about:'',cardVisibility:'nobody',teamsVisibility:'nobody',presenceVisibility:'nobody'} as const
    tabs.save(lease,'profileEdit',{draft:{...baseline,name:'unsaved'},baseline:{...baseline},scrollTop:120})
    expect(tabs.take(lease,'profileEdit')?.draft.name).toBe('unsaved')
    expect(tabs.take(lease,'profileEdit')).toBeUndefined()
    second()
    expect(tabs.isSwitch(editor,camera)).toBe(false)
  })
})

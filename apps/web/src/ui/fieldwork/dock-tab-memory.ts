import type {CatalogFilter,CatalogSort,CatalogView} from '../../features/browser/application/catalog'
import type {DockId} from './dock-preferences'
import type {LaunchPage} from './appearance-preferences'
import type {VisualPreferences} from './visual-preferences'
import type {Profile} from '../../features/profile/application/local-profile'
import type {EditorDraft} from '../../features/assignments/application/assignment-editor-model'
import type {ScheduleEditorDraft} from '../../features/assignments/application/schedule-editor'
import type {RetentionDraft} from '../../features/assignments/application/retention-editor'
import type {PublicPolicyDraft} from '../../features/media/application/public-card-policy'
import type {PrivateAssignmentV2,PrivateAssignmentV3,PrivateAssignmentV4} from '../../features/assignments/infrastructure/assignment-crypto'

const roots=['/assignments','/browser','/camera','/contacts','/settings','/notifications','/messages'] as const
export type DockRoot=typeof roots[number]
export type TabRoute=Readonly<{path:string;fullPath:string}>

export function dockRoot(path:string):DockRoot|null{
  return roots.find(root=>path===root||
    (root!=='/camera'&&root!=='/contacts'&&root!=='/messages'&&path.startsWith(root+'/')))??null
}

type BrowserTabState={
  route:string;filter:CatalogFilter;sort:CatalogSort;view:CatalogView;treeExpanded:string[];
  search:string;searchOpen:boolean;searchFolderScope:'current'|'selected'|'all';
  searchSelectedFolder:string|null;folderId:string|null;archiveTab:'all'|'archive';
  primarySection:'all'|'personal'|'assignments';scrollTop:number
}
export type AssignmentCreateDraft={
  route:string;tab:'main'|'files'|'people'|'rules';teamId:string|null;publicPolicy:PublicPolicyDraft;
  title:string;instructions:string;photoInstructions:string;goal:string;
  cameraPreset?:import('../../features/assignments/domain/assignment-camera-preset').AssignmentCameraPreset|null
  allowImport?:boolean;numberFiles?:boolean;allowEdit?:boolean;replaceOriginal?:boolean;allowShare?:boolean;viewMode?:import('../../features/assignments/domain/assignment-file-access').AssignmentViewMode
  photo?:boolean;video:boolean;audio:boolean;videoGoal:string;audioGoal:string;videoInstructions:string;audioInstructions:string;
  openedAt:number;hasFinish:boolean;endsAt:string;startsAt:string;blockBefore:boolean;blockAfter:boolean;
  retention:RetentionDraft;categoryRequired:boolean;categoriesEnabled:boolean;categories:string;
  tagsEnabled:boolean;tags:string;descriptionEnabled:boolean;descriptionMin:number;gpsRequired:boolean;
  scrollTop:number
}
export type AssignmentEditDraft={
  route:string;assignmentId:string;tab:'main'|'files'|'people'|'rules';
  policy:EditorDraft;schedule:ScheduleEditorDraft;retention:RetentionDraft;
  privateForm:PrivateAssignmentV2|PrivateAssignmentV3|PrivateAssignmentV4;publicPolicy:PublicPolicyDraft;
  policyRevision:number|null;privateRevision:number|null;scheduleRevision:number|null;retentionRevision:number|null;
  previewBaseline:string;previewRevision:number;previewHash:string;
  hasFinish:boolean;categoriesEnabled:boolean;tagsEnabled:boolean;descriptionEnabled:boolean;
  scrollTop:number
}
type ViewState={
  assignments:{filter:'all'|'active'|'finished';sorting:'created'|'files'|'deadline';search:string;showSearch:boolean;detailId:string|null;scrollTop:number}
  browser:BrowserTabState
  contacts:{route:string;query:string;teamId:string|null;contactId:string|null;scrollTop:number}
  notifications:{tab:'all'|'unread';expanded:string|null;scrollTop:number}
  camera:{route:string;mode:'photo'|'video'|'audio'}
  appearance:{route:string;dock:DockId[];launch:LaunchPage;visual:VisualPreferences;baseline:string;scrollTop:number}
  profileEdit:{draft:Profile;baseline:Profile;scrollTop:number}
  assignmentCreate:AssignmentCreateDraft
  assignmentEdit:AssignmentEditDraft
  settingsHome:{route:string;scrollTop:number}
}

/** Tab-local UI memory only. No DOM, decrypted files, ACL proof, draft
 * operations, camera streams, or durable storage. Cleared at trust boundary. */
export function createDockTabMemory(){
  const stacks=new Map<DockRoot,TabRoute[]>()
  const views:Partial<ViewState>={}
  let enabled=false
  let generation=0
  let switchIntent:{from:string;to:string;generation:number}|null=null
  function clear():void{
    generation++
    switchIntent=null
    stacks.clear()
    for(const key of Object.keys(views) as (keyof ViewState)[])delete views[key]
  }
  function setEnabled(value:boolean):void{
    enabled=value
    if(!value)clear()
  }
  function record(to:TabRoute,from?:TabRoute):void{
    if(!enabled)return
    const root=dockRoot(to.path)
    if(!root)return
    const stack=stacks.get(root)??[]
    const last=stack.at(-1)
    const entry={path:to.path,fullPath:to.fullPath}
    if(last?.fullPath===entry.fullPath)return
    if(last?.path===entry.path){stack[stack.length-1]=entry;stacks.set(root,stack);return}
    const existing=stack.findIndex(item=>item.fullPath===entry.fullPath)
    if(existing>=0){stacks.set(root,stack.slice(0,existing+1));return}
    if(to.path===root){stacks.set(root,[entry]);return}
    if(!from||dockRoot(from.path)!==root){stacks.set(root,[entry]);return}
    // Viewer next/previous is a replace within a single logical level.
    if(root==='/browser'&&last?.path.startsWith('/browser/file/')&&
      !last.path.endsWith('/edit')&&entry.path.startsWith('/browser/file/')&&!entry.path.endsWith('/edit')){
      stack[stack.length-1]=entry
    }else stack.push(entry)
    stacks.set(root,stack.slice(-16))
  }
  function destination(root:string):string|null{
    const section=dockRoot(root)
    return enabled&&section===root?stacks.get(section)?.at(-1)?.fullPath??null:null
  }
  function parent(route:TabRoute):string|null{
    const root=dockRoot(route.path)
    if(!enabled||!root||route.path===root)return null
    const stack=stacks.get(root)
    if(!stack||stack.at(-1)?.fullPath!==route.fullPath)return null
    return stack.at(-2)?.fullPath??null
  }
  function beginSwitch(from:TabRoute,to:TabRoute):()=>void{
    const source=dockRoot(from.path),target=dockRoot(to.path)
    if(!enabled||!source||!target||source===target)return ()=>{}
    const intent={from:from.fullPath,to:to.fullPath,generation}
    switchIntent=intent
    return ()=>{if(switchIntent===intent)switchIntent=null}
  }
  function isSwitch(from:TabRoute,to:TabRoute):boolean{
    return enabled&&switchIntent?.generation===generation&&switchIntent.from===from.fullPath&&switchIntent.to===to.fullPath
  }
  function lease():number{return generation}
  function valid(token:number):boolean{return enabled&&token===generation}
  function save<K extends keyof ViewState>(token:number,key:K,state:ViewState[K]):void{
    if(valid(token))views[key]=state
  }
  function read<K extends keyof ViewState>(token:number,key:K):ViewState[K]|undefined{
    return valid(token)?views[key]:undefined
  }
  function take<K extends keyof ViewState>(token:number,key:K):ViewState[K]|undefined{
    if(!valid(token))return undefined
    const state=views[key]
    delete views[key]
    return state
  }
  return {clear,setEnabled,record,destination,parent,lease,valid,save,read,take,beginSwitch,isSwitch}
}
export const dockTabMemory=createDockTabMemory()

export function dockScrollTop():number{
  return document.querySelector<HTMLElement>('.shell-main')?.scrollTop??0
}
export function restoreDockScroll(top:number):void{
  const main=document.querySelector<HTMLElement>('.shell-main')
  if(main)main.scrollTop=Math.max(0,top)
}

/** Restore progressively as encrypted local data renders, not after all HTTP
 * requests finish. User interaction cancels pending restoration immediately. */
export function beginDockScrollRestore(top:number,isCurrent:()=>boolean){
  const main=document.querySelector<HTMLElement>('.shell-main')
  let stopped=false
  let observer:ResizeObserver|undefined
  const target=Number.isFinite(top)?Math.max(0,top):0
  function stop():void{
    if(stopped)return
    stopped=true
    observer?.disconnect()
    main?.removeEventListener('pointerdown',stop,true)
    main?.removeEventListener('touchstart',stop,true)
    main?.removeEventListener('wheel',stop,true)
    document.removeEventListener('keydown',stop,true)
  }
  function attempt():void{
    if(stopped)return
    if(!main?.isConnected||!isCurrent()){stop();return}
    const max=Math.max(0,main.scrollHeight-main.clientHeight)
    main.scrollTop=Math.min(target,max)
    if(max>=target)stop()
  }
  if(main){
    main.addEventListener('pointerdown',stop,true)
    main.addEventListener('touchstart',stop,{capture:true,passive:true})
    main.addEventListener('wheel',stop,{capture:true,passive:true})
    document.addEventListener('keydown',stop,true)
    if(typeof ResizeObserver!=='undefined'){
      observer=new ResizeObserver(attempt)
      observer.observe(main)
      for(const child of Array.from(main.children))observer.observe(child)
    }
    attempt()
  }
  return {cancel:stop,finish:()=>{attempt();stop()}}
}

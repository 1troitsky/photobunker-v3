// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, markRaw, nextTick, reactive, watch, type App } from 'vue'
import { activeSession, type Session } from '../features/identity/application/session'
import CaptureView from './CaptureView.vue'
import {cameraShellActions} from '../features/media/application/camera-shell-actions'
import {cameraLocationScope,locationEnabled,setLocationEnabled,startGrantedLocation,stopLocation} from '../features/media/application/camera-location'

const mocks = vi.hoisted(() => ({
  capture: vi.fn(), policies: vi.fn(), server: vi.fn(), binding: vi.fn(),
  mediaEnqueue: vi.fn(), mediaIntent: vi.fn(),
  draftCreate:vi.fn(),draftAppend:vi.fn(),draftSeal:vi.fn(),
  draftRead:vi.fn(),draftDelete:vi.fn(),draftInterrupt:vi.fn(),
  draftList:vi.fn(),draftPurge:vi.fn(),draftPrivateReview:vi.fn(),
  draftRecover:vi.fn(),leaseAcquire:vi.fn(),
  requiredGps:false,requiredCategory:false,
  allowedCategories:[] as string[],
  privateCache: vi.fn(), verifyPolicy: vi.fn(), privateScope: vi.fn(),
  allowedMedia: ['photo'] as string[],
  route: {query: {} as Record<string, string>},
  presetDestination:'p1' as 'p1'|'p2',
  presetChange:vi.fn(),
  presetZoom:1,presetTorch:false,presetGpsTracking:false,
}))
vi.mock('vue-router', () => ({
  onBeforeRouteLeave:vi.fn(),
  useRoute: () => mocks.route,
  useRouter: () => ({replace:vi.fn()}),
  RouterLink: {template: '<a><slot /></a>'},
}))
vi.mock('../features/photo-sync/application/p1-photo', () => ({captureEncrypted: mocks.capture}))
// Camera tests choose an encrypted, device-local preset internally; the
// accepted Fieldwork UI must never expose P1/P2 storage implementation IDs.
vi.mock('../features/media/application/camera-presets',async importOriginal=>{
  const actual=await importOriginal<typeof import('../features/media/application/camera-presets')>()
  return {...actual,changeCameraPreset:mocks.presetChange,
    loadCameraPresetCatalog:vi.fn(async()=>{
    const catalog=actual.defaultCameraPresetCatalog()
    catalog.presets[0]!.settings.photoStorage=mocks.presetDestination
    catalog.presets[0]!.settings.photoZoom=mocks.presetZoom
    catalog.presets[0]!.settings.torchEnabled=mocks.presetTorch
    catalog.presets[0]!.settings.gpsTrackingEnabled=mocks.presetGpsTracking
    return catalog
  })}
})
vi.mock('../features/media/application/media-outbox', () => ({enqueueEncryptedMedia: mocks.mediaEnqueue}))
vi.mock('../features/media/application/recording-writer-lease',()=>({
  acquireCameraWriterLease:mocks.leaseAcquire,
}))
vi.mock('../features/media/application/recording-encrypted-journal',()=>({
  createEncryptedRecordingDraft:mocks.draftCreate,
  appendEncryptedRecordingSegment:mocks.draftAppend,
  sealEncryptedRecordingDraft:mocks.draftSeal,
  readCompletedEncryptedRecording:mocks.draftRead,
  deleteEncryptedRecordingDraft:mocks.draftDelete,
  interruptEncryptedRecordingDraft:mocks.draftInterrupt,
  listEncryptedRecordingDrafts:mocks.draftList,
  purgeExpiredEncryptedRecordingDrafts:mocks.draftPurge,
  readEncryptedRecordingForPrivateReview:mocks.draftPrivateReview,
  recoverAbandonedEncryptedRecordingDraft:mocks.draftRecover,
}))
vi.mock('../features/assignments/application/assignment-outbox', () => ({
  listServerAssignments: mocks.server, listAllServerAssignments: mocks.server,
  listVerifiedCapturePolicies: mocks.policies,
  signedCaptureBinding: mocks.binding,
  signedAllowedAssignmentMedia: () => mocks.allowedMedia,
  readCachedPrivateAssignment: mocks.privateCache,
  verifySignedAssignmentPolicy: mocks.verifyPolicy,
  assignmentPrivateCacheScope: mocks.privateScope,
  signedMediaCaptureIntent: mocks.mediaIntent,
  signedAdvancedRequirements: () => ({allowedCategories:mocks.allowedCategories,requiredTags:[]}),
  signedPolicyRequirements: () => ({
    requiredCategory:mocks.requiredCategory,descriptionMinLength:0,requiredGps:mocks.requiredGps,
  }),
  signedMediaRequirements: () => ({
    requiredCategory:mocks.requiredCategory,descriptionMinLength:0,requiredGps:mocks.requiredGps,
  }),
}))

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {resolve = yes; reject = no})
  return {promise, resolve, reject}
}
function identity(): Session {
  return {
    accountId: 'account-a', deviceId: 'device-a', online: false,
    device: {accountId: 'account-a', deviceId: 'device-a', deviceSpki: 'device-public',
      deviceKey: {} as CryptoKey, encryptionKey: {} as CryptoKey, envelope: {}},
    pkg: {v: 2, accountId: 'account-a', accountSpki: 'account-public', accountPkcs8: 'private-fixture',
      akek: 'wrap-fixture', signingKeyId: 'signing-id', wrappingKeyId: 'wrapping-id', revision: 1},
  } as Session
}
function media() {
  const listeners = new Set<() => void>()
  const track = {
    readyState: 'live',
    stop: vi.fn(() => {track.readyState = 'ended'}),
    addEventListener: vi.fn((type: string, listener: () => void) => {
      if(type==='ended')listeners.add(listener)
    }),
    removeEventListener: vi.fn((type: string, listener: () => void) => {
      if(type==='ended')listeners.delete(listener)
    }),
  }
  const emitEnded = () => {
    track.readyState='ended'
    for(const listener of [...listeners])listener()
  }
  return {stream: markRaw({getTracks: () => [track]}) as unknown as MediaStream,
    track,emitEnded}
}
async function settle() { for (let i = 0; i < 8; i++) {await Promise.resolve(); await nextTick()} }
let app: App | undefined
let host: HTMLDivElement
let requests: ReturnType<typeof deferred<MediaStream>>[]
let getUserMedia: ReturnType<typeof vi.fn>
let play = vi.fn<() => Promise<void>>()
function button(text: string): HTMLButtonElement {
  return [...document.querySelectorAll('button')].find(el =>
    el.getAttribute('aria-label')===text||el.textContent?.trim()===text)!
}
function selectMode(mode:'photo'|'video'|'audio'):void{
  const tab=host.querySelector<HTMLButtonElement>(`[data-testid="camera-mode-tab-${mode}"]`)
  if(!tab)throw Error('Camera mode tab not mounted: '+mode)
  tab.click()
}
async function openCameraPanel(panel:'settings'|'assignment'):Promise<void>{
  host.querySelector<HTMLButtonElement>(`[data-testid="camera-open-${panel}"]`)!.click()
  await settle()
}
async function closeCameraPanel():Promise<void>{
  document.querySelector<HTMLButtonElement>('[data-testid="camera-sheet-close"]')!.click()
  await settle()
}
async function mount(session = identity()) {
  activeSession.value = session
  host = document.createElement('div'); document.body.append(host)
  app = createApp(CaptureView); app.mount(host)
  await settle()
  return session
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.draftCreate.mockResolvedValue('00000000-0000-4000-8000-000000000001')
  mocks.draftAppend.mockResolvedValue(undefined)
  mocks.draftSeal.mockResolvedValue(undefined)
  mocks.draftRead.mockResolvedValue(new Blob([new Uint8Array(512)],{type:'audio/webm'}))
  mocks.draftDelete.mockResolvedValue(undefined)
  mocks.draftInterrupt.mockResolvedValue(undefined)
  mocks.draftList.mockResolvedValue([])
  mocks.draftPurge.mockResolvedValue(0)
  mocks.draftPrivateReview.mockResolvedValue(new Blob([new Uint8Array(201)],{type:'audio/webm'}))
  mocks.draftRecover.mockResolvedValue(undefined)
  mocks.leaseAcquire.mockResolvedValue(null)
  requests = []
  getUserMedia = vi.fn(() => {
    const request = deferred<MediaStream>(); requests.push(request); return request.promise
  })
  Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: {getUserMedia}})
  play = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play)
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {configurable: true, get() {return this.srcObject ? 640 : 0}})
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {configurable: true, get() {return this.srcObject ? 480 : 0}})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({drawImage: vi.fn()} as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(new Blob(['synthetic jpeg'], {type: 'image/jpeg'})))
  mocks.route.query = reactive({})
  mocks.requiredGps=false
  mocks.requiredCategory=false
  mocks.allowedCategories=[]
  mocks.mediaIntent.mockResolvedValue(undefined)
  Object.defineProperty(navigator,'permissions',{configurable:true,value:{
    query:vi.fn(async()=>({state:'granted',onchange:null})),
  }})
  mocks.policies.mockResolvedValue([])
  mocks.server.mockResolvedValue({items: []})
  mocks.binding.mockResolvedValue({assignmentId: 'assignment-a', policyRevision: 1})
  mocks.capture.mockResolvedValue({photoId: 'photo-fixture'})
  mocks.presetDestination='p1'
  mocks.presetChange.mockRejectedValue(Error('camera.preset_invalid'))
  mocks.presetZoom=1
  mocks.presetTorch=false
  mocks.presetGpsTracking=false
  mocks.allowedMedia = ['photo']
  mocks.privateCache.mockResolvedValue(null)
  mocks.verifyPolicy.mockResolvedValue(undefined)
  mocks.privateScope.mockImplementation((row: {privateRevision?: number}) => 'scope-' + (row.privateRevision ?? 1))
})
afterEach(async () => {
  app?.unmount(); app = undefined
  stopLocation()
  for (const request of requests) request.resolve(media().stream)
  await settle()
  host?.remove(); activeSession.value = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Fieldwork 1.2 camera controls preserve authenticated media ownership',()=>{
  it('opens read-only settings while media access is pending, then enables the live controls',async()=>{
    await mount()
    await openCameraPanel('settings')
    const panel=document.querySelector('[data-testid="camera-settings-panel"]')!
    expect(panel.querySelector('[role="status"]')?.textContent).toContain('Ожидаем доступ')
    expect(panel.querySelector('[data-testid="camera-preset-save"]')).toBeNull()
    expect(host.querySelector<HTMLButtonElement>('[data-testid="camera-open-assignment"]')!.disabled).toBe(true)
    requests[0]!.resolve(media().stream)
    await settle()
    expect(panel.querySelector('[data-testid="camera-preset-save"]')).not.toBeNull()
  })

  it('keeps inactive approved Camera sheets absent from the visible capture screen',async()=>{
    await mount()
    const details=()=>document.querySelector('[data-testid="camera-details"]')
    const settings=()=>document.querySelector('[data-testid="camera-settings-panel"]')
    const assignment=()=>document.querySelector('[data-testid="camera-assignment-panel"]')
    expect(details()).toBeNull()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    expect(settings()).not.toBeNull()
    expect(assignment()).toBeNull()
    await closeCameraPanel()
    expect(details()).toBeNull()
    await openCameraPanel('assignment')
    expect(assignment()).not.toBeNull()
    expect(settings()).toBeNull()
  })

  it('renders each approved photo crop in the live viewfinder without restarting capture',async()=>{
    const opened=media()
    await mount()
    requests[0]!.resolve(opened.stream)
    await settle()
    const finder=host.querySelector<HTMLElement>('[data-testid="camera-viewfinder"]')!
    await openCameraPanel('settings')
    const aspect=document.querySelector<HTMLSelectElement>('[data-testid="camera-photo-aspect"]')!
    for(const [value,css] of [
      ['4:3','4 / 3'],['1:1','1 / 1'],['3:2','3 / 2'],['16:9','16 / 9'],
    ] as const){
      aspect.value=value
      aspect.dispatchEvent(new Event('change',{bubbles:true}))
      await settle()
      expect(finder.style.aspectRatio).toBe(css)
    }
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(opened.track.stop).not.toHaveBeenCalled()
  })
  it('offers real zoom only for a live track with reported capabilities',async()=>{
    const opened=media()
    const apply=vi.fn().mockResolvedValue(undefined)
    const track=Object.assign(opened.track,{
      getCapabilities:()=>({zoom:{min:1,max:4,step:0.5}}),
      getSettings:()=>({zoom:1.5}),
      applyConstraints:apply,
    })
    const hardware=markRaw({
      getTracks:()=>[track],getVideoTracks:()=>[track],
    }) as unknown as MediaStream
    await mount()
    expect(document.querySelector('[data-testid="camera-photo-zoom"]')).toBeNull()
    requests[0]!.resolve(hardware)
    await settle()
    await openCameraPanel('settings')
    const slider=document.querySelector<HTMLInputElement>('[data-testid="camera-photo-zoom"]')!
    expect(slider).not.toBeNull()
    // Approved saved default is 1× and is applied through the native track.
    expect(slider.value).toBe('1')
    expect(slider.min).toBe('1')
    expect(slider.max).toBe('3')
    slider.value='2.5'
    slider.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    expect(apply).toHaveBeenCalledWith({advanced:[{zoom:2.5}]})
    expect(document.querySelector('[data-testid="camera-settings-panel"]')?.textContent).toContain('Масштаб 2.5×')
    expect(host.querySelector('[data-testid="camera-zoom-indicator"]')?.textContent).toContain('2.5×')
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(opened.track.stop).not.toHaveBeenCalled()
  })
  it('rejects failed zoom without displaying a fake success and hides stale hardware',async()=>{
    const opened=media()
    const apply=vi.fn().mockRejectedValue(new Error('hardware refused'))
    const track=Object.assign(opened.track,{
      getCapabilities:()=>({zoom:{min:1,max:3,step:0.5}}),
      getSettings:()=>({zoom:1}),
      applyConstraints:apply,
    })
    await mount()
    requests[0]!.resolve(markRaw({
      getTracks:()=>[track],getVideoTracks:()=>[track],
    }) as unknown as MediaStream)
    await settle()
    await openCameraPanel('settings')
    const slider=document.querySelector<HTMLInputElement>('[data-testid="camera-photo-zoom"]')!
    slider.value='2'
    slider.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    expect(slider.value).toBe('1')
    expect(document.querySelector('[data-testid="camera-settings-panel"]')?.textContent).toContain('Масштаб 1.0×')
    expect(host.textContent).toContain('Не удалось применить масштаб камеры.')
    expect(host.querySelector('[data-testid="camera-zoom-indicator"]')).toBeNull()
    opened.emitEnded() // Native track has already ended; stop() need not fire again.
    await settle()
    expect(opened.track.readyState).toBe('ended')
    expect(host.querySelector('video')!.srcObject).toBeNull()
    expect(document.querySelector('[data-testid="camera-photo-zoom"]')).toBeNull()
    expect(document.querySelector('[data-testid="camera-photo-zoom-unavailable"]')).not.toBeNull()
  })
  it('never captures from a stopped native track even before the browser emits ended',async()=>{
    const opened=media()
    await mount()
    requests[0]!.resolve(opened.stream)
    await settle()
    opened.track.stop() // Browser may defer the ended event for a revoked track.
    button('Сделать снимок').click()
    await settle()
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
  })
  it('fails closed after a native idle camera track ends, then retries only after permission action',async()=>{
    const opened=media()
    await mount()
    requests[0]!.resolve(opened.stream)
    await settle()
    expect(button('Сделать снимок').disabled).toBe(false)
    opened.emitEnded()
    await settle()
    expect(host.querySelector('video')!.srcObject).toBeNull()
    expect(button('Сделать снимок').disabled).toBe(true)
    expect(host.querySelector('[data-testid="camera-capture-error"]')?.textContent)
      .toContain('camera.stream_ended')
    button('Сделать снимок').click()
    await settle()
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    await openCameraPanel('settings')
    document.querySelector<HTMLButtonElement>('[data-testid="camera-permission-camera"]')!.click()
    await settle()
    const temporary=media()
    requests[1]!.resolve(temporary.stream)
    await settle()
    const recovered=media()
    requests[2]!.resolve(recovered.stream)
    await settle()
    expect(temporary.track.stop).toHaveBeenCalledTimes(1)
    expect(recovered.track.stop).not.toHaveBeenCalled()
    expect(host.querySelector('video')!.srcObject).toBe(recovered.stream)
    expect(button('Сделать снимок').disabled).toBe(false)
    expect(host.querySelector('[data-testid="camera-capture-error"]')).toBeNull()
  })
  it('offers photo-settings torch only with a live supported track and updates the Header consistently',async()=>{
    const opened=media()
    const apply=vi.fn().mockResolvedValue(undefined)
    const track=Object.assign(opened.track,{
      getCapabilities:()=>({torch:true}),applyConstraints:apply,
    })
    await mount()
    const unsupported=media()
    requests[0]!.resolve(unsupported.stream)
    await settle()
    await openCameraPanel('settings')
    expect(document.querySelector<HTMLInputElement>('[data-testid="camera-photo-torch"]')!.disabled).toBe(true)
    await closeCameraPanel()
    cameraShellActions.value?.flip()
    await settle()
    expect(unsupported.track.stop).toHaveBeenCalledOnce()
    requests[1]!.resolve(markRaw({getTracks:()=>[track],getVideoTracks:()=>[track]}) as unknown as MediaStream)
    await settle()
    await openCameraPanel('settings')
    const torch=document.querySelector<HTMLInputElement>('[data-testid="camera-photo-torch"]')!
    expect(torch.disabled).toBe(false)
    torch.click();await settle()
    expect(apply).toHaveBeenCalledWith({advanced:[{torch:true}]})
    expect(torch.checked).toBe(true)
    expect(cameraShellActions.value?.torchOn).toBe(true)
    torch.click();await settle()
    expect(apply).toHaveBeenLastCalledWith({advanced:[{torch:false}]})
    expect(torch.checked).toBe(false)
    expect(cameraShellActions.value?.torchOn).toBe(false)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(track.stop).not.toHaveBeenCalled()
  })
  it('cannot take a photo while a torch transition is still pending',async()=>{
    const opened=media(),pending=deferred<void>()
    const apply=vi.fn().mockImplementation(()=>pending.promise)
    const track=Object.assign(opened.track,{
      getCapabilities:()=>({torch:true}),applyConstraints:apply,
    })
    await mount()
    requests[0]!.resolve(markRaw({getTracks:()=>[track],getVideoTracks:()=>[track]}) as unknown as MediaStream)
    await settle()
    expect(button('Сделать снимок').disabled).toBe(false)
    cameraShellActions.value?.toggleTorch()
    await settle()
    expect(apply).toHaveBeenCalledWith({advanced:[{torch:true}]})
    expect(button('Сделать снимок').disabled).toBe(true)
    button('Сделать снимок').click()
    await settle()
    expect(mocks.capture).not.toHaveBeenCalled()
    pending.resolve();await settle()
    expect(button('Сделать снимок').disabled).toBe(false)
    expect(cameraShellActions.value?.torchOn).toBe(true)
  })
  it('reverts a rejected hardware torch toggle rather than claiming success',async()=>{
    const opened=media()
    const apply=vi.fn().mockRejectedValue(new Error('torch rejected'))
    const track=Object.assign(opened.track,{
      getCapabilities:()=>({torch:true}),applyConstraints:apply,
    })
    await mount()
    requests[0]!.resolve(markRaw({getTracks:()=>[track],getVideoTracks:()=>[track]}) as unknown as MediaStream)
    await settle()
    await openCameraPanel('settings')
    const torch=document.querySelector<HTMLInputElement>('[data-testid="camera-photo-torch"]')!
    torch.click();await settle()
    expect(apply).toHaveBeenCalledOnce()
    expect(torch.checked).toBe(false)
    expect(cameraShellActions.value?.torchOn).toBe(false)
    expect(host.textContent).toContain('Фонарик недоступен на этой камере.')
  })
  it('keeps the same live MediaStream while entering and exiting the full-screen blind cover',async()=>{
    const opened=media()
    await mount()
    requests[0]!.resolve(opened.stream)
    await settle()
    expect(cameraShellActions.value?.canBlind).toBe(true)
    expect(cameraShellActions.value?.canTorch).toBe(false)
    cameraShellActions.value?.toggleBlind()
    await settle()
    expect(document.querySelector('[data-testid="camera-blind-overlay"]')).not.toBeNull()
    expect(opened.track.stop).not.toHaveBeenCalled()
    cameraShellActions.value?.toggleBlind()
    await settle()
    expect(document.querySelector('[data-testid="camera-blind-overlay"]')).toBeNull()
    expect(opened.track.stop).not.toHaveBeenCalled()
  })
  it('requests camera and microphone separately and always stops permission-only tracks',async()=>{
    const live=media()
    await mount()
    requests[0]!.resolve(live.stream)
    await settle()
    await openCameraPanel('settings')
    button('Разрешить микрофон').click()
    await settle()
    expect(getUserMedia).toHaveBeenLastCalledWith({audio:true,video:false})
    const mic=media()
    requests[1]!.resolve(mic.stream)
    await settle()
    expect(mic.track.stop).toHaveBeenCalledOnce()
    expect(live.track.stop).not.toHaveBeenCalled()
    expect(document.querySelector('[data-testid="camera-permission-status"]')?.textContent)
      .toContain('Микрофон доступен')

    button('Разрешить камеру').click()
    await settle()
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio:false,video:{facingMode:{ideal:'environment'}},
    })
    const camera=media()
    requests[2]!.resolve(camera.stream)
    await settle()
    expect(camera.track.stop).toHaveBeenCalledOnce()
    expect(live.track.stop).not.toHaveBeenCalled()
  })
  it('restarts video without microphone immediately when video sound is disabled',async()=>{
    const opened=media()
    await mount()
    requests[0]!.resolve(opened.stream)
    await settle()
    selectMode('video')
    await settle()
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio:true,
      video:{facingMode:{ideal:'environment'},width:{ideal:1280}},
    })
    const videoSession=media()
    requests[1]!.resolve(videoSession.stream)
    await settle()
    await openCameraPanel('settings')
    const toggle=document.querySelector<HTMLInputElement>(
      '[data-testid="camera-video-audio"]')!
    expect(toggle.checked).toBe(true)
    toggle.checked=false
    toggle.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    expect(videoSession.track.stop).toHaveBeenCalledOnce()
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio:false,
      video:{facingMode:{ideal:'environment'},width:{ideal:1280}},
    })
  })
  it('switches facingMode only after stopping the prior stream, never during recording',async()=>{
    const opened=media()
    await mount()
    requests[0]!.resolve(opened.stream)
    await settle()
    expect(cameraShellActions.value?.canFlip).toBe(true)
    cameraShellActions.value?.flip()
    await settle()
    expect(opened.track.stop).toHaveBeenCalledOnce()
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio:false,
      video:{facingMode:{ideal:'user'},width:{ideal:1920}},
    })
  })
})

describe('Camera preset hydration preserves the selected encrypted media destination internally',()=>{
  it('keeps P2 MediaFile across same-key hydration without exposing a technical selector',async()=>{
    mocks.presetDestination='p2'
    mocks.mediaEnqueue.mockResolvedValue('media-enqueued-after-encryption')
    const session=await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    activeSession.value={
      ...session,online:true,
      device:{...session.device},pkg:{...session.pkg},
    }
    await settle()
    expect(host.querySelector('#camera-photo-storage')).toBeNull()
    button('Сделать снимок').click()
    await settle()
    expect(mocks.mediaEnqueue).toHaveBeenCalledTimes(1)
    expect(mocks.capture).not.toHaveBeenCalled()
  })
})

describe('Camera 1.2 preset selection owns stable device hydration, not wrapper identity',()=>{
  it('completes a pending encrypted preset save after same-key Session hydration',async()=>{
    const saved=deferred<import('../features/media/application/camera-presets').CameraPresetCatalog>()
    mocks.presetChange.mockReturnValue(saved.promise)
    const session=await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    const name=document.querySelector<HTMLInputElement>('[data-testid="camera-preset-name"]')!
    name.value='Hydrated preset';name.dispatchEvent(new Event('input',{bubbles:true}))
    await settle()
    document.querySelector<HTMLButtonElement>('[data-testid="camera-preset-save"]')!.click()
    await settle()
    expect(mocks.presetChange).toHaveBeenCalledOnce()
    expect(document.querySelector<HTMLButtonElement>('[data-testid="camera-preset-save"]')!.disabled).toBe(true)
    activeSession.value={...session,online:true,
      pkg:{...session.pkg},device:{...session.device}}
    await settle()
    const catalog={
      version:1 as const,selectedId:'default',
      presets:[{id:'default',name:'Hydrated preset',settings:{
        photoAspect:'4:3' as const,photoQuality:'high' as const,photoStorage:'p1' as const,
        videoQuality:'720p' as const,videoAudioEnabled:true,
        videoMaxSeconds:300,audioMaxSeconds:3000,audioTargetBitrate:128000 as const,
        gridVisible:false,gpsStatusVisible:true,
        photoZoom:1,torchEnabled:false,gpsTrackingEnabled:false,
      }}],
    }
    saved.resolve(catalog);await settle()
    expect(document.querySelector('[data-testid="camera-preset-status"]')?.textContent)
      .toContain('Пресет зашифрован и сохранён')
    expect(document.querySelector<HTMLButtonElement>('[data-testid="camera-preset-save"]')!.disabled).toBe(false)
  })
  it('does not apply a delayed A→B→A preset result to the new identity epoch',async()=>{
    const saved=deferred<import('../features/media/application/camera-presets').CameraPresetCatalog>()
    mocks.presetChange.mockReturnValue(saved.promise)
    const session=await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    document.querySelector<HTMLButtonElement>('[data-testid="camera-preset-save"]')!.click()
    await settle()
    const different={...session,accountId:'account-other',
      pkg:{...session.pkg,accountId:'account-other'}}
    activeSession.value=different;await settle()
    activeSession.value=session;await settle()
    saved.resolve({
      version:1,selectedId:'default',presets:[{
        id:'default',name:'WRONG STALE PRESET',settings:{
          photoAspect:'4:3',photoQuality:'high',photoStorage:'p1',
          videoQuality:'720p',videoAudioEnabled:true,
          videoMaxSeconds:300,audioMaxSeconds:3000,audioTargetBitrate:128000,
          gridVisible:false,gpsStatusVisible:true,photoZoom:1,
          torchEnabled:false,gpsTrackingEnabled:false,
        },
      }],
    });await settle()
    for(const request of requests){
      request.resolve(media().stream)
      await settle()
    }
    await openCameraPanel('settings')
    expect(document.querySelector<HTMLInputElement>('[data-testid="camera-preset-name"]')?.value)
      .not.toBe('WRONG STALE PRESET')
    expect(document.querySelector<HTMLButtonElement>('[data-testid="camera-preset-save"]')!.disabled).toBe(false)
  })
})

describe('Camera 1.2 native hardware preferences and private GPS consent',()=>{
  it('applies only actual track-supported zoom/torch from a device-sealed preset and does not prompt GPS',async()=>{
    mocks.presetZoom=2.3
    mocks.presetTorch=true
    mocks.presetGpsTracking=true
    const getGPS=vi.fn()
    const originalGeolocation=Object.getOwnPropertyDescriptor(navigator,'geolocation')
    Object.defineProperty(navigator,'geolocation',{configurable:true,value:{
      getCurrentPosition:getGPS,watchPosition:vi.fn(),clearWatch:vi.fn(),
    }})
    try{
    setLocationEnabled(false)
    await mount()
    const opened=media()
    const applied=vi.fn().mockResolvedValue(undefined)
    Object.assign(opened.track,{
      getCapabilities:()=>({zoom:{min:1,max:5,step:.1},torch:true}),
      getSettings:()=>({zoom:1}),
      applyConstraints:applied,
    })
    Object.assign(opened.stream,{getVideoTracks:()=>[opened.track]})
    requests[0]!.resolve(opened.stream)
    await settle()
    expect(applied).toHaveBeenCalledWith({advanced:[{zoom:2.3}]})
    expect(applied).toHaveBeenCalledWith({advanced:[{torch:true}]})
    await openCameraPanel('settings')
    expect(document.querySelector<HTMLInputElement>('[data-testid="camera-photo-zoom"]')?.value)
      .toBe('2.3')
    expect(document.querySelector<HTMLInputElement>('[data-testid="camera-photo-torch"]')?.checked)
      .toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-testid="camera-photo-zoom"]')?.max)
      .toBe('3')
    expect(getGPS).not.toHaveBeenCalled()
    expect(document.querySelector('[data-testid="camera-preset-gps-consent"]')?.textContent)
      .toContain('требуется новое разрешение')
    expect(document.querySelector<HTMLInputElement>('[data-testid="camera-gps-tracking"]')?.checked)
      .toBe(false)
    }finally{
      setLocationEnabled(true)
      if(originalGeolocation)Object.defineProperty(navigator,'geolocation',originalGeolocation)
      else Reflect.deleteProperty(navigator,'geolocation')
    }
  })
})

describe('Camera Fieldwork owner-signed categories',()=>{
  it('uses a bounded dropdown for verified assignment vocabulary and rejects a stale category',async()=>{
    mocks.allowedCategories=['Фасад','Детали','Документация']
    mocks.requiredCategory=true
    mocks.route.query={assignmentId:'assignment-a'}
    mocks.policies.mockResolvedValue([{
      assignmentId:'assignment-a',ownerAccountId:'owner-a',policyRevision:2,
    }])
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('assignment')
    const choice=document.querySelector<HTMLSelectElement>('[data-testid="camera-category-select"]')!
    expect(choice).not.toBeNull()
    expect([...choice.options].map(o=>o.value))
      .toEqual(['','Фасад','Детали','Документация'])
    const finish=document.querySelector<HTMLButtonElement>('[data-testid="camera-assignment-finish"]')!
    expect(finish.disabled).toBe(true)
    choice.value='Фасад';choice.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    expect(finish.disabled).toBe(false)
    // A signed policy revision removing the selected category cannot silently
    // approve that stale private value, even if the field is still populated.
    mocks.allowedCategories=['Детали']
    mocks.policies.mockResolvedValue([{
      assignmentId:'assignment-a',ownerAccountId:'owner-a',policyRevision:3,
    }])
    activeSession.value={...activeSession.value!}
    await settle()
    expect(finish.disabled).toBe(true)
  })
})

describe('Camera photo capture validates the signed form before JPEG work',()=>{
  it('opens the approved assignment sheet instead of persisting an incomplete photo',async()=>{
    mocks.requiredCategory=true
    mocks.allowedCategories=['Фасад']
    mocks.route.query={assignmentId:'assignment-a'}
    mocks.policies.mockResolvedValue([{
      assignmentId:'assignment-a',ownerAccountId:'owner-a',policyRevision:2,
    }])
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    button('Сделать снимок').click()
    await settle()
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(vi.mocked(HTMLCanvasElement.prototype.toBlob)).not.toHaveBeenCalled()
    expect(host.querySelector('[data-testid="camera-snap-flash"]')).toBeNull()
    expect(host.querySelector('[data-testid="camera-capture-error"]')?.textContent)
      .toContain('Категория обязательна')
    expect(document.querySelector('[data-testid="camera-assignment-panel"]')).not.toBeNull()
    const select=document.querySelector<HTMLSelectElement>('[data-testid="camera-category-select"]')!
    select.value='Фасад'
    select.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    document.querySelector<HTMLButtonElement>('[data-testid="camera-assignment-finish"]')!.click()
    await settle()
    button('Сделать снимок').click()
    await settle()
    expect(mocks.capture).toHaveBeenCalledTimes(1)
  })
})

describe('Camera 1.2 real JPEG creation, not CSS-only image options',()=>{
  it('crops center square at true sensor resolution and encrypts a medium-quality JPEG',async()=>{
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    const aspect=document.querySelector<HTMLSelectElement>('#camera-photo-aspect')!
    aspect.value='1:1'
    aspect.dispatchEvent(new Event('change',{bubbles:true}))
    const quality=document.querySelector<HTMLSelectElement>('#camera-photo-quality')!
    quality.value='medium'
    quality.dispatchEvent(new Event('change',{bubbles:true}))
    await closeCameraPanel()
    button('Сделать снимок').click()
    await settle()
    expect(mocks.capture).toHaveBeenCalledTimes(1)
    expect(host.querySelectorAll('[data-testid="camera-snap-flash"]')).toHaveLength(1)
    expect(host.querySelector('[data-testid="camera-record-badge"]')).toBeNull()
    expect(vi.mocked(HTMLCanvasElement.prototype.toBlob))
      .toHaveBeenCalledWith(expect.any(Function),'image/jpeg',.7)
    const canvas=vi.mocked(HTMLCanvasElement.prototype.toBlob)
      .mock.instances[0] as HTMLCanvasElement
    expect(canvas.width).toBe(480)
    expect(canvas.height).toBe(480)
    const ctx=vi.mocked(HTMLCanvasElement.prototype.getContext)
      .mock.results[0]!.value as CanvasRenderingContext2D
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.any(HTMLVideoElement),
      80,0,480,480,0,0,480,480)
    // A previously successful shutter animation must never run again when
    // returning to Photo after switching modes without capturing a new frame.
    selectMode('audio')
    await settle()
    expect(host.querySelector('[data-testid="camera-snap-flash"]')).toBeNull()
    selectMode('photo')
    await settle()
    expect(host.querySelector('[data-testid="camera-snap-flash"]')).toBeNull()
  })
})

describe('private instructions and hardware lifecycle',()=>{
  const policy={assignmentId:'assignment-a',ownerAccountId:'owner-a',policyRevision:1,privateRevision:2}
  const privateText={version:2,title:'Private title',instructions:'Common instructions',
    photoInstructions:'Photo framing',videoInstructions:'Video motion',audioInstructions:'Audio notes'}
  function prepare(){
    mocks.allowedMedia=['photo','video','audio']
    mocks.route.query={assignmentId:policy.assignmentId}
    mocks.policies.mockResolvedValue([policy])
  }
  it.each(['video','audio','permission'] as const)
  ('finishes an in-flight verified private decrypt after %s changes camera tracks',async action=>{
    prepare()
    const cached=deferred<typeof privateText>()
    mocks.privateCache.mockReturnValue(cached.promise)
    await mount()
    expect(mocks.verifyPolicy).toHaveBeenCalledWith(policy,true)
    expect(mocks.privateCache).toHaveBeenCalled()
    const current=media();requests[0]!.resolve(current.stream);await settle()
    if(action==='permission'){
      await openCameraPanel('settings')
      document.querySelector<HTMLButtonElement>('[data-testid="camera-permission-camera"]')!.click()
      await settle()
      const temporary=media();requests[1]!.resolve(temporary.stream)
      await closeCameraPanel()
    }else{
      selectMode(action)
      await settle()
      requests[1]!.resolve(media().stream)
    }
    await settle()
    cached.resolve(privateText);await settle()
    await openCameraPanel('assignment')
    expect(document.querySelector('[data-testid="camera-media-instruction"]')?.textContent)
      .toContain(action==='video'?'Video motion':action==='audio'?'Audio notes':'Photo framing')
  })
  it.each(['account','device','key'] as const)
  ('rejects a previous identity private decrypt after a real %s change',async field=>{
    prepare()
    const cached=deferred<typeof privateText>()
    const original=identity()
    mocks.privateCache.mockImplementation(()=>activeSession.value===original?cached.promise:Promise.resolve(null))
    await mount(original)
    expect(mocks.privateCache).toHaveBeenCalled()
    const changed={...original,device:{...original.device},pkg:{...original.pkg}}
    if(field==='account')changed.accountId=changed.pkg.accountId='account-b'
    else if(field==='device')changed.deviceId=changed.device.deviceId='device-b'
    else changed.device.encryptionKey={} as CryptoKey
    activeSession.value=changed
    await settle();cached.resolve(privateText);await settle()
    expect(host.querySelector('[data-testid="camera-media-instruction"]')).toBeNull()
    expect(host.textContent).not.toContain('Photo framing')
  })
})

describe('Camera 1.2 active video recording indicator',()=>{
  it('shows the approved viewfinder badge only during a native MediaRecorder video session',async()=>{
    class NativeRecorder{
      static isTypeSupported(_mime:string){return true}
      state:'inactive'|'recording'='inactive'
      ondataavailable:((event:{data:Blob})=>void)|null=null
      onstop:(()=>void)|null=null
      onerror:(()=>void)|null=null
      constructor(_stream:MediaStream,_options:{mimeType:string}){}
      start(){this.state='recording'}
      stop(){this.state='inactive';this.onstop?.()}
    }
    vi.stubGlobal('MediaRecorder',NativeRecorder)
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    expect(host.querySelector('[data-testid="camera-record-badge"]')).toBeNull()
    selectMode('video')
    await settle()
    requests[1]!.resolve(media().stream)
    await settle()
    button('Начать запись').click()
    await settle()
    const badge=host.querySelector('[data-testid="camera-record-badge"]')
    expect(badge).not.toBeNull()
    expect(badge?.textContent).toContain('00:00')
    expect(host.querySelector('.camera-recording-timer')).toBeNull()
    for(const id of ['camera-open-assignment','camera-open-settings','camera-gps-pill']){
      expect(host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)?.disabled).toBe(true)
    }
    expect(host.querySelector('[data-testid="camera-snap-flash"]')).toBeNull()
    expect(host.querySelector('[data-testid="camera-audio-view"]')).toBeNull()
  })
})

describe('P1-14 MediaRecorder cancellation and plaintext safety',()=>{
  it('stops microphone and drops unsaved parts when the account changes during audio recording',async()=>{
    class FakeRecorder{
      static isTypeSupported(_mime:string){return true}
      state:'inactive'|'recording'='inactive'
      ondataavailable:((event:{data:Blob})=>void)|null=null
      onstop:(()=>void)|null=null
      onerror:(()=>void)|null=null
      stopCount=0
      constructor(_stream:MediaStream,_options:{mimeType:string}){}
      start(){this.state='recording' as const}
      stop(){this.state='inactive' as const;this.stopCount++;this.onstop?.()}
    }
    const created:FakeRecorder[]=[]
    class RecorderFactory extends FakeRecorder{
      constructor(stream:MediaStream,options:{mimeType:string}){
        super(stream,options)
        created.push(this)
      }
    }
    vi.stubGlobal('MediaRecorder',RecorderFactory)
    const session=await mount()
    const original=media();requests[0]!.resolve(original.stream);await settle()
    selectMode('audio')
    await settle()
    expect(original.track.stop).toHaveBeenCalledTimes(1)
    expect(requests.length).toBe(2)
    const microphone=media();requests[1]!.resolve(microphone.stream);await settle()
    expect(getUserMedia).toHaveBeenLastCalledWith({audio:true,video:false})
    button('Начать запись').click();await settle()
    expect(created).toHaveLength(1)
    expect(created[0]!.state).toBe('recording')
    // Simulate parts still present in browser RAM; they must never be
    // durable or assigned to a subsequent identity.
    created[0]!.ondataavailable?.({data:new Blob([new Uint8Array(256)])})
    activeSession.value={
      ...session,accountId:'account-changed',
      pkg:{...session.pkg,accountId:'account-changed'},
    }
    await settle()
    expect(created[0]!.stopCount).toBe(1)
    expect(microphone.track.stop).toHaveBeenCalledTimes(1)
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(host.querySelector('[data-testid="camera-recording-status"]')).toBeNull()
  })
})

describe('camera session ownership and async permission lifecycle', () => {
  it('attaches late permission after online hydration without another request', async () => {
    const session = await mount()
    activeSession.value = {...session, online: true}
    await settle()
    const opened = media(); requests[0]!.resolve(opened.stream)
    await settle()
    expect(host.querySelector('video')!.srcObject).toBe(opened.stream)
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(opened.track.stop).not.toHaveBeenCalled()
  })
  it('keeps an active stream across equivalent Session and package objects', async () => {
    const session = await mount()
    const opened = media(); requests[0]!.resolve(opened.stream); await settle()
    activeSession.value = {...session, online: true, device: {...session.device}, pkg: {...session.pkg}}
    await settle()
    expect(host.querySelector('video')!.srcObject).toBe(opened.stream)
    expect(opened.track.stop).not.toHaveBeenCalled()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
  })
  it('serializes real account switches while permission is pending and stops the old result', async () => {
    const session = await mount()
    activeSession.value = {...session, accountId: 'account-b', pkg: {...session.pkg, accountId: 'account-b'}}
    await settle()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    const old = media(); requests[0]!.resolve(old.stream); await settle()
    expect(old.track.stop).toHaveBeenCalledTimes(1)
    expect(host.querySelector('video')!.srcObject).not.toBe(old.stream)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    const current = media(); requests[1]!.resolve(current.stream); await settle()
    expect(host.querySelector('video')!.srcObject).toBe(current.stream)
  })
  it.each(['accountId', 'deviceId', 'deviceSpki', 'deviceKey', 'encryptionKey', 'accountPkcs8', 'akek', 'revision', 'signingKeyId', 'wrappingKeyId', 'accountSpki'] as const)
  ('immediately detaches an active stream when %s changes', async field => {
    const session = await mount()
    const opened = media(); requests[0]!.resolve(opened.stream); await settle()
    const next = {...session, device: {...session.device}, pkg: {...session.pkg}}
    if (field === 'accountId') next.accountId = 'account-b'
    else if (field === 'deviceId') next.deviceId = 'device-b'
    else if (field === 'deviceKey' || field === 'encryptionKey') next.device[field] = {} as CryptoKey
    else if (field === 'deviceSpki') next.device.deviceSpki = 'new-device-public'
    else if (field === 'revision') next.pkg = {...next.pkg, revision: 2}
    else next.pkg = {...next.pkg, [field]: 'changed-fixture'}
    activeSession.value = next
    expect(opened.track.stop).toHaveBeenCalledTimes(1)
    expect(host.querySelector('video')!.srcObject).toBeNull()
    await settle()
    expect(getUserMedia).toHaveBeenCalledTimes(2)
  })
  it('invalidates an old permission across logout and return to the same identity', async () => {
    const session = await mount()
    activeSession.value = null
    activeSession.value = session
    await settle()
    const old = media(); requests[0]!.resolve(old.stream); await settle()
    expect(old.track.stop).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(host.querySelector('video')!.srcObject).not.toBe(old.stream)
  })
  it('stops a permission result after leaving the screen without restarting', async () => {
    await mount()
    app!.unmount(); app = undefined
    const late = media(); requests[0]!.resolve(late.stream); await settle()
    expect(late.track.stop).toHaveBeenCalledTimes(1)
    expect(play).not.toHaveBeenCalled()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
  })
  it('shows denial without automatic retry, then accepts an explicit retry', async () => {
    const session = await mount()
    requests[0]!.reject(new Error('camera denied')); await settle()
    expect(host.querySelector('[role=alert]')!.textContent).toContain('camera denied')
    activeSession.value = {...session, online: true}; await settle()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    await openCameraPanel('settings')
    document.querySelector<HTMLButtonElement>('[data-testid="camera-permission-camera"]')!.click()
    await settle()
    const preflight=media();requests[1]!.resolve(preflight.stream);await settle()
    const retry=media();requests[2]!.resolve(retry.stream);await settle()
    expect(preflight.track.stop).toHaveBeenCalledOnce()
    expect(host.querySelector('video')!.srcObject).toBe(retry.stream)
    expect(host.querySelector('[role=alert]')).toBeNull()
  })
  it('cancels pending start on navigation and never reopens from hydration or a late result', async () => {
    const session = await mount()
    app!.unmount();app=undefined
    activeSession.value = {...session, online: true}; await settle()
    const late = media(); requests[0]!.resolve(late.stream); await settle()
    expect(late.track.stop).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(host.querySelector('video')).toBeNull()
  })
  it('never opens duplicate streams for repeated same-key hydration notifications', async () => {
    const session = await mount()
    for (let i = 0; i < 4; i++) {
      activeSession.value = {...session, online: i % 2 === 0}
    }
    await settle()
    const opened = media(); requests[0]!.resolve(opened.stream); await settle()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(host.querySelector('video')!.srcObject).toBe(opened.stream)
  })
  it('requests GPS only by explicit action and passes private fields to encryption',async()=>{
    const coordinates={
      latitude:41.647849,longitude:41.639411,accuracy:6,
    }
    const watchPosition=vi.fn((success:PositionCallback)=>{
      success({coords:coordinates,timestamp:Date.now()} as GeolocationPosition)
      return 1
    })
    Object.defineProperty(navigator,'geolocation',{
      configurable:true,value:{watchPosition,clearWatch:vi.fn()},
    })
    await mount()
    expect(watchPosition).not.toHaveBeenCalled()
    const camera=media();requests[0]!.resolve(camera.stream);await settle()
    await openCameraPanel('assignment')
    const category=document.querySelector<HTMLSelectElement>('#camera-category')!
    category.value='custom';category.dispatchEvent(new Event('change',{bubbles:true}))
    await settle()
    const cat=document.querySelector<HTMLInputElement>('[data-testid="camera-capture-fields"] input[type="text"]')!
    cat.value='Репортаж';cat.dispatchEvent(new Event('input',{bubbles:true}))
    const description=document.querySelector<HTMLTextAreaElement>('#camera-description')!
    description.value='CONFIDENTIAL-CATEGORY-GPS'
    description.dispatchEvent(new Event('input',{bubbles:true}))
    await closeCameraPanel()
    await openCameraPanel('settings')
    button('Определить координаты').click();await settle()
    expect(watchPosition).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="camera-gps-settings-status"]')?.textContent)
      .toContain('41.647849, 41.639411 · ±6 м')
    await closeCameraPanel()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).toContain('41.647849, 41.639411')
    button('Сделать снимок').click();await settle()
    expect(mocks.capture).toHaveBeenCalledWith(
      expect.any(Blob),undefined,{
        category:'Репортаж',description:'CONFIDENTIAL-CATEGORY-GPS',tags:[],
        gps:expect.objectContaining({
          latitude:41.647849,longitude:41.639411,accuracyMeters:6,
        }),
      },expect.any(Function))
  })
  it('resets private capture fields when the unlocked account changes',async()=>{
    const session=await mount()
    requests[0]!.resolve(media().stream);await settle()
    await openCameraPanel('assignment')
    const description=document.querySelector<HTMLTextAreaElement>('#camera-description')!
    description.value='Private old account description'
    description.dispatchEvent(new Event('input',{bubbles:true}))
    await settle()
    activeSession.value={...session,accountId:'account-b'}
    await settle()
    expect(document.querySelector('[data-testid="camera-assignment-panel"]')).toBeNull()
    requests[1]!.resolve(media().stream);await settle()
    await openCameraPanel('assignment')
    expect(document.querySelector<HTMLSelectElement>('#camera-category')?.value).toBe('')
    expect(document.querySelector<HTMLTextAreaElement>('#camera-description')?.value).toBe('')
  })
  it('drops a frame if identity changes while JPEG encoding is pending', async () => {
    const session = await mount()
    const opened = media(); requests[0]!.resolve(opened.stream); await settle()
    let complete!: BlobCallback
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(callback => {complete = callback})
    button('Сделать снимок').click(); await settle()
    activeSession.value = {...session, accountId: 'account-b'}
    complete(new Blob(['old-account-frame'], {type: 'image/jpeg'})); await settle()
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(opened.track.stop).toHaveBeenCalledTimes(1)
  })
  it('stops tracks when leaving while video.play is pending', async () => {
    const playing = deferred<void>()
    play.mockReturnValueOnce(playing.promise)
    await mount()
    const opened = media(); requests[0]!.resolve(opened.stream); await settle()
    app!.unmount(); app = undefined
    expect(opened.track.stop).toHaveBeenCalledTimes(1)
    playing.resolve(); await settle()
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(opened.track.stop).toHaveBeenCalledTimes(1)
  })
  it('ignores a stale play rejection and starts only the new identity', async () => {
    const playing = deferred<void>()
    play.mockReturnValueOnce(playing.promise)
    const session = await mount()
    const old = media(); requests[0]!.resolve(old.stream); await settle()
    activeSession.value = {...session, accountId: 'account-b'}
    expect(old.track.stop).toHaveBeenCalledTimes(1)
    playing.reject(new Error('stale play failure')); await settle()
    const current = media(); requests[1]!.resolve(current.stream); await settle()
    expect(host.querySelector('video')!.srcObject).toBe(current.stream)
    expect(host.querySelector('[role=alert]')).toBeNull()
    expect(getUserMedia).toHaveBeenCalledTimes(2)
  })
  it('does not store an old frame when identity changes during signed policy binding', async () => {
    const binding = deferred<unknown>()
    mocks.policies.mockResolvedValue([{assignmentId: 'assignment-a', policyRevision: 1}])
    mocks.binding.mockReturnValueOnce(binding.promise)
    mocks.route.query = {assignmentId: 'assignment-a'}
    const session = await mount()
    const opened = media(); requests[0]!.resolve(opened.stream); await settle()
    button('Сделать снимок').click(); await settle()
    expect(mocks.binding).toHaveBeenCalledWith('assignment-a',expect.any(Number),{
      category:'',description:'',gps:null,tags:[],
    })
    activeSession.value = {...session, accountId: 'account-b'}
    binding.resolve({assignmentId: 'assignment-a', policyRevision: 1}); await settle()
    expect(mocks.capture).not.toHaveBeenCalled()
  })
  it('drops an old account policy response and drains the new account refresh', async () => {
    const oldPolicies = deferred<unknown>()
    mocks.policies.mockReturnValueOnce(oldPolicies.promise)
      .mockResolvedValueOnce([{assignmentId: 'new-assignment', policyRevision: 1}])
    const session = await mount()
    activeSession.value = {...session, accountId: 'account-b'}; await settle()
    oldPolicies.resolve([{assignmentId: 'old-assignment', policyRevision: 1}]); await settle()
    for(const request of requests){request.resolve(media().stream);await settle()}
    await openCameraPanel('assignment')
    const options = [...document.querySelectorAll<HTMLOptionElement>('#camera-assignment option')].map(option => option.value)
    expect(options).not.toContain('old-assignment')
    expect(options).toContain('new-assignment')
  })
})


describe('Issue #260 GPS consent and capture races',()=>{
  let status:EventTarget&{state:PermissionState}
  let callbacks:{ok:PositionCallback;fail?:PositionErrorCallback|null}[]
  let watchPosition:ReturnType<typeof vi.fn>
  let clearWatch:ReturnType<typeof vi.fn>
  let stopShell:()=>void
  const point=()=>({coords:{latitude:40.2,longitude:44.4,accuracy:7},timestamp:Date.now()} as GeolocationPosition)
  function updateLocationScope():void{
    const session=activeSession.value
    if(session&&locationEnabled.value&&!document.hidden)startGrantedLocation(cameraLocationScope(session))
    else stopLocation()
  }
  async function ready(){
    const session=await mount()
    requests[0]!.resolve(media().stream);await settle()
    return session
  }
  function grant():void{
    status.state='granted'
    status.dispatchEvent(new Event('change'))
  }
  async function locate():Promise<void>{
    await openCameraPanel('settings')
    document.querySelector<HTMLButtonElement>('[data-testid="camera-gps-locate"]')!.click()
    await closeCameraPanel()
  }
  async function fix(){
    await locate()
    grant()
    callbacks.at(-1)!.ok(point());await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).toContain('40.2, 44.4')
  }
  function select(id:string,value:string){
    const el=document.querySelector<HTMLSelectElement>(id)!
    el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}))
  }
  beforeEach(()=>{
    status=Object.assign(new EventTarget(),{state:'prompt' as PermissionState});callbacks=[]
    setLocationEnabled(false)
    Object.defineProperty(navigator,'permissions',{configurable:true,value:{query:vi.fn(async()=>status)}})
    watchPosition=vi.fn((ok:PositionCallback,fail:PositionErrorCallback)=>callbacks.push({ok,fail}))
    clearWatch=vi.fn()
    Object.defineProperty(navigator,'geolocation',{configurable:true,value:{
      watchPosition,clearWatch,
      getCurrentPosition:vi.fn((ok:PositionCallback,fail?:PositionErrorCallback)=>callbacks.push({ok,fail})),
    }})
    // The production Shell owns GPS across routes. The camera can only start
    // a user-requested watch within that current encrypted device scope.
    stopShell=watch([activeSession,locationEnabled],updateLocationScope,{flush:'sync'})
    document.addEventListener('visibilitychange',updateLocationScope)
  })
  afterEach(()=>{
    stopShell()
    document.removeEventListener('visibilitychange',updateLocationScope)
    stopLocation()
    setLocationEnabled(true)
  })
  it('does not start preset GPS on load; one explicit grant activates the saved tracking preference',async()=>{
    mocks.presetGpsTracking=true
    await ready()
    expect(watchPosition).not.toHaveBeenCalled()
    await openCameraPanel('settings')
    expect(document.querySelector<HTMLInputElement>('[data-testid="camera-gps-tracking"]')!.checked).toBe(false)
    await closeCameraPanel()
    await fix()
    expect(watchPosition).toHaveBeenCalledOnce()
    await openCameraPanel('settings')
    expect(document.querySelector<HTMLInputElement>('[data-testid="camera-gps-tracking"]')!.checked).toBe(true)
  })
  it('starts one high-precision GPS watcher only after opt-in and clears it with the fix',async()=>{
    await ready()
    expect(watchPosition).not.toHaveBeenCalled()
    await openCameraPanel('settings')
    const toggle=document.querySelector<HTMLInputElement>('[data-testid="camera-gps-tracking"]')!
    toggle.click()
    await settle()
    grant()
    expect(watchPosition).toHaveBeenCalledOnce()
    expect(watchPosition).toHaveBeenCalledWith(expect.any(Function),expect.any(Function),{
      enableHighAccuracy:true,maximumAge:10000,timeout:15000,
    })
    const watchOk=callbacks[0]!.ok
    const coords=point()
    watchOk({...coords,coords:{...coords.coords,latitude:41.88}})
    await closeCameraPanel()
    button('Сделать снимок').click();await settle()
    expect(mocks.capture.mock.calls[0]![2].gps).toMatchObject({latitude:41.88})
    await openCameraPanel('settings')
    document.querySelector<HTMLInputElement>('[data-testid="camera-gps-tracking"]')!.click()
    await closeCameraPanel()
    expect(clearWatch).toHaveBeenCalledWith(1)
    watchOk(point());await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).toContain('GPS выключен')
  })
  it('discards the old GPS fix on background and requests a fresh fix after foreground with a grant',async()=>{
    await ready();await fix()
    const visibility=vi.spyOn(document,'hidden','get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    callbacks[0]!.ok(point());await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).not.toContain('40.2, 44.4')
    expect(clearWatch).toHaveBeenCalledWith(1)
    visibility.mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).not.toContain('40.2, 44.4')
    expect(watchPosition).toHaveBeenCalledTimes(2)
  })
  it('shows exact required fields only for a selected signed assignment and prevents incomplete confirmation',async()=>{
    mocks.requiredGps=true
    mocks.requiredCategory=true
    mocks.allowedCategories=['Report']
    mocks.policies.mockResolvedValue([{assignmentId:'assignment-a',policyRevision:2}])
    await ready()
    await openCameraPanel('assignment')
    expect(document.querySelector('[data-testid="camera-required-gps"]')).toBeNull()
    expect(document.querySelector('[data-testid="camera-required-category"]')).toBeNull()
    select('#camera-assignment','assignment-a');await settle()
    expect(document.querySelector('[data-testid="camera-required-gps"]')?.textContent?.trim())
      .toBe('GPS обязателен по правилам задания')
    expect(document.querySelector('[data-testid="camera-required-category"]')?.textContent?.trim())
      .toBe('Категория обязательна по правилам задания')
    expect(document.querySelector<HTMLSelectElement>('#camera-category')!.required).toBe(true)
    const done=document.querySelector<HTMLButtonElement>('[data-testid="camera-assignment-finish"]')!
    expect(done.disabled).toBe(true)
    select('#camera-category','Report');await settle()
    expect(done.disabled).toBe(false)
    done.click();await settle()
    button('Сделать снимок').click();await settle()
    expect(host.querySelector('[data-testid="camera-capture-error"]')?.textContent).toContain('GPS')
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(watchPosition).not.toHaveBeenCalled()
  })
  it('locks the GPS tracking switch when the independently signed policy requires GPS',async()=>{
    mocks.requiredGps=true
    mocks.policies.mockResolvedValue([{assignmentId:'assignment-a',policyRevision:2}])
    await ready()
    await openCameraPanel('assignment')
    select('#camera-assignment','assignment-a')
    await closeCameraPanel()
    await openCameraPanel('settings')
    const toggle=document.querySelector<HTMLInputElement>('[data-testid="camera-gps-tracking"]')!
    expect(toggle.checked).toBe(true)
    expect(toggle.disabled).toBe(true)
    expect(document.querySelector('[data-testid="camera-gps-required"]')?.textContent)
      .toContain('Отслеживание геолокации требуется подписанными правилами задания')
    expect(watchPosition).not.toHaveBeenCalled()
  })
  it('clears a previous fix on native denial and allows a newly granted retry',async()=>{
    await ready();await fix()
    await locate()
    callbacks[1]!.fail!({code:1,message:'denied'} as GeolocationPositionError)
    await settle()
    await openCameraPanel('settings')
    expect(document.querySelector('[data-testid="camera-geolocation-section"]')?.textContent).toContain('GPS недоступен')
    await closeCameraPanel()
    button('Сделать снимок').click();await settle()
    expect(mocks.capture.mock.calls[0]![2].gps).toBeNull()
    await fix()
    button('Сделать снимок').click();await settle()
    expect(mocks.capture.mock.calls[1]![2].gps).toMatchObject({latitude:40.2})
  })
  it.each(['denied','prompt'] as const)('removes fix on %s change without another GPS click',async state=>{
    await ready();await fix()
    status.state=state;status.dispatchEvent(new Event('change'));await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).not.toContain('40.2, 44.4')
    button('Сделать снимок').click();await settle()
    expect(mocks.capture.mock.calls[0]![2].gps).toBeNull()
  })
  it('checks consent at shutter even when the browser delays onchange',async()=>{
    await ready();await fix()
    status.state='denied'
    button('Сделать снимок').click();await settle()
    expect(mocks.capture.mock.calls[0]![2].gps).toBeNull()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).not.toContain('40.2, 44.4')
    expect(watchPosition).toHaveBeenCalledOnce()
  })
  it.each(['absent','reject','pending'] as const)('keeps a current native GPS grant with a %s subsequent Permissions API lookup',async kind=>{
    await ready();await fix()
    if(kind==='absent')Object.defineProperty(navigator,'permissions',{configurable:true,value:undefined})
    else vi.mocked(navigator.permissions.query).mockImplementation(()=>kind==='reject'
      ?Promise.reject(Error('unsupported')):new Promise(()=>{}))
    button('Сделать снимок').click();await settle()
    expect(mocks.capture.mock.calls[0]![2].gps).toMatchObject({latitude:40.2})
  })
  it('does not restore GPS from a late callback after permission withdrawal',async()=>{
    await ready()
    await locate()
    status.state='denied';status.dispatchEvent(new Event('change'));callbacks[0]!.ok(point());await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).not.toContain('40.2, 44.4')
  })
  it.each(['account','device','key','cancel','unmount'] as const)
  ('invalidates pending request on %s, including late delivery',async kind=>{
    mocks.policies.mockResolvedValue([{assignmentId:'assignment-a',policyRevision:1}])
    const session=await ready()
    await locate()
    if(kind==='account')activeSession.value={...session,accountId:'account-b'}
    if(kind==='device')activeSession.value={...session,deviceId:'device-b'}
    if(kind==='key')activeSession.value={...session,pkg:{...session.pkg,revision:session.pkg.revision+1}}
    if(kind==='cancel')setLocationEnabled(false)
    if(kind==='unmount'){app!.unmount();app=undefined;stopLocation()}
    await settle()
    callbacks[0]!.ok(point());await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent??'').not.toContain('40.2, 44.4')
    expect(clearWatch).toHaveBeenCalledWith(1)
    expect(mocks.capture).not.toHaveBeenCalled()
  })
  it.each(['assignment','route','mode'] as const)('keeps the granted foreground GPS watch across a change of %s',async kind=>{
    mocks.policies.mockResolvedValue([{assignmentId:'assignment-a',policyRevision:1}])
    await ready();await locate();grant()
    if(kind==='assignment'){
      await openCameraPanel('assignment')
      select('#camera-assignment','assignment-a')
      await closeCameraPanel()
    }else if(kind==='route')mocks.route.query.assignmentId='assignment-a'
    else selectMode('video')
    await settle()
    callbacks[0]!.ok(point());await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).toContain('40.2, 44.4')
    expect(watchPosition).toHaveBeenCalledOnce()
    expect(mocks.capture).not.toHaveBeenCalled()
  })
  it('keeps a pending fix across equivalent online Session hydration',async()=>{
    const session=await ready()
    await locate()
    activeSession.value={...session,online:true,pkg:{...session.pkg},device:{...session.device}}
    await settle();callbacks[0]!.ok(point());await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).toContain('40.2, 44.4')
    expect(watchPosition).toHaveBeenCalledOnce()
  })
  it('does not resurrect a cancelled attempt after a new successful request',async()=>{
    await ready()
    await locate()
    await openCameraPanel('settings')
    document.querySelector<HTMLInputElement>('[data-testid="camera-gps-tracking"]')!.click()
    await closeCameraPanel()
    await fix()
    callbacks[0]!.ok({...point(),coords:{...point().coords,latitude:1}})
    await settle();button('Сделать снимок').click();await settle()
    expect(mocks.capture.mock.calls[0]![2].gps.latitude).toBe(40.2)
  })
  it('offers explicit retry when the browser reports a GPS timeout',async()=>{
    await ready();await locate()
    const timeout={code:3,message:'timeout'} as GeolocationPositionError
    callbacks[0]!.fail!(timeout)
    await settle()
    callbacks[1]!.fail!(timeout)
    await settle()
    await openCameraPanel('settings')
    expect(document.querySelector<HTMLButtonElement>('[data-testid="camera-gps-locate"]')?.disabled).toBe(false)
    await closeCameraPanel()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).toContain('GPS недоступен')
    await fix()
  })
  it('fails required signed policy after revocation and never calls encrypted outbox',async()=>{
    mocks.requiredGps=true
    mocks.route.query={assignmentId:'assignment-a'}
    mocks.policies.mockResolvedValue([{assignmentId:'assignment-a',policyRevision:2}])
    mocks.binding.mockImplementation(async(_id,_at,fields)=>{
      if(!fields.gps)throw Error('assignment.gps_required')
      return {assignmentId:'assignment-a',policyRevision:2}
    })
    await ready();await fix();status.state='denied'
    button('Сделать снимок').click();await settle()
    expect(host.textContent).toContain('assignment.gps_required')
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
  })
  it('rechecks GPS after asynchronous Canvas encoding',async()=>{
    let jpeg!:BlobCallback
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(cb=>{jpeg=cb})
    await ready();await fix()
    button('Сделать снимок').click();await settle()
    status.state='denied'
    jpeg(new Blob(['jpeg'],{type:'image/jpeg'}));await settle()
    expect(mocks.capture.mock.calls[0]![2].gps).toBeNull()
  })
  it('cancels captured consent while signed binding is in flight',async()=>{
    const pending=deferred<unknown>()
    mocks.route.query={assignmentId:'assignment-a'}
    mocks.policies.mockResolvedValue([{assignmentId:'assignment-a',policyRevision:2}])
    mocks.binding.mockReturnValue(pending.promise)
    await ready();await fix()
    button('Сделать снимок').click();await settle()
    status.state='denied';status.dispatchEvent(new Event('change'))
    pending.resolve({assignmentId:'assignment-a',policyRevision:2});await settle()
    expect(mocks.capture).not.toHaveBeenCalled()
  })
  it('passes a guard that rejects revocation during P1 encryption',async()=>{
    await ready();await fix()
    mocks.capture.mockImplementation(async(_jpeg,_binding,_fields,assertCurrent)=>{
      status.state='denied';status.dispatchEvent(new Event('change'))
      assertCurrent()
      return {photoId:'must-not-be-saved'}
    })
    button('Сделать снимок').click();await settle()
    expect(host.textContent).toContain('camera.gps_consent_changed')
    expect(host.textContent).not.toContain('Зашифровано и сохранено')
  })
  it.each(['video','audio'] as const)('rejects revoked GPS at %s recording finalization',async mode=>{
    let worker!:Recorder
    class Recorder{
      static isTypeSupported(){return true}
      state='inactive'
      ondataavailable:((event:{data:Blob})=>void)|null=null
      onstop:(()=>void)|null=null
      onerror:(()=>void)|null=null
      constructor(){worker=this}
      start(){this.state='recording'}
      stop(){this.state='inactive';this.onstop?.()}
    }
    vi.stubGlobal('MediaRecorder',Recorder)
    await ready();selectMode(mode);await settle()
    requests[1]!.resolve(media().stream);await settle()
    await fix();vi.useFakeTimers()
    button('Начать запись').click();await settle()
    expect(worker.state).toBe('recording')
    worker.ondataavailable!({data:new Blob([new Uint8Array(512)])})
    await vi.advanceTimersByTimeAsync(100)
    status.state='denied' // deliberately no event: finalize must query again
    button('Остановить запись').click();await settle()
    expect(host.textContent).toContain('camera.gps_consent_changed')
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    vi.useRealTimers()
  })
  it('does not publish P2 JPEG when consent is withdrawn during encryption',async()=>{
    mocks.presetDestination='p2'
    await ready();await fix()
    mocks.mediaEnqueue.mockImplementation(async(_file,_intent,_fields,assertCurrent)=>{
      status.state='denied';assertCurrent()
      return 'must-not-be-saved'
    })
    button('Сделать снимок').click();await settle()
    expect(host.textContent).toContain('camera.gps_consent_changed')
    expect(host.querySelector('[data-testid="camera-capture-feedback"]')).toBeNull()
    expect(host.textContent).not.toContain('Зашифровано и сохранено локально')
  })

  it.each(['photo','audio'] as const)('drops a GPS capture when the account changes during %s policy lookup',async mode=>{
    mocks.allowedMedia=['photo','audio']
    mocks.route.query={assignmentId:'assignment-a'}
    mocks.policies.mockResolvedValue([{assignmentId:'assignment-a',policyRevision:2}])
    const session=await ready()
    if(mode==='audio'){
      selectMode('audio');await settle()
      requests[1]!.resolve(media().stream);await settle()
    }
    await fix()
    const policy=deferred<unknown>()
    const lookup=mode==='photo'?mocks.binding:mocks.mediaIntent
    lookup.mockReturnValueOnce(policy.promise)
    button(mode==='photo'?'Сделать снимок':'Начать запись').click();await settle()
    expect(lookup).toHaveBeenCalledOnce()
    activeSession.value={...session,accountId:'account-b'}
    policy.resolve({assignmentId:'assignment-a',policyRevision:2});await settle()
    expect(mocks.capture).not.toHaveBeenCalled()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(mocks.draftCreate).not.toHaveBeenCalled()
  })

  it('refuses a fresh native callback if permission changed silently before delivery',async()=>{
    await ready();await locate()
    status.state='denied' // no onchange dispatched yet
    callbacks[0]!.ok(point());await settle()
    expect(host.querySelector('[data-testid="camera-gps-pill"]')?.textContent).not.toContain('40.2, 44.4')
    await openCameraPanel('settings')
    expect(document.querySelector('[data-testid="camera-geolocation-section"]')?.textContent).toContain('GPS недоступен')
    await closeCameraPanel()
  })

})


describe('P2 #206 audio/video duration and encrypted outbox gate', () => {
  class BoundedRecorder {
    static latest:BoundedRecorder|null=null
    static isTypeSupported() {return true}
    options:MediaRecorderOptions
    constructor(_stream:MediaStream,options:MediaRecorderOptions) {
      BoundedRecorder.latest=this
      this.options=options
    }
    state: 'recording'|'inactive' = 'inactive'
    ondataavailable: ((event: {data: Blob}) => void)|null = null
    onstop: (() => void)|null = null
    onerror: (() => void)|null = null
    start() {this.state='recording'}
    stop() {
      this.state='inactive'
      this.ondataavailable?.({data:new Blob([new Uint8Array(512)])})
      this.onstop?.()
    }
  }

  async function openMode(mode:'video'|'audio',bitrate?:number) {
    vi.stubGlobal('MediaRecorder',BoundedRecorder)
    mocks.mediaEnqueue.mockResolvedValue('media-enqueued-after-encryption')
    await mount()
    requests[0]!.resolve(media().stream);await settle()
    selectMode(mode)
    await settle()
    expect(host.querySelectorAll('[data-testid^="camera-mode-tab-"]')).toHaveLength(3)
    const opened=media()
    requests[1]!.resolve(opened.stream);await settle()
    if(mode==='audio'&&bitrate!==undefined){
      await openCameraPanel('settings')
      const input=document.querySelector<HTMLSelectElement>('[data-testid="camera-audio-bitrate"]')!
      input.value=String(bitrate)
      input.dispatchEvent(new Event('change',{bubbles:true}))
      await closeCameraPanel()
    }
    vi.useFakeTimers()
    button('Начать запись').click()
    await settle()
    expect(button('Остановить запись')).toBeDefined()
    expect(BoundedRecorder.latest?.state).toBe('recording')
    return opened
  }

  it.each([64000,128000,192000,256000] as const)(
    'supplies chosen audio target %i to native MediaRecorder without claiming output bitrate',async rate=>{
      await openMode('audio',rate)
      expect(BoundedRecorder.latest!.options).toEqual({
        mimeType:'audio/webm',audioBitsPerSecond:rate,
      })
      expect(host.querySelector<HTMLButtonElement>('[data-testid="camera-open-settings"]')!.disabled).toBe(true)
      expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    },
  )

  it('drains ordered ciphertext writes before sealing, decrypting and signed E2EE enqueue',async()=>{
    await openMode('audio')
    mocks.draftRead.mockResolvedValueOnce(new Blob([new Uint8Array(1024)],
      {type:'audio/webm'}))
    const recorder=BoundedRecorder.latest!
    recorder.ondataavailable?.({data:new Blob([new Uint8Array(512)])})
    await settle()
    expect(mocks.draftAppend).toHaveBeenCalledWith(
      expect.any(String),0,expect.any(Blob))
    expect(mocks.draftSeal).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    button('Остановить запись').click()
    await settle()
    expect(mocks.draftAppend).toHaveBeenCalledTimes(2)
    expect(mocks.draftAppend).toHaveBeenLastCalledWith(
      expect.any(String),1,expect.any(Blob))
    expect(mocks.draftSeal).toHaveBeenCalledWith(expect.any(String),5_000)
    expect(mocks.draftRead).toHaveBeenCalledTimes(1)
    expect(mocks.mediaEnqueue).toHaveBeenCalledTimes(1)
    expect(mocks.draftDelete).toHaveBeenCalledTimes(1)
  })

  it('does not sign or delete scratch while a native ciphertext commit is pending',async()=>{
    await openMode('audio')
    const hold=deferred<void>()
    mocks.draftAppend.mockImplementationOnce(()=>hold.promise)
    mocks.draftRead.mockResolvedValueOnce(new Blob([new Uint8Array(1024)],
      {type:'audio/webm'}))
    const recorder=BoundedRecorder.latest!
    recorder.ondataavailable?.({data:new Blob([new Uint8Array(512)])})
    await vi.advanceTimersByTimeAsync(5_000)
    button('Остановить запись').click()
    await settle()
    expect(mocks.draftSeal).not.toHaveBeenCalled()
    expect(mocks.draftRead).not.toHaveBeenCalled()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    hold.resolve()
    await settle();await settle()
    expect(mocks.draftAppend).toHaveBeenCalledTimes(2)
    expect(mocks.draftSeal).toHaveBeenCalledTimes(1)
    expect(mocks.mediaEnqueue).toHaveBeenCalledTimes(1)
    expect(mocks.draftDelete).toHaveBeenCalledTimes(1)
  })

  it('fails closed on IndexedDB/AEAD write failure and leaves no signed MediaFile',async()=>{
    const opened=await openMode('audio')
    mocks.draftAppend.mockRejectedValueOnce(Error('quota exceeded'))
    BoundedRecorder.latest!.ondataavailable?.({data:new Blob([new Uint8Array(512)])})
    await settle();await settle()
    expect(host.textContent).toContain('camera.recording_storage_failed')
    expect(mocks.draftSeal).not.toHaveBeenCalled()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(mocks.draftInterrupt).toHaveBeenCalledWith(expect.any(String))
    expect(opened.track.stop).toHaveBeenCalledTimes(1)
  })

  it('does not delete a sealed encrypted scratch if signed MediaFile enqueue fails',async()=>{
    await openMode('audio')
    mocks.mediaEnqueue.mockRejectedValueOnce(Error('media.local_outbox_full'))
    await vi.advanceTimersByTimeAsync(5_000)
    button('Остановить запись').click()
    await settle();await settle()
    expect(host.textContent).toContain('media.local_outbox_full')
    expect(mocks.draftSeal).toHaveBeenCalledTimes(1)
    expect(mocks.draftDelete).not.toHaveBeenCalled()
  })

  it('refuses to start MediaRecorder if encrypted recording journal cannot initialize',async()=>{
    BoundedRecorder.latest=null
    vi.stubGlobal('MediaRecorder',BoundedRecorder)
    await mount()
    requests[0]!.resolve(media().stream);await settle()
    selectMode('audio')
    await settle()
    const opened=media()
    requests[1]!.resolve(opened.stream);await settle()
    mocks.draftCreate.mockRejectedValueOnce(Error('camera.recording_storage_unavailable'))
    button('Начать запись').click()
    await settle();await settle()
    expect(host.textContent).toContain('camera.recording_storage_unavailable')
    expect((BoundedRecorder.latest as BoundedRecorder|null)?.state).toBe('inactive')
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(mocks.draftSeal).not.toHaveBeenCalled()
  })

  it('retains origin-wide writer lease until valid native Stop is fully encrypted',async()=>{
    const lease={accountId:'account-a',isHeld:()=>true,release:vi.fn()}
    mocks.leaseAcquire.mockResolvedValueOnce(lease)
    await openMode('audio')
    expect(mocks.draftCreate).toHaveBeenCalledWith(
      'audio','audio/webm',lease)
    expect(lease.release).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    button('Остановить запись').click();await settle()
    expect(mocks.mediaEnqueue).toHaveBeenCalledTimes(1)
    expect(lease.release).toHaveBeenCalledTimes(1)
  })

  it('holds origin-wide writer lock through interrupted ciphertext drain',async()=>{
    const lease={accountId:'account-a',isHeld:()=>true,release:vi.fn()}
    mocks.leaseAcquire.mockResolvedValueOnce(lease)
    const opened=await openMode('audio')
    opened.emitEnded()
    await settle();await settle()
    expect(mocks.draftInterrupt).toHaveBeenCalledTimes(1)
    expect(lease.release).toHaveBeenCalledTimes(1)
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
  })

  it('refuses camera capture when another tab owns native recording lock',async()=>{
    vi.stubGlobal('MediaRecorder',BoundedRecorder)
    mocks.leaseAcquire.mockRejectedValueOnce(Error('camera.recording_writer_busy'))
    await mount()
    requests[0]!.resolve(media().stream);await settle()
    selectMode('audio')
    await settle()
    const opened=media()
    requests[1]!.resolve(opened.stream);await settle()
    button('Начать запись').click()
    await settle()
    expect(host.textContent).toContain('camera.recording_writer_busy')
    expect(host.querySelector('[data-testid="camera-recording-status"]')).toBeNull()
    expect(mocks.draftCreate).not.toHaveBeenCalled()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(opened.track.stop).not.toHaveBeenCalled()
  })

  it('requests #205 video bitrate budget without copying audio-only target or 175s limit',async()=>{
    await openMode('video')
    expect(BoundedRecorder.latest!.options).toEqual({
      mimeType:'video/webm',
      videoBitsPerSecond:2_400_000,
      audioBitsPerSecond:96_000,
    })
  })

  it.each(['video','audio'] as const)('rejects a premature %s Stop before encrypted enqueue', async mode => {
    const opened=await openMode(mode)
    await vi.advanceTimersByTimeAsync(4_999)
    button('Остановить запись').click();await settle()
    expect(host.textContent).toContain('camera.recording_duration_invalid')
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(opened.track.stop).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['video',300_000],['audio',3_000_000],
  ] as const)('automatically finishes valid %s at exact bound %i ms',async(mode,maxMs)=>{
    const opened=await openMode(mode)
    expect(BoundedRecorder.latest?.state).toBe('recording')
    await vi.advanceTimersByTimeAsync(maxMs)
    await settle()
    expect(opened.track.stop).toHaveBeenCalledTimes(1)
    expect(mocks.mediaEnqueue).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('Запись зашифрована и сохранена локально')
  })

  it('accepts explicit audio Stop at the exact 5 second lower bound',async()=>{
    await openMode('audio')
    await vi.advanceTimersByTimeAsync(5_000)
    button('Остановить запись').click();await settle()
    expect(mocks.mediaEnqueue).toHaveBeenCalledTimes(1)
  })
  it('stops and discards an audio capture on native microphone hardware interruption',async()=>{
    const opened=await openMode('audio')
    await vi.advanceTimersByTimeAsync(5_200)
    opened.emitEnded()
    await settle()
    expect(host.textContent).toContain('camera.recording_interrupted')
    expect(host.querySelector('[data-testid="camera-recording-status"]')).toBeNull()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(opened.track.removeEventListener).toHaveBeenCalledWith('ended',expect.any(Function))
    await vi.advanceTimersByTimeAsync(3_000_000)
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
  })

  it('cancels pending explicit Stop when a microphone ends before the native onstop event',async()=>{
    const opened=await openMode('audio')
    const worker=BoundedRecorder.latest!
    worker.stop=()=>{
      worker.state='inactive'
      worker.ondataavailable?.({data:new Blob([new Uint8Array(512)])})
      setTimeout(()=>worker.onstop?.(),1_000)
    }
    await vi.advanceTimersByTimeAsync(5_000)
    button('Остановить запись').click()
    opened.emitEnded()
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(host.textContent).toContain('camera.recording_interrupted')
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
  })

  it('maps denied native audio permissions without retaining a microphone stream',async()=>{
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    selectMode('audio')
    await settle()
    requests[1]!.reject(Object.assign(new Error('browser-specific private text'),{
      name:'NotAllowedError',
    }))
    await settle()
    expect(host.textContent).toContain('camera.microphone_permission_denied')
    expect(host.textContent).not.toContain('browser-specific private text')
    expect(button('Начать запись').disabled)
      .toBe(true)
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
  })

  it('rejects a permission result containing already-ended microphone hardware',async()=>{
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    selectMode('audio')
    await settle()
    const opened=media()
    opened.track.stop()
    requests[1]!.resolve(opened.stream)
    await settle()
    expect(host.textContent).toContain('camera.stream_ended')
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
  })

  it('ignores a spontaneous microphone stop even after five seconds of data',async()=>{
    const opened=await openMode('audio')
    await vi.advanceTimersByTimeAsync(5_000)
    BoundedRecorder.latest!.stop() // no explicit Stop or max timer authorization
    await settle()
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(opened.track.stop).toHaveBeenCalledTimes(1)
  })

  it("uses the user stop instant, not a delayed browser onstop callback",async()=>{
    await openMode('audio')
    const recorder=BoundedRecorder.latest!
    recorder.stop=()=>{
      recorder.state='inactive'
      recorder.ondataavailable?.({data:new Blob([new Uint8Array(512)])})
      setTimeout(()=>recorder.onstop?.(),20_000)
    }
    await vi.advanceTimersByTimeAsync(5_000)
    button('Остановить запись').click()
    await vi.advanceTimersByTimeAsync(20_000)
    await settle()
    expect(mocks.mediaEnqueue).toHaveBeenCalledTimes(1)
  })
})


describe('P2 #206 private encrypted recording recovery UI',()=>{
  const id='12345678-1234-4123-8123-123456789abc'
  const draft={recordingId:id,kind:'audio',createdAt:Date.now(),
    expiresAt:Date.now()+300000,chunkCount:2,plainBytes:450,
    state:'interrupted'}

  it('loads only local ciphertext metadata, decrypts only on explicit preview click, revokes at logout',async()=>{
    mocks.draftList.mockResolvedValue([draft])
    const opened=vi.fn(()=> 'blob:private-ephemeral')
    const revoked=vi.fn()
    Object.defineProperty(URL,'createObjectURL',{configurable:true,value:opened})
    Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:revoked})
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    expect(document.querySelector('[data-testid="camera-encrypted-draft-recovery"]')).not.toBeNull()
    expect(document.body.textContent).toContain('Прервана')
    expect(mocks.draftPrivateReview).not.toHaveBeenCalled()
    const btn=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='Просмотреть локально')!
    btn.click();await settle()
    expect(mocks.draftPrivateReview).toHaveBeenCalledWith(id)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="camera-private-draft-preview"]')).not.toBeNull()
    activeSession.value=null;await settle()
    expect(revoked).toHaveBeenCalledWith('blob:private-ephemeral')
    expect(document.querySelector('[data-testid="camera-private-draft-preview"]')).toBeNull()
  })

  it('never shows reviewed data if identity changes during slow AEAD read',async()=>{
    const pending=deferred<Blob>()
    mocks.draftList.mockResolvedValue([draft])
    mocks.draftPrivateReview.mockReturnValue(pending.promise)
    const opened=vi.fn(()=>'blob:should-not-exist')
    Object.defineProperty(URL,'createObjectURL',{configurable:true,value:opened})
    Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:vi.fn()})
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    ;[...document.querySelectorAll('button')]
      .find(x=>x.textContent?.trim()==='Просмотреть локально')!.click()
    await settle()
    activeSession.value=null
    pending.resolve(new Blob([new Uint8Array(450)],{type:'audio/webm'}))
    await settle()
    expect(opened).not.toHaveBeenCalled()
    expect(document.querySelector('[data-testid="camera-private-draft-preview"]')).toBeNull()
  })

  it('requires confirmation before deleting local encrypted scratch and refreshes list',async()=>{
    mocks.draftList.mockResolvedValueOnce([draft]).mockResolvedValue([])
    Object.defineProperty(window,'confirm',{configurable:true,value:vi.fn(()=>false)})
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    let button=[...document.querySelectorAll('button')]
      .find(x=>x.textContent?.trim()==='Удалить фрагменты')!
    button.click();await settle()
    expect(mocks.draftDelete).not.toHaveBeenCalled()
    Object.defineProperty(window,'confirm',{configurable:true,value:vi.fn(()=>true)})
    button.click();await settle()
    expect(mocks.draftDelete).toHaveBeenCalledWith(id)
    expect(document.querySelector('[data-testid="camera-encrypted-draft-recovery"]')).toBeNull()
  })

  it('runs bounded encrypted scratch expiry GC on mount and never crosses identity',async()=>{
    mocks.draftPurge.mockResolvedValueOnce(25).mockResolvedValueOnce(25)
      .mockResolvedValueOnce(7)
    mocks.draftList.mockResolvedValue([])
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    expect(mocks.draftPurge).toHaveBeenCalledTimes(3)
    expect(mocks.draftPurge).toHaveBeenNthCalledWith(1,25)
    expect(mocks.draftPurge).toHaveBeenNthCalledWith(2,25)
    expect(mocks.draftPurge).toHaveBeenNthCalledWith(3,25)
    expect(mocks.draftList).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="camera-encrypted-draft-recovery"]')).toBeNull()
  })

  it('offers explicit abandoned check only for lease-backed writing drafts',async()=>{
    const writing={...draft,state:'writing',recoveryAvailable:true}
    mocks.draftList.mockResolvedValueOnce([writing]).mockResolvedValueOnce([
      {...writing,state:'interrupted'},
    ])
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    expect(document.querySelector('[data-testid="camera-encrypted-draft-recovery"]')).not.toBeNull()
    expect(document.body.textContent).toContain('Возможна незавершённая запись')
    expect([...document.querySelectorAll('button')].some(b=>
      b.textContent?.trim()==='Просмотреть локально')).toBe(false)
    expect([...document.querySelectorAll('button')].some(b=>
      b.textContent?.trim()==='Удалить фрагменты')).toBe(false)
    button('Проверить прерванную запись').click();await settle()
    expect(mocks.draftRecover).toHaveBeenCalledWith(id)
    expect(document.body.textContent).toContain('Прервана')
    expect(mocks.mediaEnqueue).not.toHaveBeenCalled()
    expect(mocks.draftPrivateReview).not.toHaveBeenCalled()
  })

  it('does not classify a live-other-tab writer as abandoned on BUSY Web Lock',async()=>{
    mocks.draftList.mockResolvedValue([{...draft,state:'writing',recoveryAvailable:true}])
    mocks.draftRecover.mockRejectedValueOnce(Error('camera.recording_writer_busy'))
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    button('Проверить прерванную запись').click();await settle()
    expect(document.body.textContent).toContain('camera.recording_writer_busy')
    expect(document.body.textContent).toContain('Возможна незавершённая запись')
    expect(mocks.draftPrivateReview).not.toHaveBeenCalled()
    expect(mocks.draftDelete).not.toHaveBeenCalled()
  })

  it('never makes a writing draft eligible for review or confirmed deletion',async()=>{
    mocks.draftList.mockResolvedValue([{...draft,state:'writing'}])
    await mount()
    requests[0]!.resolve(media().stream)
    await settle()
    await openCameraPanel('settings')
    expect(document.querySelector('[data-testid="camera-encrypted-draft-recovery"]')).toBeNull()
    expect(mocks.draftPrivateReview).not.toHaveBeenCalled()
    expect(mocks.draftDelete).not.toHaveBeenCalled()
  })
})

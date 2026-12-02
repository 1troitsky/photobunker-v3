import {revokeGeolocation} from './helpers/native-permissions'
import {expect,test,type Browser,type Page} from '@playwright/test'

async function requestGpsFromApprovedSheet(page:Page):Promise<void>{
  await page.getByTestId('camera-gps-pill').click()
  await page.getByTestId('camera-gps-locate').click()
  await page.getByTestId('camera-sheet-close').click()
}
type GeoOptions=Readonly<{enableHighAccuracy?:boolean;maximumAge?:number;timeout?:number}>
type SyntheticPosition={latitude:number;longitude:number;accuracy:number}
const validFix:SyntheticPosition={latitude:38.487329,longitude:-122.893741,accuracy:4.5}

async function register(page:Page):Promise<void>{
  await page.goto('/settings')
  await page.getByRole('button',{name:'Создать ключ'}).click()
  await page.getByLabel('Я сохранил ключ восстановления').check()
  await page.getByRole('button',{name:'Завершить регистрацию'}).click()
  await expect(page.locator('[data-testid="shell-status-link"][data-session-state="online"]')).toBeVisible()
}

async function cameraReady(page:Page,assignmentId?:string):Promise<void>{
  await page.goto(assignmentId?'/camera?assignmentId='+assignmentId:'/camera')
  if(assignmentId){
    await page.getByTestId('camera-open-assignment').click()
    await expect(page.locator('#camera-assignment')).toHaveValue(assignmentId,{timeout:30000})
    await page.getByTestId('camera-sheet-close').click()
  }
  await expect.poll(()=>page.locator('video')
    .evaluate(el=>(el as HTMLVideoElement).videoWidth),{timeout:30000})
    .toBeGreaterThan(0)
  await expect(page.getByRole('button',{name:'Сделать снимок'})).toBeEnabled()
}

async function localPhotos(page:Page){
  return page.evaluate(async()=>{
    const m=await import('/src/features/photo-sync/application/p1-photo.ts')
    return (await m.listLocalPhotos()).map(photo=>({
      photoId:photo.photoId,state:photo.state,contract:m.signedPhotoContract(photo),
      assetTypes:photo.assets.map(asset=>asset.blob.type),
    }))
  })
}

async function makeSignedGpsRequiredAssignment(page:Page):Promise<string>{
  const title='Synthetic QA GPS consent assignment'
  await page.goto('/assignments')
  await page.getByRole('button',{name:'Новое задание',exact:true}).click()
  await page.locator('#assignment-title').fill(title)
  await page.getByRole('tab',{name:'Правила',exact:true}).click()
  await page.locator('[name="gpsRequired"]').check()
  await page.getByTestId('assignment-editor-save').click()
  const card=page.getByTestId(/^assignment-card-/).filter({hasText:title})
  await expect(card.getByText('В работе',{exact:true})).toBeVisible()
  const id=(await card.getAttribute('data-testid'))!.slice('assignment-card-'.length)
  await expect.poll(()=>page.evaluate(async id=>{
    const {listAllServerAssignments}=await import('/src/features/assignments/application/assignment-outbox.ts')
    const row=(await listAllServerAssignments()).find(row=>row.assignmentId===id)
    return row?.policyRevision===2&&JSON.parse(row.policyAmendmentContract??'{}').requiredGps
  },id)).toBe(true)
  return id
}

test('P2 #208 explicit high-accuracy GPS request, private AES-GCM capture and no plaintext network leak',async({browser})=>{
  test.setTimeout(170000)
  const context=await browser.newContext({
    permissions:['camera','geolocation'],
    geolocation:validFix,
  })
  const page=await context.newPage()
  const requests:string[]=[]
  page.on('request',request=>{
    // No sensitive value is printed. Requests are inspected inside the test.
    requests.push(request.url()+'\n'+(request.postData()??''))
  })
  try{
    await register(page)
    // Wrap the actual Chromium geolocation API, not its result or permissions.
    await page.addInitScript(()=>{
      const geo=navigator.geolocation
      const native=geo.getCurrentPosition.bind(geo)
      const calls:GeoOptions[]=[]
      Object.defineProperty(window,'__p2gpsOptions',{configurable:true,value:calls})
      Object.defineProperty(geo,'getCurrentPosition',{
        configurable:true,value:(success:PositionCallback,
          error?:PositionErrorCallback,options?:PositionOptions)=>{
          calls.push({
            enableHighAccuracy:options?.enableHighAccuracy,
            maximumAge:options?.maximumAge,timeout:options?.timeout,
          })
          return native(success,error,options)
        },
      })
    })
    await cameraReady(page)
    expect(await page.evaluate(()=>(window as any).__p2gpsOptions?.length)).toBe(0)
    await expect(page.getByText(/GPS получен/)).toHaveCount(0)
    await requestGpsFromApprovedSheet(page)
    await expect(page.getByTestId('camera-gps-pill')).toContainText('GPS ±',{timeout:20000})
    expect(await page.evaluate(()=>(window as any).__p2gpsOptions)).toEqual([{
      enableHighAccuracy:true,maximumAge:0,timeout:12000,
    }])
    await context.setOffline(true)
    await page.getByRole('button',{name:'Сделать снимок'}).click()
    await expect(page.getByText(/Зашифровано и сохранено локально/))
      .toBeVisible({timeout:30000})
    const photos=await localPhotos(page)
    expect(photos).toHaveLength(1)
    expect(photos[0]!.assetTypes).toEqual([
      'application/octet-stream','application/octet-stream',
    ])
    expect(photos[0]!.contract).not.toContain(String(validFix.latitude))
    expect(photos[0]!.contract).not.toContain(String(validFix.longitude))
    const saved=await page.evaluate(async photoId=>{
      const m=await import('/src/features/photo-sync/application/p1-photo.ts')
      return m.readLocalPhotoMetadata(photoId)
    },photos[0]!.photoId)
    expect(saved.gps).toBeDefined()
    expect(saved.gps?.latitude).toBeCloseTo(validFix.latitude,5)
    expect(saved.gps?.longitude).toBeCloseTo(validFix.longitude,5)
    expect(saved.gps?.accuracyMeters).toBe(validFix.accuracy)
    expect(saved.gps?.recordedAt).toBeLessThanOrEqual(saved.capturedAt+2000)
    expect(saved.capturedAt-(saved.gps?.recordedAt??0))
      .toBeLessThanOrEqual(120000)
    const wire=requests.join('\n')
    expect(wire).not.toContain(String(validFix.latitude))
    expect(wire).not.toContain(String(validFix.longitude))
  }finally{await context.close()}
})

test('P2 #208 signed required-GPS policy rejects denied capture offline, then accepts genuine consent',async({browser})=>{
  test.setTimeout(200000)
  const context=await browser.newContext({
    permissions:['camera'],
    geolocation:validFix,
  })
  const page=await context.newPage()
  try{
    await register(page)
    const assignmentId=await makeSignedGpsRequiredAssignment(page)
    await cameraReady(page,assignmentId)
    await page.getByTestId('camera-open-assignment').click()
    await expect(page.getByTestId('camera-required-gps'))
      .toHaveText('GPS обязателен по правилам задания')
    await page.getByTestId('camera-sheet-close').click()
    // A denied geolocation result belongs to the currently open assignment
    // sheet. Check it while the user can actually read it, then close it.
    await page.getByTestId('camera-gps-pill').click()
    await page.getByTestId('camera-gps-locate').click()
    await expect(page.getByTestId('camera-gps-settings-status'))
      .toContainText('GPS недоступен',{timeout:18000})
    await page.getByTestId('camera-sheet-close').click()
    await expect(page.getByText(/GPS получен/)).toHaveCount(0)
    await context.setOffline(true)
    await page.getByRole('button',{name:'Сделать снимок'}).click()
    // The approved Camera 1.2 shows the owner's signed mandatory GPS rule
    // in the assignment sheet, not a raw internal error code.
    await expect(page.getByTestId('camera-assignment-panel')).toBeVisible({timeout:30000})
    await expect(page.getByTestId('camera-required-gps'))
      .toHaveText('GPS обязателен по правилам задания')
    await page.getByTestId('camera-sheet-close').click()
    expect(await localPhotos(page)).toHaveLength(0)
    // Same signed, cached owner policy; permission is granted explicitly.
    await context.grantPermissions(['camera','geolocation'])
    await context.setGeolocation(validFix)
    await requestGpsFromApprovedSheet(page)
    await expect(page.getByTestId('camera-gps-pill')).toContainText('GPS ±',{timeout:15000})
    await page.getByRole('button',{name:'Сделать снимок'}).click()
    await expect(page.getByText(/Зашифровано и сохранено локально/))
      .toBeVisible({timeout:30000})
    const photos=await localPhotos(page)
    expect(photos).toHaveLength(1)
    const data=await page.evaluate(async photoId=>{
      const m=await import('/src/features/photo-sync/application/p1-photo.ts')
      return m.readLocalPhotoMetadata(photoId)
    },photos[0]!.photoId)
    expect(data.assignmentCapture?.assignmentId).toBe(assignmentId)
    expect(data.assignmentCapture?.policyRevision).toBe(2)
    expect(data.assignmentCapture?.capturedAt).toBe(data.capturedAt)
    expect(data.gps?.latitude).toBeCloseTo(validFix.latitude,5)
    expect(photos[0]!.contract).not.toContain(String(validFix.latitude))
  }finally{await context.close()}
})

test('P2 #208 3-minute-old GPS provider fix fails closed even with earlier consent',async({browser})=>{
  test.setTimeout(110000)
  const context=await browser.newContext({permissions:['camera']})
  const page=await context.newPage()
  try{
    await register(page)
    // Explicit negative fixture: Chromium cannot set stale timestamps
    // through context.setGeolocation. Simulate a misbehaving provider,
    // but keep real Key-Only auth, camera, Canvas and E2EE pipelines.
    await page.addInitScript(()=>{
      Object.defineProperty(navigator.geolocation,'getCurrentPosition',{
        configurable:true,value:(resolve:PositionCallback)=>{
          resolve({
            coords:{latitude:22.418921,longitude:80.519821,accuracy:9},
            timestamp:Date.now()-181000,
          } as GeolocationPosition)
        },
      })
    })
    await cameraReady(page)
    await requestGpsFromApprovedSheet(page)
    await expect(page.getByTestId('camera-gps-pill')).toContainText('GPS недоступен')
    await context.setOffline(true)
    await page.getByRole('button',{name:'Сделать снимок'}).click()
    await expect(page.getByText(/Зашифровано и сохранено локально/))
      .toBeVisible({timeout:25000})
    const photos=await localPhotos(page)
    expect(photos).toHaveLength(1)
    const data=await page.evaluate(async photoId=>{
      const m=await import('/src/features/photo-sync/application/p1-photo.ts')
      return m.readLocalPhotoMetadata(photoId)
    },photos[0]!.photoId)
    expect(data.gps).toBeUndefined()
  }finally{await context.close()}
})

test('P2 #208 revoking geolocation must invalidate old fix before another capture',async({browser})=>{
  test.setTimeout(135000)
  const context=await browser.newContext({
    permissions:['camera','geolocation'],geolocation:validFix,
  })
  const page=await context.newPage()
  try{
    await register(page)
    await cameraReady(page)
    await requestGpsFromApprovedSheet(page)
    await expect(page.getByTestId('camera-gps-pill')).toContainText('GPS ±')
    // Revoke geolocation while keeping camera. The old fix is recent,
    // so the 2-minute timestamp cutoff alone cannot protect consent.
    // Chromium can retain a prior per-origin geolocation grant across
    // Target the native GPS permission; retain the live camera stream.
    await revokeGeolocation(page)
    // This is a genuine browser permission transition (denied or prompt),
    // not just a mocked API callback or app error string.
    await expect.poll(()=>page.evaluate(async()=>
      (await navigator.permissions.query({name:'geolocation'})).state,
    )).not.toBe('granted')
    await requestGpsFromApprovedSheet(page)
    // A refused repeat must not leave prior consent/location visible even
    // if the browser never dispatches a conventional error callback.
    await expect.soft(page.getByText(/GPS получен/)).toHaveCount(0)
    await context.setOffline(true)
    await page.getByRole('button',{name:'Сделать снимок'}).click()
    await expect(page.getByText(/Зашифровано и сохранено локально/))
      .toBeVisible({timeout:30000})
    const photos=await localPhotos(page)
    expect(photos).toHaveLength(1)
    const data=await page.evaluate(async photoId=>{
      const m=await import('/src/features/photo-sync/application/p1-photo.ts')
      return m.readLocalPhotoMetadata(photoId)
    },photos[0]!.photoId)
    // A private fix must never survive explicit permission denial:
    // local AES-GCM alone does not make old consent reusable.
    expect(data.gps).toBeUndefined()
  }finally{await context.close()}
})

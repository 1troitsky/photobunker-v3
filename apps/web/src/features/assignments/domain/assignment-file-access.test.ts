import {describe,it,expect} from 'vitest'
import {signedEditAllowed,signedReplaceOriginal,signedViewMode,signedShareAllowed} from './assignment-file-access'
import {signedNumberFiles} from './assignment-file-number'
import {signedImportAllowed} from './assignment-import-policy'
import {assignmentEditScopes} from '../application/assignment-edit-guard'
const id='11111111-1111-4111-8111-111111111111'
const other='22222222-2222-4222-8222-222222222222'
const snapshot=(version:number,allowEdit:unknown)=>({policyRevision:2,policyAmendmentContract:JSON.stringify({version,allowEdit,allowImport:false,numberFiles:true})})
describe('Signed assignment editing policy',()=>{
  it('keeps legacy permissions and strictly validates v9',()=>{
    expect(signedEditAllowed({policyRevision:1})).toBe(true)
    for(const version of [1,2,3,4,5,6,7,8])expect(signedEditAllowed(snapshot(version,false))).toBe(true)
    expect(signedEditAllowed(snapshot(9,false))).toBe(false)
    expect(signedEditAllowed(snapshot(9,true))).toBe(true)
    expect(signedNumberFiles(snapshot(9,false))).toBe(true)
    expect(signedImportAllowed(snapshot(9,false))).toBe(false)
    for(const bad of [undefined,null,'false',0])expect(()=>signedEditAllowed(snapshot(9,bad))).toThrow('assignment.invalid_edit_policy')
    expect(signedEditAllowed(snapshot(10,true))).toBe(true)
    expect(signedEditAllowed(snapshot(11,true))).toBe(true)
    expect(signedEditAllowed(snapshot(12,true))).toBe(true)
    expect(()=>signedEditAllowed(snapshot(13,true))).toThrow('assignment.invalid_edit_policy')
  })
  it('retains legacy originals and validates v10 opt-in independently',()=>{
    expect(signedReplaceOriginal({policyRevision:1})).toBe(false)
    for(const version of [1,2,3,4,5,6,7,8,9])expect(signedReplaceOriginal(snapshot(version,true))).toBe(false)
    const v10=(replaceOriginal:unknown,allowEdit=true,allowedMedia=['photo'])=>({
      policyRevision:2,policyAmendmentContract:JSON.stringify({version:10,replaceOriginal,allowEdit,allowedMedia,allowImport:false,numberFiles:true}),
    })
    expect(signedReplaceOriginal(v10(true))).toBe(true)
    expect(signedReplaceOriginal(v10(false,false))).toBe(false)
    expect(signedNumberFiles(v10(true))).toBe(true)
    expect(signedImportAllowed(v10(true))).toBe(false)
    for(const input of [v10('true'),v10(true,false),v10(true,true,['video'])])
      expect(()=>signedReplaceOriginal(input)).toThrow('assignment.invalid_replacement_policy')
  })
  it('includes all known scopes and treats damaged capture/import claims as denied',()=>{
    expect(assignmentEditScopes({})).toEqual([])
    expect(assignmentEditScopes({capture:{assignmentId:id}},{assignmentId:id},{assignmentCatalogBinding:{assignmentId:other}})).toEqual([id,other])
    expect(assignmentEditScopes({assignmentImport:{contract:JSON.stringify({assignmentId:id})}})).toEqual([id])
    expect(assignmentEditScopes({capture:{contract:'broken'}})).toEqual(['invalid'])
    expect(assignmentEditScopes({assignmentId:'../unsafe'})).toEqual(['invalid'])
  })
})

describe('v11 member viewing ceiling',()=>{
  it('keeps legacy full access and fails closed for unknown or malformed modes',()=>{
    expect(signedViewMode({policyRevision:1})).toBe('full')
    for(let version=1;version<=10;version++)expect(signedViewMode(snapshot(version,true))).toBe('full')
    for(const viewMode of ['none','preview','full'] as const)
      expect(signedViewMode({policyRevision:2,policyAmendmentContract:JSON.stringify({version:11,viewMode})})).toBe(viewMode)
    for(const version of [11,12])for(const viewMode of [null,true,'all'])
      expect(()=>signedViewMode({policyRevision:2,policyAmendmentContract:JSON.stringify({version,viewMode})})).toThrow()
  })
})

  describe('v12 discretionary sharing',()=>{
    it('keeps legacy defaults and independently validates signed transfer permission',()=>{
      expect(signedShareAllowed({policyRevision:1})).toBe(true)
      expect(signedShareAllowed(snapshot(11,true))).toBe(true)
      const v12=(allowShare:unknown)=>({policyRevision:2,policyAmendmentContract:JSON.stringify({version:12,allowShare,viewMode:'full'})})
      expect(signedShareAllowed(v12(false))).toBe(false)
      expect(signedShareAllowed(v12(true))).toBe(true)
      expect(signedViewMode(v12(false))).toBe('full')
      for(const bad of [undefined,null,'false',0])expect(()=>signedShareAllowed(v12(bad))).toThrow('assignment.invalid_share_policy')
      expect(()=>signedShareAllowed(snapshot(13,true))).toThrow()
    })
  })

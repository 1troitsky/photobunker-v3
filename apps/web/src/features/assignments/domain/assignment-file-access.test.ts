import {describe,it,expect} from 'vitest'
import {signedEditAllowed} from './assignment-file-access'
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
    expect(()=>signedEditAllowed(snapshot(10,true))).toThrow('assignment.invalid_edit_policy')
  })
  it('includes all known scopes and treats damaged capture/import claims as denied',()=>{
    expect(assignmentEditScopes({})).toEqual([])
    expect(assignmentEditScopes({capture:{assignmentId:id}},{assignmentId:id},{assignmentCatalogBinding:{assignmentId:other}})).toEqual([id,other])
    expect(assignmentEditScopes({assignmentImport:{contract:JSON.stringify({assignmentId:id})}})).toEqual([id])
    expect(assignmentEditScopes({capture:{contract:'broken'}})).toEqual(['invalid'])
    expect(assignmentEditScopes({assignmentId:'../unsafe'})).toEqual(['invalid'])
  })
})

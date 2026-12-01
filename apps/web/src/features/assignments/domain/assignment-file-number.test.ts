import {describe,expect,it} from 'vitest'
import {assignmentFileName,signedNumberFiles,catalogAssignmentBinding} from './assignment-file-number'
import {signedImportAllowed} from './assignment-import-policy'
const id='11111111-1111-4111-8111-111111111111'
const policy=(version:number,numberFiles:unknown)=>({policyRevision:2,policyAmendmentContract:JSON.stringify({version,numberFiles,allowImport:false})})
describe('Assignment numbering',()=>{
  it('retains legacy names and recognizes only boolean signed v8 numbering',()=>{
    expect(signedNumberFiles({policyRevision:1})).toBe(false)
    for(const version of [1,2,3,4,5,6,7])expect(signedNumberFiles(policy(version,true))).toBe(false)
    expect(signedNumberFiles(policy(8,true))).toBe(true)
    expect(signedNumberFiles(policy(8,false))).toBe(false)
    expect(signedImportAllowed(policy(8,true))).toBe(false)
    for(const bad of [undefined,null,'true',1])expect(()=>signedNumberFiles(policy(8,bad))).toThrow('assignment.invalid_numbering_policy')
  })
  it('caches only valid confirmed assignment associations and uses the verified MIME extension',()=>{
    expect(catalogAssignmentBinding({assignmentId:id,assignmentFileNumber:2})).toEqual({assignmentId:id,fileNumber:2})
    expect(catalogAssignmentBinding({assignmentId:id,assignmentFileNumber:-1})).toEqual({assignmentId:id})
    expect(catalogAssignmentBinding({assignmentId:id})).toEqual({assignmentId:id})
    expect(catalogAssignmentBinding({assignmentId:'../unsafe',assignmentFileNumber:2})).toBeUndefined()
    expect(assignmentFileName(id,2,'misleading.jpg','video/webm')).toBe(id+'-0002.webm')
  })
  it('uses the exact ID and stable number, preserves safe extensions, rejects guessed numbers',()=>{
    expect(assignmentFileName(id,1,'private.JPG')).toBe(id+'-0001.jpg')
    expect(assignmentFileName(id,10001,'private.webm')).toBe(id+'-10001.webm')
    expect(assignmentFileName(id,2)).toBe(id+'-0002')
    expect(assignmentFileName(id,3,'../../secret.exe')).toBe(id+'-0003')
    for(const bad of [undefined,0,-1,1.1,'2',Number.MAX_SAFE_INTEGER+1])
      expect(assignmentFileName(id,bad,'private.wav')).toBeUndefined()
    expect(assignmentFileName('../unsafe',1,'private.wav')).toBeUndefined()
  })
})

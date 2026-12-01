import {describe,expect,it} from 'vitest'
import {appendReceivedPage,filterReceivedFiles,validMediaGrant,type ReceivedFile} from './received-files'
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const grant=(n:number)=>({grantId:id(n),ownerAccountId:id(90),mediaId:id(n+20),mediaType:'photo' as const,scope:'preview_read' as const,assignmentId:id(100),expiresAt:1000})
describe('Browser received grants',()=>{
  it('handles filtered sparse cursor pages without looping or accepting backwards/duplicate rows',()=>{
    const first=appendReceivedPage([],{items:[grant(1)],nextCursor:id(5)},null,validMediaGrant)
    const empty=appendReceivedPage(first.items,{items:[],nextCursor:id(8)},id(5),validMediaGrant)
    expect(appendReceivedPage(empty.items,{items:[grant(9)],nextCursor:null},id(8),validMediaGrant).items).toEqual([grant(1),grant(9)])
    for(const bad of [{items:[],nextCursor:id(5)},{items:[grant(1)],nextCursor:id(9)},{items:[grant(9)],nextCursor:id(7)}])
      expect(()=>appendReceivedPage(first.items,bad,id(5),validMediaGrant)).toThrow()
  })
  it('keeps assignment, type, expiry and private owner ID search independent of owned catalog',()=>{
    const row:ReceivedFile={protocol:'media',grant:grant(1),id:grant(1).mediaId,type:'photo'}
    expect(filterReceivedFiles([row],id(100),'photo','',999)).toEqual([row])
    expect(filterReceivedFiles([row],id(101),'all','',999)).toEqual([])
    expect(filterReceivedFiles([row],null,'audio','',999)).toEqual([])
    expect(filterReceivedFiles([row],null,'all','unmatched',999)).toEqual([])
    expect(filterReceivedFiles([row],null,'all','',1000)).toEqual([])
    expect(validMediaGrant({...grant(1),mediaType:'video'})).toBe(false)
  })
})

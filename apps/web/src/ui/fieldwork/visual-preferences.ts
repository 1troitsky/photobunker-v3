import { shallowRef } from 'vue'
import { appearanceStorageKey, displayedDock, savedDock, validateDock } from './dock-preferences'
import { savedLaunch, validateAppearance } from './appearance-preferences'
import type { LaunchPage, AppearanceStorage } from './appearance-preferences'

export type Theme = 'dark' | 'light' | 'system'
export type Accent = 'green' | 'gray' | 'amber' | 'coral'
export type TextSize = 'small' | 'normal' | 'large'
export type Language = 'auto' | 'ru' | 'en'
export type ResolvedLanguage='ru'|'en'

export interface VisualPreferences {
  readonly theme: Theme
  readonly accent: Accent
  readonly size: TextSize
  readonly language: Language
}

export const defaultVisual: VisualPreferences = Object.freeze({
  theme:'system',accent:'green',size:'normal',language:'auto',
})
export const accentColors: Readonly<Record<Accent,string>> = {
  green:'#1ed760', gray:'#a2aba3', amber:'#e7bb65', coral:'#ef9381',
}
export const visualChoices = {
  theme:['dark','light','system'],
  accent:['green','gray','amber','coral'],
  size:['small','normal','large'],
  language:['auto','en','ru'],
} as const

function deviceStorage():AppearanceStorage|null{
  try{return typeof window==='undefined'?null:window.localStorage}
  catch{return null}
}
export function validateVisual(raw:unknown):VisualPreferences|null{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
  const v=raw as Record<string,unknown>
  if(Object.keys(v).sort().join('|')!=='accent|language|size|theme'
    ||!visualChoices.theme.includes(v.theme as Theme)
    ||!visualChoices.accent.includes(v.accent as Accent)
    ||!visualChoices.size.includes(v.size as TextSize)
    ||!visualChoices.language.includes(v.language as Language))return null
  return {theme:v.theme as Theme,accent:v.accent as Accent,
    size:v.size as TextSize,language:v.language as Language}
}

export function readVisual(storage:AppearanceStorage|null=deviceStorage()):VisualPreferences{
  if(!storage)return {...defaultVisual}
  try{
    const raw=storage.getItem(appearanceStorageKey)
    if(!raw)return {...defaultVisual}
    const parsed:unknown=JSON.parse(raw)
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return {...defaultVisual}
    const bundle=parsed as Record<string,unknown>
    if(!validateAppearance(bundle))return {...defaultVisual}
    return validateVisual(bundle.visual)??{...defaultVisual}
  }catch{return {...defaultVisual}}
}
export const savedVisual = shallowRef<VisualPreferences>(readVisual())
export const displayedVisual = shallowRef<VisualPreferences>({...savedVisual.value})

export function resolveLanguage(language:Language,languages:readonly string[]=typeof navigator==='undefined'?[]:(navigator.languages?.length?navigator.languages:[navigator.language])):ResolvedLanguage{
  if(language!=='auto')return language
  // Respect the ordered system language preferences. English is the fallback.
  for(const value of languages){const code=value.toLowerCase().split(/[-_]/)[0];if(code==='en'||code==='ru')return code}
  return 'en'
}
export const displayedLanguage=shallowRef<ResolvedLanguage>(resolveLanguage(displayedVisual.value.language))

function resolveScheme(v:VisualPreferences):'dark'|'light' {
  if(v.theme!=='system')return v.theme
  try{return window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'}
  catch{return 'dark'}
}
function apply(v:VisualPreferences):void{
  if(typeof document==='undefined')return
  const root=document.documentElement
  const scheme=resolveScheme(v)
  root.dataset.uiScheme=scheme
  const language=resolveLanguage(v.language)
  displayedLanguage.value=language
  root.lang=language
  root.dataset.uiAccent=v.accent
  root.style.setProperty('--ui-text-scale',v.size==='small'?'0.92':v.size==='large'?'1.12':'1')
  // All UI colors come from semantic CSS tokens, not per-screen inline
  // styles. Never use image inversion, filters or pixel transforms.

}
export function previewVisual(raw:unknown):boolean{
  const next=validateVisual(raw)
  if(!next)return false
  displayedVisual.value=next
  apply(next)
  return true
}
export function restoreVisual():void{
  displayedVisual.value={...savedVisual.value}
  apply(savedVisual.value)
}
let initialized=false
export function initializeVisualAppearance():void{
  restoreVisual()
  if(initialized||typeof window==='undefined'||!window.matchMedia)return
  initialized=true
  window.addEventListener('languagechange',()=>{if(displayedVisual.value.language==='auto')apply(displayedVisual.value)})
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change',()=>{
    if(displayedVisual.value.theme==='system')apply(displayedVisual.value)
  })
}

/**
 * Persist Dock, start route and all visual choices in ONE validated v2 localStorage
 * document. Existing v1 Dock / v2 Launch data remains readable. No secrets stored.
 */
export function saveCompleteAppearance(
  dock:unknown, launch:unknown, visual:unknown,
  storage:AppearanceStorage|null=deviceStorage(),
):boolean{
  const base=validateAppearance({version:2,dock,launch})
  const prefs=validateVisual(visual)
  if(!base||!prefs||!storage||!validateDock(base.dock))return false
  try{
    storage.setItem(appearanceStorageKey,JSON.stringify({...base,visual:prefs}))
  }catch{return false}
  savedDock.value=[...base.dock]
  displayedDock.value=[...base.dock]
  savedLaunch.value=base.launch as LaunchPage
  savedVisual.value=prefs
  displayedVisual.value=prefs
  apply(prefs)
  return true
}

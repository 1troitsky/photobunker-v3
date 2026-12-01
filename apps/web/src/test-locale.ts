// Existing jsdom component tests use Russian UI labels. New locale tests
// explicitly exercise auto detection and both languages independently.
if(typeof navigator!=='undefined'&&typeof document!=='undefined'){
  Object.defineProperty(navigator,'languages',{configurable:true,value:['ru-RU']})
  Object.defineProperty(navigator,'language',{configurable:true,value:'ru-RU'})
}

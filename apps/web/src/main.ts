import { createApp, watch } from 'vue'
import App from './App.vue'
import { router } from './router'
import { brand } from './config/brand'
import { initializeVisualAppearance } from './ui/fieldwork/visual-preferences'
import './styles.css'
import './ui/fieldwork/theme-tokens.css'
import { ensureOwnExchangeKey } from './features/sharing/key-directory'
import { attachShareLifecycle, flushRecipientGrants } from './features/sharing/grant-flow'
import { attachAssignmentLifecycle, flushAssignmentOutbox } from './features/assignments/application/assignment-outbox'
import { activeSession, resumeExistingDevice, sessionBootstrapPending } from './features/identity/application/session'
import {flushContentEdits} from './features/local-storage/application/private-content-revision'
import { attachOutboxLifecycle, flushOutbox } from './features/photo-sync/application/p1-photo'
import { refreshRetentionHint } from './features/media/application/retention-hint'
import { attachMediaRetryCoordinator } from './features/media/application/media-retry-coordinator'
import { attachNotificationSyncLifecycle, requestNotificationSync } from './features/notifications/application/server-event-sync'

document.title = brand.name
initializeVisualAppearance()
// The loader is visible only during real initial identity bootstrap.
sessionBootstrapPending.value = true
// Anonymous Public Card and Install routes have no need to open the saved
// account's encrypted device envelope. Only a transition into a private
// route starts Identity bootstrap. Never trigger it for an external reader.
let identityBootstrapStarted=false
function beginPrivateIdentityBootstrap():void{
  if(identityBootstrapStarted)return
  identityBootstrapStarted=true
  void resumeExistingDevice()
    .catch(() => { /* invalid local state is denied by the PIN gate */ })
    .finally(() => { sessionBootstrapPending.value=false })
}
router.afterEach(to=>{
  if(to.meta.publicStandalone!==true)beginPrivateIdentityBootstrap()
})
// P0 deliberately does NOT register a Service Worker pending signed-release design.
createApp(App).use(router).mount('#app')
attachOutboxLifecycle()
attachShareLifecycle()
attachAssignmentLifecycle()
attachMediaRetryCoordinator()
attachNotificationSyncLifecycle()
window.addEventListener('online',()=>{void flushContentEdits().catch(()=>{})})
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void flushContentEdits().catch(()=>{})})
watch(activeSession, s => {
  // Welcome Loader 1.6 ends on a *locally decrypted, authenticated device*
  // rather than waiting for a remote login challenge to finish. Offline and
  // slow networks must not trap the user at «Входим в приложение...».
  // Server-only actions remain protected by s.online below.
  if(s)sessionBootstrapPending.value=false
  if(s?.online) {
    void requestNotificationSync()
    void refreshRetentionHint(s)
    void flushOutbox()
    void flushRecipientGrants()
    void flushAssignmentOutbox()
    void flushContentEdits().catch(()=>{})
    void ensureOwnExchangeKey().catch(() => { /* explicit UI retry */ })
  }
},{flush:'sync'})


import { createRouter, createWebHistory } from 'vue-router'
import { resolveStartRoute } from './ui/fieldwork/appearance-preferences'
import { activeSession } from './features/identity/application/session'
import {brand} from './config/brand'
import WelcomeView from './views/WelcomeView.vue'
import AssignmentsView from './views/AssignmentsView.vue'
import CaptureView from './views/CaptureView.vue'
import PhotoBrowserView from './views/PhotoBrowserView.vue'
import FileViewerView from './views/FileViewerView.vue'

const AuthorizationErrorView=()=>import('./views/AuthorizationErrorView.vue')
const AssignmentCreateView=()=>import('./views/AssignmentCreateView.vue')
const AssignmentEditorView=()=>import('./views/AssignmentEditorView.vue')
const AccountView=()=>import('./views/AccountView.vue')
const AppearanceView=()=>import('./views/AppearanceView.vue')
const DataStorageView=()=>import('./views/DataStorageView.vue')
const SettingsSearchView=()=>import('./views/SettingsSearchView.vue')
const HelpView=()=>import('./views/HelpView.vue')
const ContactsTeamsView=()=>import('./views/ContactsTeamsView.vue')
const NotificationsView=()=>import('./views/NotificationsView.vue')
const NotificationSettingsView=()=>import('./views/NotificationSettingsView.vue')
const MessagesView=()=>import('./views/MessagesView.vue')
const ProfileView=()=>import('./views/ProfileView.vue')
const ProfileEditView=()=>import('./views/ProfileEditView.vue')
const SecurityPrivacyView=()=>import('./views/SecurityPrivacyView.vue')
const PaymentsView=()=>import('./views/PaymentsView.vue')
const CheckoutView=()=>import('./views/CheckoutView.vue')
const InstallGuideView=()=>import('./views/InstallGuideView.vue')
const PublicCardView=()=>import('./views/PublicCardView.vue')

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: () => activeSession.value?resolveStartRoute():'/welcome' },
    { path: '/welcome', component: WelcomeView, meta: { title:'Welcome',standalone:true } },
    { path: '/welcome/create', component: WelcomeView, meta: { title:'Создать аккаунт',standalone:true } },
    { path: '/welcome/recover', component: WelcomeView, meta: { title:'Восстановить аккаунт',standalone:true } },
    { path: '/authorization-error', component: AuthorizationErrorView,
      meta: {title:'Ошибка доступа',standalone:true} },
    // Public install instructions are not proof of signed offline installability.
    { path: '/install', component: InstallGuideView,
      meta: {title:'Установка '+brand.name,standalone:true,publicStandalone:true} },
    // Anonymous encrypted safe-photo publication; every read checks expiry/revoke.
    { path: '/p/:token', component: PublicCardView,
      meta: {title:'Публичная карточка',standalone:true,publicStandalone:true} },
    { path: '/assignments', component: AssignmentsView, meta: { title: 'Задания' } },
    { path: '/assignments/new', component: AssignmentCreateView, meta: { title: 'Новое задание' } },
    { path: '/assignments/:assignmentId/edit', name: 'assignment-edit',
      component: AssignmentEditorView, meta: { title: 'Редактирование задания' } },
    { path: '/browser', component: PhotoBrowserView, meta: { title: 'Browser' } },
    { path: '/browser/file/:protocol/:id', name: 'browser-viewer',
      component: FileViewerView, meta: { title: 'Просмотр файла' } },
    // Reuse the same authorized, Local-First file lifecycle and E2EE
    // processing pipeline. The Editor is a distinct user-facing route,
    // not a second implementation of the JPEG/WAV/still engine.
    { path: '/browser/file/:protocol/:id/edit', name: 'browser-editor',
      component: FileViewerView, meta: { title: 'Редактирование файла' } },
    { path: '/camera', component: CaptureView, meta: { title: 'Камера' } },
    { path: '/contacts', component: ContactsTeamsView, meta: { title: 'Контакты и Команды' } },
    { path: '/settings', component: AccountView, meta: { title: 'Настройки' } },
    { path: '/settings/profile', component: ProfileView,
      meta: { title: 'Мой профиль' } },
    { path: '/settings/profile/edit', component: ProfileEditView,
      meta: { title: 'Настройки профиля' } },
    { path: '/settings/security', component: SecurityPrivacyView,
      meta: { title: 'Безопасность и приватность' } },
    { path: '/settings/payments', component: PaymentsView,
      meta: { title: 'Платежи и тарифы' } },
    { path: '/settings/payments/checkout', component: CheckoutView,
      meta: { title: 'Оформление подписки · Web3' } },
    { path: '/settings/appearance', component: AppearanceView,
      meta: { title: 'Оформление' } },
    { path: '/settings/storage', component: DataStorageView,
      meta: { title: 'Данные и хранилище' } },
    { path: '/settings/help', component: HelpView,
      meta: { title: 'Помощь и информация' } },
    { path: '/settings/search', component: SettingsSearchView,
      meta: { title: 'Поиск по настройкам' } },
    // Encrypted local inbox; does not imply server delivery or push.
    { path: '/notifications', component: NotificationsView,
      meta: { title: 'Уведомления' } },
    { path: '/notifications/settings', component: NotificationSettingsView,
      meta: { title: 'Настройки уведомлений' } },
    // E2EE device-local drafts ONLY; no Matrix send, remote rooms or delivery.
    { path: '/messages', component: MessagesView,
      meta: { title: 'Сообщения — локальные черновики' } },
    { path: '/:pathMatch(.*)*', redirect: '/assignments' },
  ],
})

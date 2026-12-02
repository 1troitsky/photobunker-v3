export interface SettingsEntry {
  id: string
  label: string
  description: string
  icon: 'edit'|'users'|'palette'|'bell'|'shield'|'database'|'credit'|'help'|'file'|'wrench'
  to: string
}
export interface SettingsGroup {
  id: string
  title: string
  entries: readonly SettingsEntry[]
}

export const settingsGroups: readonly SettingsGroup[] = [
  {
    id:'people',title:'Профиль и люди',entries:[
      {id:'profile-edit',label:'Настройки профиля',description:'Данные, видимость, онлайн-статус, команды',icon:'edit',to:'/settings/profile/edit'},
      {id:'contacts-teams',label:'Контакты и Команды',description:'Команды, контакты, Blacklist',icon:'users',to:'/contacts'},
    ],
  },
  {
    id:'application',title:'Приложение',entries:[
      {id:'appearance',label:'Оформление',description:'Тема, цвет, шрифт, запуск, язык',icon:'palette',to:'/settings/appearance'},
      {id:'notifications',label:'Уведомления',description:'Типы уведомлений и оповещения',icon:'bell',to:'/notifications/settings'},
    ],
  },
  {
    id:'security',title:'Безопасность и данные',entries:[
      {id:'security-privacy',label:'Безопасность и приватность',description:'PIN, устройства, ключи',icon:'shield',to:'/settings/security'},
      {id:'data-storage',label:'Данные и хранилище',description:'Место, резервные копии, кэш, перенос',icon:'database',to:'/settings/storage'},
    ],
  },
  {
    id:'subscription',title:'Подписка',entries:[
      {id:'payments',label:'Платежи и тарифы',description:'Планы, продление, история оплат',icon:'credit',to:'/settings/payments'},
    ],
  },
  {
    id:'information',title:'Информация',entries:[
      {id:'help',label:'Помощь, FAQ и О приложении',description:'Ответы, поддержка, версия',icon:'help',to:'/settings/help'},
      {id:'legal',label:'Условия и политика',description:'Условия использования, конфиденциальность',icon:'file',to:'/settings/help?section=terms'},
    ],
  },
  {
    id:'development',title:'Разработка',entries:[
      {id:'identity-access',label:'Устройство и диагностика',description:'Сессия, доступ и устройство',icon:'wrench',to:'/settings?section=access'},
    ],
  },
]

export const availableSettingsRoutes = settingsGroups.flatMap(group => group.entries.map(entry => entry.to))

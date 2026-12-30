import type { StringKey } from './strings'

export type SectionId =
  | 'account'
  | 'aiModel'
  | 'aiMedia'
  | 'general'
  | 'dock'
  | 'desktop'
  | 'butler'
  | 'aiPet'
  | 'piAgent'
  | 'integrations'
  | 'skills'
  | 'plugins'
  | 'about'

export const SECTIONS: readonly { id: SectionId; labelKey: StringKey }[] = [
  { id: 'account', labelKey: 'setSecAccount' },
  { id: 'aiModel', labelKey: 'setSecAiModel' },
  { id: 'aiMedia', labelKey: 'setSecAiMedia' },
  { id: 'general', labelKey: 'setSecGeneral' },
  { id: 'dock', labelKey: 'setSecDock' },
  { id: 'desktop', labelKey: 'setSecDesktop' },
  { id: 'butler', labelKey: 'setSecButler' },
  { id: 'aiPet', labelKey: 'setSecAiPet' },
  { id: 'piAgent', labelKey: 'setSecPiAgent' },
  { id: 'integrations', labelKey: 'setSecIntegrations' },
  { id: 'skills', labelKey: 'setSecSkills' },
  { id: 'plugins', labelKey: 'setSecPlugins' },
  { id: 'about', labelKey: 'setSecAbout' },
]

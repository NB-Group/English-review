/** 考纲数据集类型（与 data/kaogang/*.json 对齐） */

export interface Sense {
  pos: string
  zh: string
}

export interface Inflection {
  note: string
  form: string
}

export interface Example {
  en: string
  zh: string
  rewrite: string | null
}

export interface Derivation {
  word: string
  pos: string
  zh: string
}

export interface WordEntry {
  no: number
  headword: string
  stars: 0 | 1 | 2 | 3
  three_level: boolean
  ipa: string | null
  inflections: Inflection[]
  senses: Sense[]
  textbook_tags: string[]
  examples: Example[]
  derivations: Derivation[]
  phrases: string[]
  synonyms: string[]
  antonyms: string[]
  proverbs: string[]
  notes: string[]
  page: number
  _flags?: string[]
}

export interface PhraseEntry {
  no: number
  headword: string
  stars: 0 | 1 | 2 | 3
  three_level: boolean
  pos: string | null
  meaning: string
  textbook_tags: string[]
  examples: Example[]
  notes: string[]
  page: number
}

export interface Sentence {
  id: string
  kind: 'word' | 'phrase'
  entry_no: number
  headword: string
  page: number
  en: string
  zh: string
  rewrite: string | null
}

export interface IrregularVerb {
  group: string
  infinitive: string
  ipa: string | null
  past: string | string[]
  past_ipa: string | string[] | null
  pp: string | string[] | null
  pp_ipa: string | string[] | null
  note: string | null
  star: boolean
}

/** 用户侧 */

/** 清洗判定 */
export type TriageVerdict = 'fluent' | 'recognize' | 'unknown' | 'skip'

/** 掌握维度 */
export type Dim = 'w1' | 'w2' | 's1' | 's2'

/** 目标等级（词集 → 等级） */
export type GoalLevel = 'skip' | 'recognize' | 'dictation' | 'sentence' | 'full'

export type ChineseGrade = 'again' | 'hard' | 'good' | 'easy'

export interface ChineseCardState {
  dueAt: string
  intervalDays: number
  lapseCount: number
  lastGrade?: ChineseGrade
  updatedAt: string
}

export interface GoalRule {
  id: string
  scope: { stars?: number[]; kind?: 'word' | 'phrase'; threeLevelOnly?: boolean }
  level: GoalLevel
}

/** FSRS 卡片状态（ts-fsrs Card 的可序列化子集） */
export interface FsrsState {
  due: number // epoch ms
  stability: number
  difficulty: number
  elapsed_days: number
  scheduled_days: number
  reps: number
  lapses: number
  state: 0 | 1 | 2 | 3 // ts-fsrs 5.x: New=0 Learning=1 Review=2 Relearning=3
}

export interface EntryProgress {
  triage: TriageVerdict | null
  dims: Partial<Record<Dim, FsrsState>>
  degraded?: boolean // 抽查失败被降级
  lastSeenAt?: number // 最近一次进入学习卡片的时间
}

export type SweepMode = 'en2zh-choice' | 'en2zh-fill' | 'zh2en-choice' | 'zh2en-fill' | 'combo'
export type SweepScope = 'all' | 'word' | 'phrase' | 'unknown'

/** 暴力清扫进度（随档案云同步，多端接续） */
export interface SweepState {
  stage: 'setup' | 'run' | 'dictation' | 'done'
  mode: SweepMode
  scope: SweepScope
  queue: string[]
  idx: number
  total: number
  right: number
  wrong: number
  unsure: number
  retry: Record<string, number>
  wrongSet: string[]
  dictTotal: number
  dictRight: number
  dictWrongTotal: number
}

export interface UserProfile {
  name: string
  goals: GoalRule[]
  progress: Record<string, EntryProgress> // key: "w:598" / "p:22"
  sentenceProgress: Record<string, Partial<Record<Dim, FsrsState>>> // key: sentence id
  chineseProgress?: Record<string, ChineseCardState>
  sweep?: SweepState
  dailyQuota: { triage: number; spotcheck: number; newWords: number }
  createdAt: number
}

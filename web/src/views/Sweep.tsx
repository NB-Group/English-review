import { useEffect, useMemo, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import type { Dataset } from '../lib/data'
import { grade, type Grade } from '../lib/grader'
import { useProfile } from '../lib/store'
import { speak } from '../lib/tts'

/** 暴力清扫：任选 方向（英翻中 / 中翻英）× 题型（选择题 / 填空题）。
 *  combo 模式：先英翻中选择题，不会的进中默英。状态存 localStorage。 */

interface SweepItem {
  key: string
  kind: 'word' | 'phrase'
  en: string
  zh: string
  ipa: string | null
  stars: number
}

type Stage = 'setup' | 'run' | 'dictation' | 'done'
export type SweepMode = 'en2zh-choice' | 'en2zh-fill' | 'zh2en-choice' | 'zh2en-fill' | 'combo'
type Scope = 'all' | 'word' | 'phrase' | 'unknown'

interface SweepState {
  stage: Stage
  mode: SweepMode
  scope: Scope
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

const STORE_KEY = 'kaogang_sweep_v2'

const MODE_META: Record<SweepMode, { label: string; sub: string }> = {
  'en2zh-choice': { label: '英翻中 · 选择题', sub: '看英文，四选一中文意思' },
  'en2zh-fill': { label: '英翻中 · 填空题', sub: '看英文，写中文意思' },
  'zh2en-choice': { label: '中翻英 · 选择题', sub: '看中文，四选一英文' },
  'zh2en-fill': { label: '中翻英 · 填空题', sub: '看中文，写英文（默写）' },
  combo: { label: '连扫：英翻中 → 中默英', sub: '选择题扫一遍，不会的再默写' },
}

function buildItems(ds: Dataset): SweepItem[] {
  const items: SweepItem[] = []
  for (const w of ds.words) {
    const zh = w.senses.map((s) => s.zh).join('；')
    if (!w.headword || !zh) continue
    items.push({ key: `w:${w.no}`, kind: 'word', en: w.headword, zh, ipa: w.ipa, stars: w.stars })
  }
  for (const p of ds.phrases) {
    if (!p.headword || !p.meaning) continue
    items.push({ key: `p:${p.no}`, kind: 'phrase', en: p.headword, zh: p.meaning, ipa: null, stars: p.stars })
  }
  return items
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function loadState(): SweepState | null {
  try {
    const raw = localStorage.getItem(STORE_KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as SweepState
    if (!s || !s.stage || !s.mode) return null
    return s
  } catch {
    return null
  }
}

function freshState(): SweepState {
  return {
    stage: 'setup', mode: 'en2zh-choice', scope: 'word',
    queue: [], idx: 0, total: 0,
    right: 0, wrong: 0, unsure: 0,
    retry: {}, wrongSet: [],
    dictTotal: 0, dictRight: 0, dictWrongTotal: 0,
  }
}

/** 中文意思填空判分（容错：分号/逗号拆开的义项任一对上即可） */
function normZh(s: string): string {
  return s.replace(/[\s，,。.、；;：:（）()【】\[\]{}"“”'‘’!?！？]/g, '').toLowerCase()
}
function gradeZh(user: string, zh: string): Grade {
  const u = normZh(user)
  if (!u) return 'wrong'
  const full = normZh(zh)
  if (u === full) return 'exact'
  const segs = zh.split(/[；;，,、/]/).map(normZh).filter(Boolean)
  if (segs.includes(u)) return 'exact'
  if (u.length >= 2 && full.includes(u)) return 'near'
  if (segs.some((s) => s.length >= 2 && s.includes(u))) return 'near'
  return 'wrong'
}

function Speaker({ word, big = false }: { word: string; big?: boolean }) {
  return (
    <button
      onClick={() => speak(word)}
      onContextMenu={(e) => { e.preventDefault(); speak(word, { slow: true }) }}
      title="点击朗读 · 右键慢速"
      className={`push push-blue !px-0 ${big ? 'size-14 text-xl' : 'size-10 text-base'}`}
    >
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" strokeLinecap="round"/></svg>
    </button>
  )
}

export default function Sweep({ ds }: { ds: Dataset }) {
  const profile = useProfile((s) => s.profile)
  const reduce = useReducedMotion()
  const items = useMemo(() => buildItems(ds), [ds])
  const itemByKey = useMemo(() => new Map(items.map((it) => [it.key, it])), [items])

  const [state, setState] = useState<SweepState>(() => loadState() ?? freshState())
  const [setupScope, setSetupScope] = useState<Scope>(() => (loadState()?.scope ?? 'word'))
  const [setupMode, setSetupMode] = useState<SweepMode>(() => (loadState()?.mode ?? 'en2zh-choice'))

  const [picked, setPicked] = useState<number | null>(null)
  const [result, setResult] = useState<'right' | 'wrong' | 'unsure' | null>(null)
  const [fillInput, setFillInput] = useState('')
  const [fillGrade, setFillGrade] = useState<Grade | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const autoTimer = useRef<number | undefined>(undefined)

  // 持久化
  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)) } catch { /* 忽略 */ }
  }, [state])

  const cur = state.stage === 'run' || state.stage === 'dictation'
    ? itemByKey.get(state.queue[state.idx] ?? '') ?? null
    : null

  // 当前题目类型（combo 的第一阶段按英翻中选择题处理）
  const mode: SweepMode = state.stage === 'dictation' ? 'zh2en-fill'
    : state.mode === 'combo' ? 'en2zh-choice' : state.mode
  const isChoice = mode === 'en2zh-choice' || mode === 'zh2en-choice'
  const dir: 'en2zh' | 'zh2en' = mode === 'zh2en-choice' || mode === 'zh2en-fill' ? 'zh2en' : 'en2zh'

  // 换题时清掉临时状态
  useEffect(() => {
    setPicked(null); setResult(null); setFillInput(''); setFillGrade(null)
    window.clearTimeout(autoTimer.current)
    if ((state.stage === 'run' || state.stage === 'dictation') && cur) {
      if (dir === 'en2zh') speak(cur.en)
      else setTimeout(() => inputRef.current?.focus(), 80)
    }
    return () => window.clearTimeout(autoTimer.current)
  }, [state.stage, state.idx, cur?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  // 选择题选项：正确项 + 3 个同类型干扰项
  const options = useMemo(() => {
    if (!cur || !isChoice) return []
    if (dir === 'en2zh') {
      const pool = items.filter((it) => it.kind === cur.kind && it.zh !== cur.zh)
      const out: string[] = []
      const seen = new Set<string>([cur.zh])
      for (const it of shuffle(pool)) {
        if (seen.has(it.zh)) continue
        seen.add(it.zh); out.push(it.zh)
        if (out.length >= 3) break
      }
      return shuffle([{ text: cur.zh, correct: true }, ...out.map((t) => ({ text: t, correct: false }))])
    }
    const pool = items.filter((it) => it.kind === cur.kind && it.en !== cur.en)
    const out: string[] = []
    const seen = new Set<string>([cur.en])
    for (const it of shuffle(pool)) {
      if (seen.has(it.en)) continue
      seen.add(it.en); out.push(it.en)
      if (out.length >= 3) break
    }
    return shuffle([{ text: cur.en, correct: true }, ...out.map((t) => ({ text: t, correct: false }))])
  }, [cur, items, isChoice, dir])

  const unknownKeys = useMemo(() => {
    const keys: string[] = []
    for (const it of items) {
      const p = profile.progress[it.key]
      if (p && (p.triage === 'unknown' || p.triage === 'recognize' || p.degraded)) keys.push(it.key)
    }
    return keys
  }, [items, profile])

  const scopeKeys = (scope: Scope): string[] => {
    if (scope === 'word') return items.filter((it) => it.kind === 'word').map((it) => it.key)
    if (scope === 'phrase') return items.filter((it) => it.kind === 'phrase').map((it) => it.key)
    if (scope === 'unknown') return unknownKeys
    return items.map((it) => it.key)
  }
  const scopeCount = (scope: Scope) => scopeKeys(scope).length

  /* ── 开始 ── */
  const startKeys = (keys: string[], m: SweepMode, scope: Scope) => {
    if (keys.length === 0) return
    setState({
      ...freshState(),
      stage: 'run',
      mode: m,
      scope,
      queue: shuffle(keys),
      total: keys.length,
    })
  }
  const start = (scope: Scope, m: SweepMode) => startKeys(scopeKeys(scope), m, scope)
  const restartAll = () => start(state.scope, state.mode)
  const restartRemaining = () => {
    const keys = state.wrongSet.filter((k) => itemByKey.has(k))
    if (keys.length === 0) return
    // combo 的剩余词是默写没拿下的 → 直接进中默英
    startKeys(keys, state.mode === 'combo' ? 'zh2en-fill' : state.mode, state.scope)
  }

  /* ── 记录一次作答 ── */
  const recordResult = (r: 'right' | 'wrong' | 'unsure') => {
    if (!cur) return
    const key = cur.key
    const isCombo = state.mode === 'combo' && state.stage === 'run'
    setState((s) => {
      const next = { ...s }
      if (r === 'right') {
        next.right = s.right + 1
        if (next.wrongSet.includes(key)) next.wrongSet = next.wrongSet.filter((k) => k !== key)
      } else {
        if (r === 'unsure') next.unsure = s.unsure + 1
        else next.wrong = s.wrong + 1
        if (!next.wrongSet.includes(key)) next.wrongSet = [...next.wrongSet, key]
        if (!isCombo) {
          // 单模式：错的再打一遍（最多 2 次）
          const tries = (next.retry[key] ?? 0) + 1
          next.retry = { ...next.retry, [key]: tries }
          if (tries < 2) next.queue = [...next.queue, key]
        }
      }
      return next
    })
  }

  /* ── 选择题作答 ── */
  const answerChoice = (i: number | null) => {
    if (!cur || result) return
    const r: 'right' | 'wrong' | 'unsure' = i === null ? 'unsure' : options[i]?.correct ? 'right' : 'wrong'
    setPicked(i)
    setResult(r)
    recordResult(r)
    if (r === 'right') autoTimer.current = window.setTimeout(() => advance(), 550)
  }

  /* ── 填空题作答 ── */
  const submitFill = (answer?: string) => {
    if (!cur || fillGrade) return
    const val = answer ?? fillInput
    let g: Grade
    if (dir === 'zh2en') {
      const accepted = [cur.en, ...cur.en.split('/')].map((s) => s.trim()).filter(Boolean)
      g = grade(val, accepted)
    } else {
      g = gradeZh(val, cur.zh)
    }
    setFillGrade(g)
    const ok = g !== 'wrong'
    recordResult(ok ? 'right' : 'wrong')
    if (ok) autoTimer.current = window.setTimeout(() => advance(), 600)
  }

  /* ── 推进到下一题 ── */
  const advance = () => {
    setPicked(null); setResult(null); setFillInput(''); setFillGrade(null)
    setState((s) => {
      const next = { ...s, idx: s.idx + 1 }
      if (next.idx >= next.queue.length) {
        if (s.stage === 'run' && s.mode === 'combo') {
          const dictQueue = shuffle(s.wrongSet)
          if (dictQueue.length === 0) {
            next.stage = 'done'
          } else {
            next.stage = 'dictation'
            next.queue = dictQueue
            next.idx = 0
            next.dictTotal = dictQueue.length
            next.dictRight = 0
            next.dictWrongTotal = 0
            next.retry = {}
            next.wrongSet = []
          }
        } else {
          next.stage = 'done'
        }
      }
      return next
    })
  }

  /* ── 连扫第二阶段：中默英 ── */
  const submitDict = (answer?: string) => {
    if (!cur || fillGrade) return
    const val = answer ?? fillInput
    const accepted = [cur.en, ...cur.en.split('/')].map((s) => s.trim()).filter(Boolean)
    const g = grade(val, accepted)
    setFillGrade(g)
    const key = cur.key
    if (g !== 'wrong') {
      setState((s) => ({
        ...s,
        dictRight: s.dictRight + 1,
        wrongSet: s.wrongSet.filter((k) => k !== key),
      }))
      autoTimer.current = window.setTimeout(() => advance(), 600)
    } else {
      setState((s) => {
        const next = { ...s }
        next.dictWrongTotal = s.dictWrongTotal + 1
        const tries = (next.retry[key] ?? 0) + 1
        next.retry = { ...next.retry, [key]: tries }
        if (tries < 2) next.queue = [...next.queue, key]
        if (!next.wrongSet.includes(key)) next.wrongSet = [...next.wrongSet, key]
        return next
      })
    }
  }

  /* ── 键盘：选择题 1-4 选项，空格/0 不清楚 ── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (state.stage !== 'run' || !isChoice || result) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.key >= '1' && e.key <= '4') answerChoice(Number(e.key) - 1)
      else if (e.key === '0' || e.key === ' ') { e.preventDefault(); answerChoice(null) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  /* ─────────────────────────── 渲染 ─────────────────────────── */

  if (state.stage === 'setup') {
    const scopeOpts: Array<{ v: Scope; label: string; n: number }> = [
      { v: 'word', label: '单词', n: scopeCount('word') },
      { v: 'phrase', label: '词组', n: scopeCount('phrase') },
      { v: 'all', label: '全部词条', n: scopeCount('all') },
      { v: 'unknown', label: '只扫不会的', n: scopeCount('unknown') },
    ]
    const modeOpts: SweepMode[] = ['en2zh-choice', 'en2zh-fill', 'zh2en-choice', 'zh2en-fill', 'combo']
    return (
      <div className="sweep-page">
        <div className="page-heading">
          <div>
            <div className="eyebrow">BRUTE FORCE SWEEP</div>
            <h1>暴力清扫。</h1>
            <p>选好范围和模式，扫到会为止。错题自动重来。</p>
          </div>
        </div>
        <div className="sweep-setup card">
          <div className="sweep-setup-section">
            <div className="sweep-setup-label">范围</div>
            <div className="choice-row">
              {scopeOpts.map((o) => (
                <button key={o.v} className={`choice${setupScope === o.v ? ' active' : ''}`}
                  disabled={o.v === 'unknown' && o.n === 0}
                  onClick={() => setSetupScope(o.v)}>
                  {o.label} {o.n}
                </button>
              ))}
            </div>
          </div>
          <div className="sweep-setup-section">
            <div className="sweep-setup-label">模式</div>
            <div className="choice-row">
              {modeOpts.map((m) => (
                <button key={m} className={`choice${setupMode === m ? ' active' : ''}`}
                  onClick={() => setSetupMode(m)} title={MODE_META[m].sub}>
                  {MODE_META[m].label}
                </button>
              ))}
            </div>
            <div className="sweep-setup-hint">{MODE_META[setupMode].sub}</div>
          </div>
          <div className="sweep-start-row">
            <button className="push sweep-start-btn" disabled={scopeCount(setupScope) === 0}
              onClick={() => start(setupScope, setupMode)}>
              开始清扫（{scopeCount(setupScope)} 条）
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (state.stage === 'done') {
    const combo = state.mode === 'combo'
    const doneMode: SweepMode = combo ? 'en2zh-choice' : state.mode
    return (
      <div className="sweep-page">
        <div className="page-heading">
          <div>
            <div className="eyebrow">SWEEP COMPLETE</div>
            <h1>扫完了。</h1>
          </div>
        </div>
        <div className="card sweep-done">
          <div className="sweep-done-stats">
            <div><b>{state.total}</b><span>总题数</span></div>
            <div><b>{combo ? state.right : state.right}</b><span>答对</span></div>
            <div><b>{state.wrong + state.unsure}</b><span>错 / 不清楚</span></div>
            {combo
              ? <div><b>{state.dictRight}</b><span>默写拿下</span></div>
              : <div><b>{state.wrongSet.length}</b><span>还没拿下</span></div>}
          </div>
          {state.wrongSet.length > 0 ? (
            <>
              <h2 className="sweep-done-title">还没拿下的 {state.wrongSet.length} 个</h2>
              <div className="sweep-wrong-list">
                {state.wrongSet.map((k) => {
                  const it = itemByKey.get(k)
                  if (!it) return null
                  return (
                    <div key={k} className="sweep-wrong-item">
                      <span className="sweep-wrong-en">{it.en}</span>
                      <span className="sweep-wrong-zh">{it.zh}</span>
                    </div>
                  )
                })}
              </div>
              <div className="sweep-done-actions">
                <button className="push" onClick={restartRemaining}>只练这些</button>
                <button className="push push-ghost" onClick={restartAll}>重新来一轮</button>
              </div>
            </>
          ) : (
            <>
              <p className="sweep-done-clear">全部拿下，一个不剩。</p>
              <div className="sweep-done-actions">
                <button className="push" onClick={restartAll}>再来一轮</button>
                <button className="push push-ghost" onClick={() => setState(freshState())}>换模式</button>
              </div>
            </>
          )}
          <div className="sweep-done-mode">{MODE_META[doneMode].label} · {state.scope === 'word' ? '单词' : state.scope === 'phrase' ? '词组' : state.scope === 'unknown' ? '只扫不会的' : '全部词条'}</div>
        </div>
      </div>
    )
  }

  if (!cur) {
    return (
      <div className="sweep-page">
        <div className="card sweep-done">
          <p>找不到题目了。</p>
          <button className="push" onClick={() => setState(freshState())}>回到开始</button>
        </div>
      </div>
    )
  }

  const stageLabel = state.stage === 'dictation' ? '中默英'
    : state.mode === 'combo' ? '英翻中' : MODE_META[state.mode].label.split(' · ')[0]

  /* ── 题干区 ── */
  const promptBlock = dir === 'en2zh' ? (
    <>
      <div className="sweep-word-row">
        <div className="sweep-word">{cur.en}</div>
        <Speaker word={cur.en} big />
      </div>
      {cur.ipa && <div className="sweep-ipa">{cur.ipa}</div>}
    </>
  ) : (
    <div className="sweep-zh">{cur.zh}</div>
  )

  return (
    <div className="sweep-page">
      <div className="sweep-top">
        <div className="sweep-top-label">{stageLabel}</div>
        <div className="duo-track sweep-track"><div className="duo-fill" style={{ width: `${(state.idx / Math.max(1, state.queue.length)) * 100}%` }} /></div>
        <div className="sweep-count">{state.idx + 1} / {state.queue.length}</div>
      </div>

      <motion.div
        key={`${cur.key}-${state.idx}`}
        initial={reduce ? false : { opacity: 0, x: 30 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.22 }}
        className="card sweep-card"
      >
        <div className="sweep-kind">{cur.kind === 'word' ? '单词' : '词组'}{cur.stars > 0 && <span className="sweep-stars">{'★'.repeat(cur.stars)}</span>}</div>

        {promptBlock}

        {isChoice ? (
          <>
            <div className="sweep-prompt">{dir === 'en2zh' ? '它的意思是？' : '英文是？'}</div>
            <div className="sweep-options">
              {options.map((opt, i) => {
                let cls = 'sweep-opt'
                if (result) {
                  if (opt.correct) cls += ' right'
                  else if (picked === i) cls += ' wrong'
                  else cls += ' dim'
                }
                return (
                  <button key={i} className={cls} disabled={!!result} onClick={() => answerChoice(i)}>
                    <span className="sweep-opt-key">{i + 1}</span>
                    <span>{opt.text}</span>
                  </button>
                )
              })}
            </div>
            {result ? (
              <div className={`sweep-feedback ${result === 'right' ? 'right' : 'wrong'}`}>
                {result === 'right' ? '✓ 对了' : result === 'unsure' ? '— 不清楚，记下了' : '✗ 选错了'}
                {result !== 'right' && (
                  <button className="push sweep-next" onClick={advance}>下一题</button>
                )}
              </div>
            ) : (
              <div className="sweep-unsure-row">
                <button className="sweep-unsure" onClick={() => answerChoice(null)}>不清楚（空格）</button>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="sweep-prompt">{dir === 'en2zh' ? '写出中文意思：' : '写出英文：'}</div>
            <input
              ref={inputRef}
              className="duo-input sweep-input"
              placeholder={dir === 'en2zh' ? '输入中文意思…' : '输入英文…'}
              value={fillInput}
              disabled={!!fillGrade}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => setFillInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (fillGrade) advance()
                  else if (fillInput.trim()) {
                    if (state.stage === 'dictation') submitDict()
                    else submitFill()
                  }
                }
              }}
            />
            {fillGrade ? (
              <div className={`sweep-feedback ${fillGrade !== 'wrong' ? 'right' : 'wrong'}`}>
                {fillGrade === 'exact' ? '✓ 完全正确' : fillGrade === 'near' ? '✓ 基本正确' : '✗ 写错了'}
                <span className="sweep-answer">正确答案：{dir === 'en2zh' ? cur.zh : cur.en}</span>
                <button className="push sweep-next" onClick={advance}>下一题（回车）</button>
              </div>
            ) : (
              <div className="sweep-unsure-row">
                <button className="push sweep-next" disabled={!fillInput.trim()}
                  onClick={() => (state.stage === 'dictation' ? submitDict() : submitFill())}>
                  检查（回车）
                </button>
                <button className="sweep-unsure"
                  onClick={() => (state.stage === 'dictation' ? submitDict('') : submitFill(''))}>
                  不会，直接看答案
                </button>
              </div>
            )}
          </>
        )}
      </motion.div>
    </div>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import type { Dataset } from '../lib/data'
import { grade, type Grade } from '../lib/grader'
import { useProfile } from '../lib/store'
import { speak } from '../lib/tts'

/** 暴力清扫：英翻中选择题 → 中默英默写。
 *  不搞间隔重复，就是扫：不会的进默写，默错的再打一遍。状态存 localStorage。 */

interface SweepItem {
  key: string
  kind: 'word' | 'phrase'
  en: string
  zh: string
  ipa: string | null
  stars: number
}

type Stage = 'setup' | 'quiz' | 'dictation' | 'done'

interface SweepState {
  stage: Stage
  queue: string[]
  idx: number
  quizTotal: number
  quizKnow: number
  quizUnsure: number
  quizWrong: number
  dictTotal: number
  dictRight: number
  dictWrongTotal: number
  retry: Record<string, number>
  wrongSet: string[]
}

const STORE_KEY = 'kaogang_sweep_v1'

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
    if (!s || !s.stage) return null
    return s
  } catch {
    return null
  }
}

function freshState(): SweepState {
  return {
    stage: 'setup', queue: [], idx: 0,
    quizTotal: 0, quizKnow: 0, quizUnsure: 0, quizWrong: 0,
    dictTotal: 0, dictRight: 0, dictWrongTotal: 0,
    retry: {}, wrongSet: [],
  }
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
  const [picked, setPicked] = useState<number | null>(null)
  const [quizResult, setQuizResult] = useState<'right' | 'wrong' | 'unsure' | null>(null)
  const [dictInput, setDictInput] = useState('')
  const [dictResult, setDictResult] = useState<Grade | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const autoTimer = useRef<number | undefined>(undefined)

  // 持久化
  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)) } catch { /* 忽略 */ }
  }, [state])

  const cur = state.stage === 'quiz' || state.stage === 'dictation'
    ? itemByKey.get(state.queue[state.idx] ?? '') ?? null
    : null

  // 换题时清掉临时状态
  useEffect(() => {
    setPicked(null); setQuizResult(null); setDictInput(''); setDictResult(null)
    window.clearTimeout(autoTimer.current)
    if (state.stage === 'quiz' && cur) speak(cur.en)
    if (state.stage === 'dictation') setTimeout(() => inputRef.current?.focus(), 80)
    return () => window.clearTimeout(autoTimer.current)
  }, [state.stage, state.idx, cur?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  // 选项：当前词的正确释义 + 3 个同类型干扰项
  const options = useMemo(() => {
    if (!cur) return []
    const pool = items.filter((it) => it.kind === cur.kind && it.zh !== cur.zh)
    const pickedDistractors: string[] = []
    const seen = new Set<string>([cur.zh])
    const shuffled = shuffle(pool)
    for (const it of shuffled) {
      if (seen.has(it.zh)) continue
      seen.add(it.zh)
      pickedDistractors.push(it.zh)
      if (pickedDistractors.length >= 3) break
    }
    return shuffle([{ zh: cur.zh, correct: true }, ...pickedDistractors.map((z) => ({ zh: z, correct: false }))])
  }, [cur, items])

  const unknownKeys = useMemo(() => {
    const keys: string[] = []
    for (const it of items) {
      const p = profile.progress[it.key]
      if (p && (p.triage === 'unknown' || p.triage === 'recognize' || p.degraded)) keys.push(it.key)
    }
    return keys
  }, [items, profile])

  /* ── 开始 ── */
  const start = (scope: 'all' | 'unknown') => {
    const keys = scope === 'unknown' ? unknownKeys : items.map((it) => it.key)
    if (keys.length === 0) return
    setState({ ...freshState(), stage: 'quiz', queue: shuffle(keys), quizTotal: keys.length })
  }

  const restartAll = () => start('all')

  const restartRemaining = () => {
    const keys = state.wrongSet.filter((k) => itemByKey.has(k))
    if (keys.length === 0) return
    setState({ ...freshState(), stage: 'dictation', queue: shuffle(keys), dictTotal: keys.length })
  }

  /* ── 英翻中：作答（记录结果，显示反馈；下一题由 advanceQuiz 推进） ── */
  const answerQuiz = (i: number | null) => {
    if (!cur || quizResult) return
    const result: 'right' | 'wrong' | 'unsure' = i === null ? 'unsure' : options[i]?.correct ? 'right' : 'wrong'
    setPicked(i)
    setQuizResult(result)
    setState((s) => {
      const next = { ...s }
      if (result === 'right') {
        next.quizKnow = s.quizKnow + 1
      } else {
        if (result === 'unsure') next.quizUnsure = s.quizUnsure + 1
        else next.quizWrong = s.quizWrong + 1
        if (!next.wrongSet.includes(cur.key)) next.wrongSet = [...next.wrongSet, cur.key]
      }
      return next
    })
    if (result === 'right') {
      autoTimer.current = window.setTimeout(() => advanceQuiz(), 550)
    }
  }

  const advanceQuiz = () => {
    setPicked(null); setQuizResult(null)
    setState((s) => {
      const next = { ...s, idx: s.idx + 1 }
      if (next.idx >= next.queue.length) {
        const dictQueue = shuffle(next.wrongSet)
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
      }
      return next
    })
  }

  /* ── 中默英 ── */
  const submitDict = (answer?: string) => {
    if (!cur || dictResult) return
    const val = answer ?? dictInput
    const accepted = [cur.en, ...cur.en.split('/')].map((s) => s.trim()).filter(Boolean)
    const g = grade(val, accepted)
    setDictResult(g)
    const key = cur.key
    if (g !== 'wrong') {
      setState((s) => ({
        ...s,
        dictRight: s.dictRight + 1,
        wrongSet: s.wrongSet.filter((k) => k !== key),
      }))
      autoTimer.current = window.setTimeout(() => advanceDict(), 600)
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

  const advanceDict = () => {
    setDictResult(null); setDictInput('')
    setState((s) => {
      const next = { ...s, idx: s.idx + 1 }
      if (next.idx >= next.queue.length) next.stage = 'done'
      return next
    })
  }

  /* ── 键盘 ── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (state.stage === 'quiz' && !quizResult) {
        if (e.key >= '1' && e.key <= '4') answerQuiz(Number(e.key) - 1)
        else if (e.key === '0' || e.key === ' ') { e.preventDefault(); answerQuiz(null) }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  /* ─────────────────────────── 渲染 ─────────────────────────── */

  if (state.stage === 'setup') {
    return (
      <div className="sweep-page">
        <div className="page-heading">
          <div>
            <div className="eyebrow">BRUTE FORCE SWEEP</div>
            <h1>暴力清扫。</h1>
            <p>先英翻中（选择题，不会就点「不清楚」），再中默英。不搞花样，扫到会为止。</p>
          </div>
        </div>
        <div className="sweep-setup card">
          <div className="sweep-setup-row">
            <div>
              <div className="sweep-setup-title">全部词条</div>
              <div className="sweep-setup-sub">{items.length} 条 · {ds.words.length} 词 + {ds.phrases.length} 词组</div>
            </div>
            <button className="push" onClick={() => start('all')}>开始清扫</button>
          </div>
          <div className="sweep-setup-row">
            <div>
              <div className="sweep-setup-title">只扫不会的</div>
              <div className="sweep-setup-sub">之前标记为「不会 / 认识但拼不准」的 {unknownKeys.length} 条</div>
            </div>
            <button className="push push-gold" disabled={unknownKeys.length === 0} onClick={() => start('unknown')}>
              只扫不会的
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (state.stage === 'done') {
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
            <div><b>{state.quizTotal}</b><span>英翻中总题数</span></div>
            <div><b>{state.quizKnow}</b><span>直接会</span></div>
            <div><b>{state.quizUnsure + state.quizWrong}</b><span>不清楚 / 选错</span></div>
            <div><b>{state.dictRight}</b><span>默写拿下</span></div>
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
              </div>
            </>
          )}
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

  /* ── 英翻中 ── */
  if (state.stage === 'quiz') {
    return (
      <div className="sweep-page">
        <div className="sweep-top">
          <div className="sweep-top-label">英翻中</div>
          <div className="duo-track sweep-track"><div className="duo-fill" style={{ width: `${(state.idx / Math.max(1, state.queue.length)) * 100}%` }} /></div>
          <div className="sweep-count">{state.idx + 1} / {state.queue.length}</div>
        </div>

        <motion.div
          key={cur.key}
          initial={reduce ? false : { opacity: 0, x: 30 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.22 }}
          className="card sweep-card"
        >
          <div className="sweep-kind">{cur.kind === 'word' ? '单词' : '词组'}{cur.stars > 0 && <span className="sweep-stars">{'★'.repeat(cur.stars)}</span>}</div>
          <div className="sweep-word-row">
            <div className="sweep-word">{cur.en}</div>
            <Speaker word={cur.en} big />
          </div>
          {cur.ipa && <div className="sweep-ipa">{cur.ipa}</div>}
          <div className="sweep-prompt">它的意思是？</div>

          <div className="sweep-options">
            {options.map((opt, i) => {
              let cls = 'sweep-opt'
              if (quizResult) {
                if (opt.correct) cls += ' right'
                else if (picked === i) cls += ' wrong'
                else cls += ' dim'
              }
              return (
                <button key={i} className={cls} disabled={!!quizResult} onClick={() => answerQuiz(i)}>
                  <span className="sweep-opt-key">{i + 1}</span>
                  <span>{opt.zh}</span>
                </button>
              )
            })}
          </div>

          {quizResult ? (
            <div className={`sweep-feedback ${quizResult === 'right' ? 'right' : 'wrong'}`}>
              {quizResult === 'right' ? '✓ 对了' : quizResult === 'unsure' ? '— 不清楚，记下了，待会默写' : '✗ 选错了，记下了，待会默写'}
              {quizResult !== 'right' && (
                <button className="push sweep-next" onClick={advanceQuiz}>下一题</button>
              )}
            </div>
          ) : (
            <div className="sweep-unsure-row">
              <button className="sweep-unsure" onClick={() => answerQuiz(null)}>不清楚（空格）</button>
            </div>
          )}
        </motion.div>
      </div>
    )
  }

  /* ── 中默英 ── */
  const dictOk = dictResult === 'exact' || dictResult === 'near'
  return (
    <div className="sweep-page">
      <div className="sweep-top">
        <div className="sweep-top-label">中默英</div>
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
        <div className="sweep-zh">{cur.zh}</div>
        <div className="sweep-prompt">写出英文：</div>
        <input
          ref={inputRef}
          className="duo-input sweep-input"
          placeholder="输入英文…"
          value={dictInput}
          disabled={!!dictResult}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => setDictInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              if (dictResult) advanceDict()
              else if (dictInput.trim()) submitDict()
            }
          }}
        />
        {dictResult ? (
          <div className={`sweep-feedback ${dictOk ? 'right' : 'wrong'}`}>
            {dictResult === 'exact' ? '✓ 完全正确' : dictResult === 'near' ? '✓ 基本正确（注意拼写）' : '✗ 写错了'}
            <span className="sweep-answer">正确答案：{cur.en}</span>
            <button className="push sweep-next" onClick={advanceDict}>下一题（回车）</button>
          </div>
        ) : (
          <div className="sweep-unsure-row">
            <button className="push sweep-next" disabled={!dictInput.trim()} onClick={() => submitDict()}>检查（回车）</button>
            <button className="sweep-unsure" onClick={() => submitDict('')}>不会，直接看答案</button>
          </div>
        )}
      </motion.div>
    </div>
  )
}

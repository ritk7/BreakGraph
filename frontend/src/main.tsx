import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, ArrowRight, Bell, Check, Cloud, FlaskConical, Pause, Play, ShieldCheck,
} from 'lucide-react'
import { api, liveSource, readOnly } from './api'
import type { Dashboard, DateRange, Explore, Review, Scenario, Updates, Variant } from './api'
import { BreakChart, Outcome, day, nightText, optionsBetween, useCountTo, walkthroughSteps } from './explorer'
import '@fontsource-variable/inter/opsz.css'
import './style.css'

const dateRange = (range: DateRange) => `${day(range.start)}–${day(range.end)}`
const studentText = (count: number) => `${count} ${count === 1 ? 'student' : 'students'}`
const planText = (count: number) => `${count} incomplete ${count === 1 ? 'plan' : 'plans'}`
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : 'The request failed.'

function headline(scenario: Scenario) {
  const closure = day(scenario.closure)
  if (!scenario.affected) {
    return scenario.unknown
      ? `A ${closure} closure leaves no known gaps, but ${studentText(scenario.unknown)} ${scenario.unknown === 1 ? 'has' : 'have'} not submitted dates.`
      : `A ${closure} closure leaves no known accommodation gaps.`
  }
  return `A ${closure} closure leaves ${studentText(scenario.affected)} with ${nightText(scenario.nights)} and no confirmed place to stay.`
}

function App() {
  const [data, setData] = useState<Dashboard>()
  const [explore, setExplore] = useState<Explore>()
  const [exploreError, setExploreError] = useState('')
  const [variant, setVariant] = useState<Variant>('pending')
  const [closure, setClosure] = useState('')
  const [selected, setSelected] = useState('C')
  const [allRows, setAllRows] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(true)
  const [simulationStale, setSimulationStale] = useState(false)
  const [review, setReview] = useState<Review>()
  const [noticeView, setNoticeView] = useState(false)
  const [noticeStudent, setNoticeStudent] = useState('')
  const [updates, setUpdates] = useState<Updates>()
  const [updatesError, setUpdatesError] = useState('')
  const [updatesRefresh, setUpdatesRefresh] = useState(0)
  const [approved, setApproved] = useState(false)
  const [playing, setPlaying] = useState(false)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])

  const stopWalkthrough = useCallback(() => {
    timers.current.forEach(clearTimeout)
    timers.current = []
    setPlaying(false)
  }, [])
  useEffect(() => stopWalkthrough, [stopWalkthrough])

  const refresh = useCallback(async (dates?: { proposed: string; comparison: string }) => {
    const query = dates ? `?${new URLSearchParams(dates)}` : ''
    try {
      setData(await api<Dashboard>(`/simulation${query}`))
      setSimulationStale(false)
    } catch (cause) {
      setSimulationStale(true)
      throw cause
    }
  }, [])

  const loadExplore = useCallback(async () => {
    try {
      const next = await api<Explore>('/simulation?view=explore')
      if (next.kind !== 'hypothetical' || !next.variants?.pending?.scenarios.length) {
        throw new Error('The explorer is unavailable on this API version.')
      }
      setExplore(next)
      setClosure(current => current || next.proposed_closure)
      setExploreError('')
    } catch (cause) {
      setExploreError(errorMessage(cause))
    }
  }, [])

  useEffect(() => {
    void Promise.all([
      refresh().catch(cause => setError(errorMessage(cause))),
      loadExplore(),
    ]).finally(() => setBusy(false))
  }, [refresh, loadExplore])

  useEffect(() => {
    if (!noticeView) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function fetchUpdates() {
      try {
        const query = noticeStudent ? `?${new URLSearchParams({ student_id: noticeStudent })}` : ''
        const next = await api<Updates>(`/updates${query}`)
        if (!active) return
        setUpdates(next)
        setUpdatesError('')
        if (next.delivery.status === 'pending' || next.delivery.status === 'partial') {
          timer = setTimeout(fetchUpdates, 1500)
        }
      } catch (cause) {
        if (active) {
          setUpdates(undefined)
          setUpdatesError(errorMessage(cause))
        }
      }
    }
    void fetchUpdates()
    return () => { active = false; clearTimeout(timer) }
  }, [noticeView, noticeStudent, updatesRefresh])

  async function act(work: () => Promise<void>, checkLatestOnFailure = false) {
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      await work()
    } catch (cause) {
      setError(errorMessage(cause))
      if (checkLatestOnFailure) {
        try {
          await refresh(dates)
        } catch (refreshError) {
          setError(`${errorMessage(cause)} Refresh failed: ${errorMessage(refreshError)}`)
        }
      }
    } finally {
      setBusy(false)
    }
  }

  async function change(path: string, payload: object, success: string) {
    await act(async () => {
      await api(path, payload)
      setFeedback(success)
      try {
        await refresh(dates)
      } catch (cause) {
        setError(`Could not refresh the simulation. ${errorMessage(cause)}`)
      }
    }, true)
  }

  const dates = data && { proposed: data.proposed.closure, comparison: data.comparison.closure }
  const canWrite = !readOnly && !busy && !simulationStale
  const noticeCount = updates && updates.policy_version === data?.policy_version
    && updates.itinerary_version === data.itinerary_version ? updates.delivery.delivered : data?.notices.length
  const request = data && {
    policy_version: data.policy_version,
    itinerary_version: data.itinerary_version,
    closure: data.proposed.closure,
  }

  const scenarios = explore?.variants[variant].scenarios
  const scenario = scenarios?.find(item => item.closure === closure) ?? scenarios?.[0]
  const existing = scenarios?.find(item => item.closure === explore?.existing_closure)
  const pendingSafe = explore?.variants.pending.earliest_without_known_gaps
  const assumedSafe = explore?.variants.assumed_confirmed.earliest_without_known_gaps
  const assumed = variant === 'assumed_confirmed'
  const row = scenario?.rows.find(student => student.id === selected)
  const visibleRows = scenario?.rows.filter(student =>
    allRows || student.status !== 'covered' || student.id === selected) ?? []
  const steps = explore ? walkthroughSteps(explore) : []
  const stepIndex = steps.findIndex(step => step.closure === scenario?.closure && step.variant === variant)
  const shownNights = useCountTo(scenario?.nights ?? 0)

  function chooseClosure(next: string) { stopWalkthrough(); setClosure(next) }
  function chooseVariant(next: Variant) { stopWalkthrough(); setVariant(next) }
  function goTo(index: number) {
    setClosure(steps[index].closure)
    setVariant(steps[index].variant)
  }
  function playWalkthrough() {
    if (playing) return stopWalkthrough()
    stopWalkthrough()
    if (explore) setSelected(explore.alternative.student_id)
    setPlaying(true)
    goTo(0)
    timers.current = steps.slice(1).map((_, index) => setTimeout(() => goTo(index + 1), 2400 * (index + 1)))
    timers.current.push(setTimeout(() => setPlaying(false), 2400 * (steps.length - 1) + 400))
  }

  return <>
    <header className="topbar">
        <div className="shell nav">
          <a className="brand" href="./"><span className="brand-mark"><Activity size={19} /></span>BreakGraph</a>
          <div className="nav-right">
            <span className="demo-label">Fictional demo data</span>
            {data && !readOnly && <button className="nav-button" onClick={() => {
              setUpdates(undefined)
              setUpdatesError('')
              setNoticeStudent('')
              setNoticeView(true)
            }} aria-label={simulationStale ? 'Open targeted updates' : `Open targeted updates, ${noticeCount} delivered`}>
              <Bell size={17} /> <span>Updates</span> {!simulationStale && <span className="count" title="Delivered updates" aria-hidden="true">{noticeCount}</span>}
            </button>}
          </div>
        </div>
    </header>

    <main>
    <div className="night-band">
      <div className="shell stage-shell">
        <div className="page-heading">
          <h1>Winter Housing Simulator</h1>
          <p>Test a hostel closure date before students lose a place to stay.</p>
        </div>
        {!explore && !exploreError && busy && <p className="stage-status" role="status">Calculating housing coverage…</p>}
        {exploreError && <p className="message bad" role="alert">What-if explorer unavailable. {exploreError}
          {' '}<button className="secondary compact" onClick={() => void loadExplore()}>Retry</button></p>}

        {explore && scenario && existing && <section className="stage" aria-labelledby="explorer-heading">
          <div className="stage-grid">
          <div>
          <p className="whatif-tag"><FlaskConical size={15} /> What-if explorer · fictional roster · nothing is saved</p>
          <div className="stage-intro">
            <div className="stage-copy">
              <h2 id="explorer-heading" className="headline" aria-live="polite">{headline(scenario)}</h2>
              <p className="subline">
                Earliest closure with no known gaps: <strong>{pendingSafe ? day(pendingSafe) : 'none in window'}</strong> while
                Student {explore.alternative.student_id}’s guesthouse stay is pending, or <strong>{assumedSafe ? day(assumedSafe) : 'none in window'}</strong> if
                it is confirmed. {scenario.unknown > 0 && <>{planText(scenario.unknown)} still {scenario.unknown === 1 ? 'needs' : 'need'} follow-up.</>}
              </p>
              <div className="mini-stats">
                <div className={scenario.affected ? 'mini danger' : 'mini safe'}><h3>Affected students</h3><strong>{scenario.affected}</strong><p>{existing.affected} at existing {day(existing.closure)}</p></div>
                <div className={scenario.unknown ? 'mini unresolved' : 'mini'}><h3>Incomplete plans</h3><strong>{scenario.unknown}</strong><p>{scenario.unknown ? 'Never counted as safe' : 'All dates supplied'}</p></div>
              </div>
            </div>
            <div className={`readout ${scenario.nights ? 'has-gap' : 'no-gap'}`}>
              <h3>Uncovered nights</h3>
              <strong aria-hidden="true">{shownNights}</strong>
              <span className="sr-only">{scenario.nights}</span>
              <p>{existing.nights} at existing {day(existing.closure)}</p>
            </div>
          </div>
          </div>

          <div className="controls">
            {steps.length > 0 && <div className="walkthrough">
              <ol aria-label="Walkthrough">
                {steps.map((step, index) => {
                  const count = explore.variants[step.variant].scenarios.find(item => item.closure === step.closure)?.nights ?? 0
                  return <li key={step.title}>
                    <button aria-pressed={index === stepIndex} className={count ? 'has-gap' : 'no-gap'}
                      onClick={() => { stopWalkthrough(); goTo(index) }}>
                      <span className="step-count">{count}</span>
                      <span className="step-text"><span className="step-title">{step.title}</span><span className="step-detail">{step.detail}</span></span>
                    </button>
                  </li>
                })}
              </ol>
              <button className="play" onClick={playWalkthrough} aria-pressed={playing}>
                {playing ? <><Pause size={15} /> Stop</> : <><Play size={15} /> Play walkthrough</>}
              </button>
            </div>}
            <div className="hypothesis" role="group" aria-labelledby="hypothesis-label">
              <p id="hypothesis-label"><strong>Hypothesis:</strong> Student {explore.alternative.student_id} stays at {explore.alternative.place}, {dateRange(explore.alternative)}</p>
              <div className="toggle">
                <button aria-pressed={!assumed} onClick={() => chooseVariant('pending')}>Stay pending</button>
                <button aria-pressed={assumed} onClick={() => chooseVariant('assumed_confirmed')}>Assume confirmed</button>
              </div>
              <p className="hint">This only changes the what-if. It never confirms the stay or changes the live policy.</p>
            </div>
          </div>
          </div>

          <div className="chart-heading">
            <div>
              <h3 className="timeline-title">Who loses a bed, night by night</h3>
              <p>Pick a closure date on the curve. What-if: closure begins {day(scenario.closure)}, guesthouse stay {assumed ? 'assumed confirmed' : 'pending'}.</p>
            </div>
            <button className="ghost compact" aria-pressed={allRows}
              onClick={() => setAllRows(!allRows)}>{allRows ? 'Focus on impact' : 'Show all students'}</button>
          </div>
          <BreakChart explore={explore} variant={variant} scenario={scenario} rows={visibleRows}
            selected={selected} onClosure={chooseClosure} onStudent={setSelected} />
          <div className="timeline-caption">
            <div className="legend" aria-label="Timeline key"><span className="hostel">H Hostel</span><span className="alternative">A Alternative</span><span className="exception">E Exception</span><span className="gap">! Uncovered</span><span className="uncertain">? Unknown</span><span className="none">Outside stay</span></div>
            <div className="curve-legend" aria-hidden="true">
              <span className="key pending">Stay pending</span>
              <span className="key assumed">Stay assumed confirmed</span>
            </div>
            <p>Each column is one night. Departure dates are excluded. Hatched nights fall after the closure.</p>
          </div>
        </section>}
      </div>
    </div>

    <div className="shell main">
      {error && <p className="message bad" role="alert">{error}</p>}
      {feedback && <p className="message good" role="status">{feedback}</p>}

      {(explore || data) && <div className="details detail-grid">
        {row && explore && scenario && <Outcome row={row} scenario={scenario} explore={explore} assumed={assumed}
          live={row.id === explore.alternative.student_id && <div className="alternative-box">
            <dl>
              <div><dt>What-if</dt><dd>{explore.alternative.place}, {dateRange(explore.alternative)}: {assumed ? 'assumed confirmed' : 'pending'}</dd></div>
              {data && <div><dt>Live record ({liveSource})</dt><dd>{data.alternative.confirmed ? 'Confirmed' : 'Not confirmed'} · itinerary v{data.itinerary_version}</dd></div>}
            </dl>
            {data && !data.alternative.confirmed && !readOnly && <button className="secondary compact" disabled={!canWrite}
              onClick={() => change('/confirm-alternative', request!, 'Student C’s alternative stay was confirmed.')}>
              Confirm stay in live record <Check size={15} /></button>}
          </div>} />}

        {data && request && dates && <section className="card panel live-panel" aria-labelledby="live-heading">
          <div className="section-title"><Cloud size={18} /><h2 id="live-heading">Live policy</h2>
            <span className="source">{readOnly ? 'Read from AWS' : liveSource === 'AWS' ? 'Signed AWS operator' : 'Local demo server'}</span></div>
          <p className="live-intro">Stored records, not the what-if above. Changes here are versioned and reviewed before anyone is notified.</p>
          {simulationStale && <div className="message bad">
            Showing the last successful simulation. Refresh before changing a plan or policy.
            {' '}<button className="secondary compact" disabled={busy} onClick={() => act(() => refresh(dates))}>Refresh simulation</button>
          </div>}
          <dl className="live-facts">
            <div><dt>Published closure</dt><dd>{day(data.baseline.closure)}</dd></div>
            <div><dt>Versions</dt><dd>Policy v{data.policy_version} · Itinerary v{data.itinerary_version}</dd></div>
            <div><dt>Student {data.alternative.student_id}’s stay</dt><dd>{data.alternative.confirmed ? 'Confirmed' : 'Not confirmed'}</dd></div>
          </dl>
          <label className="comparison-label">{readOnly ? 'Proposed closure (check only)' : 'Proposed closure to publish'}
            <select disabled={busy} value={dates.proposed} onChange={event => {
              const proposed = event.target.value
              void act(() => refresh({ ...dates, proposed }))
            }}>
              {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}</option>)}
            </select>
          </label>
          <p className="comparison-result" aria-live="polite">Using live records: <strong>{studentText(data.proposed.affected)} · {nightText(data.proposed.nights)} uncovered</strong> · {planText(data.proposed.unknown)}</p>
          {readOnly
            ? <p className="hint"><ShieldCheck size={14} /> Read-only. Reviews, confirmations and publishing require the IAM-signed operator.</p>
            : <button className="primary full" disabled={!canWrite || data.proposed.closure === data.baseline.closure}
              onClick={() => act(async () => { setApproved(false); setReview(await api('/review', request)) }, true)}>
              Review policy <ArrowRight size={17} />
            </button>}
        </section>}
      </div>}

      {review && request && <Dialog title="Review policy" onClose={() => setReview(undefined)} busy={busy}>
        <p>Publish the {day(request.closure)} closure and create {review.notices.length} targeted in-app {review.notices.length === 1 ? 'update' : 'updates'}.</p>
        <ul className="notice-list">{review.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
        <label className="approval"><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} /> I reviewed the housing impacts and targeted updates.</label>
        <button className="primary full" disabled={!canWrite || !approved} onClick={() => {
          setReview(undefined)
          void change('/publish', { ...request, token: review.token, approved }, 'Policy published.')
        }}>Publish policy <ArrowRight size={17} /></button>
      </Dialog>}
      {noticeView && <Dialog title="Targeted updates" onClose={() => setNoticeView(false)}>
        <label className="comparison-label">Student inbox preview
          <select value={noticeStudent} onChange={event => {
            setUpdates(undefined)
            setUpdatesError('')
            setNoticeStudent(event.target.value)
          }}>
            <option value="">All delivered updates</option>
            {data?.proposed.rows.map(student =>
              <option value={student.id} key={student.id}>Student {student.id}</option>)}
          </select>
        </label>
        {updatesError && <p className="message bad" role="alert">Delivery status is unavailable. {updatesError}</p>}
        {!updates && !updatesError && <p role="status">Checking delivery status…</p>}
        {updates && <>
          <p className="muted">Policy v{updates.policy_version} · Itinerary v{updates.itinerary_version}</p>
          {noticeStudent ? <StudentInbox student={noticeStudent} updates={updates} /> : <>
            <p role="status">{updates.delivery.status === 'none' ? 'No targeted updates for this version.'
            : updates.delivery.status === 'delivered' ? `Delivered ${updates.delivery.delivered} of ${updates.delivery.expected} updates.`
            : `Delivery pending. ${updates.delivery.delivered} of ${updates.delivery.expected} updates delivered.`}</p>
            <ul className="notice-list">{updates.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
          </>}
        </>}
        <button className="secondary compact" onClick={() => {
          setUpdates(undefined)
          setUpdatesError('')
          setUpdatesRefresh(value => value + 1)
        }}>Refresh updates</button>
      </Dialog>}
    </div>
    </main>
  </>
}

function StudentInbox({ student, updates }: { student: string; updates: Updates }) {
  const notices = updates.notices.filter(notice => notice.student_id === student)
  const pending = updates.delivery.status === 'pending' || updates.delivery.status === 'partial'
  return <section className="phone" aria-label={`Student ${student} inbox`}>
    <p className="phone-title">Student {student} · Housing inbox</p>
    {notices.length > 0
      ? <ul className="notice-list">{notices.map(notice =>
        <li key={notice.id}><strong>Housing update</strong><p>{notice.message}</p></li>)}</ul>
      : <p role="status">No delivered updates for Student {student}.{pending && ' Policy delivery is still in progress.'}</p>}
  </section>
}

function Dialog({ title, onClose, busy = false, children }: {
  title: string; onClose: () => void; busy?: boolean; children: React.ReactNode
}) {
  return <dialog aria-labelledby="dialog-title" ref={element => { if (element && !element.open) element.showModal() }}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <div className="panel-heading"><h2 id="dialog-title">{title}</h2><button className="secondary compact" disabled={busy} onClick={onClose}>Close</button></div>
    {children}
  </dialog>
}

createRoot(document.getElementById('root')!).render(<App />)

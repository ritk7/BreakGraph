import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, AlertCircle, ArrowRight, Bell, CalendarDays, Check,
  CircleHelp, GitCompareArrows, Moon, ShieldCheck, Users,
} from 'lucide-react'
import { api, readOnly } from './api'
import type { Dashboard, DateRange, Review, StudentImpact, Updates } from './api'
import '@fontsource-variable/inter'
import './style.css'

const formatDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const day = (iso: string) => formatDate.format(new Date(iso))
const dateRange = (range: DateRange) => `${day(range.start)}–${day(range.end)}`
const nightText = (count: number) => `${count} ${count === 1 ? 'night' : 'nights'}`
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : 'The request failed.'
const optionsBetween = (start: string, end: string) => {
  const cursor = new Date(start)
  const days: string[] = []
  while (cursor <= new Date(end)) {
    days.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return days
}

function Status({ row }: { row: StudentImpact }) {
  if (row.status === 'unknown') return <span className="status unknown"><CircleHelp size={14} /> Incomplete</span>
  if (row.status === 'covered') return <span className="status covered"><Check size={14} /> Covered</span>
  return <span className="status affected"><AlertCircle size={14} /> {nightText(row.nights ?? 0)} uncovered</span>
}

function Timeline({ rows, closure }: { rows: StudentImpact[]; closure: string }) {
  const dates = rows.flatMap(row => row.required ? [row.required.start, row.required.end] : []).sort()
  const lastDate = dates.at(-1)
  const nights = dates[0] && lastDate ? optionsBetween(dates[0], lastDate).slice(0, -1) : []
  return <div className="timeline-wrap">
    <table className="timeline">
      <caption className="sr-only">Proposed coverage by night and fictional student</caption>
      <thead><tr><th scope="col">Student</th>{nights.map(night =>
        <th scope="col" className={night === closure ? 'closure' : ''} key={night}>{day(night)}</th>)}
        <th scope="col">Plan status</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id}>
        <th scope="row">Student {row.id}<small>{row.hostel}</small></th>
        {nights.map(night => {
          const within = (range: DateRange) => range.start <= night && night < range.end
          const gap = row.gaps.some(within)
          const kind = row.coverage.find(within)?.kind
          let label = 'Outside required stay'
          if (!row.required) label = 'Unknown'
          else if (within(row.required)) {
            const coverageLabels = { hostel: 'Hostel', alternative: 'Alternative', exception: 'Exception' }
            label = gap ? 'Uncovered' : kind ? coverageLabels[kind] : 'Covered'
          }
          const style = label === 'Outside required stay' ? 'none'
            : label === 'Uncovered' ? 'gap' : label === 'Unknown' ? 'uncertain' : kind
          return <td className={night === closure ? 'closure' : ''} key={night}>
            <span className={`night ${style}`} title={label}>
              <span className="sr-only">{label}</span>
              <span aria-hidden="true">{gap ? '!' : !row.required ? '?' : label === 'Outside required stay' ? '·' : label[0]}</span>
            </span>
          </td>
        })}
        <td><Status row={row} /></td>
      </tr>)}</tbody>
    </table>
  </div>
}

function App() {
  const [data, setData] = useState<Dashboard>()
  const [selected, setSelected] = useState('C')
  const [allRows, setAllRows] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(true)
  const [simulationStale, setSimulationStale] = useState(false)
  const [review, setReview] = useState<Review>()
  const [noticeView, setNoticeView] = useState(false)
  const [updates, setUpdates] = useState<Updates>()
  const [updatesError, setUpdatesError] = useState('')
  const [updatesRefresh, setUpdatesRefresh] = useState(0)
  const [approved, setApproved] = useState(false)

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

  useEffect(() => {
    void refresh().catch(cause => setError(errorMessage(cause))).finally(() => setBusy(false))
  }, [refresh])

  useEffect(() => {
    if (!noticeView) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    async function fetchUpdates() {
      try {
        const next = await api<Updates>('/updates')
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
  }, [noticeView, updatesRefresh])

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
    && updates.itinerary_version === data.itinerary_version ? updates.notices.length : data?.notices.length
  const request = data && {
    policy_version: data.policy_version,
    itinerary_version: data.itinerary_version,
    closure: data.proposed.closure,
  }
  const row = data?.proposed.rows.find(student => student.id === selected)
  const visibleRows = data?.proposed.rows.filter(student =>
    allRows || student.status !== 'covered' || student.id === selected) ?? []

  return <>
    <header className="topbar">
      <div className="shell nav">
        <a className="brand" href="./"><span className="brand-mark"><Activity size={21} /></span>BreakGraph</a>
        <div className="nav-right">
          <span className="demo-label">Fictional demo data</span>
          {data && !readOnly && <button className="nav-button" onClick={() => {
            setUpdates(undefined)
            setUpdatesError('')
            setNoticeView(true)
          }} aria-label="Open targeted updates">
            <Bell size={17} /> <span>Updates</span> {!simulationStale && <span className="count" title="Delivered updates">{noticeCount}</span>}
          </button>}
        </div>
      </div>
    </header>
    <main className="shell main">
      <div className="page-heading">
        <div><h1>Winter Housing Simulator</h1><p>See who needs a place to stay before changing hostel closure dates.</p></div>
        {data && request && !readOnly && <button className="primary" disabled={!canWrite || data.proposed.closure === data.baseline.closure}
          onClick={() => act(async () => { setApproved(false); setReview(await api('/review', request)) }, true)}>
          Review policy <ArrowRight size={17} />
        </button>}
      </div>
      {error && <p className="message bad" role="alert">{error}</p>}
      {feedback && <p className="message good" role="status">{feedback}</p>}
      {simulationStale && <div className="message bad">
        {data ? 'Showing the last successful simulation. Refresh before changing a plan or policy.' : 'The simulation is unavailable.'}
        {' '}<button className="secondary compact" disabled={busy} onClick={() => act(() => refresh(dates))}>Refresh simulation</button>
      </div>}
      {!data && busy && <p role="status">Calculating housing coverage…</p>}
      {data && request && dates && <>
        <section className="card dates" aria-label="Closure dates">
          <div className="date-field"><CalendarDays size={19} /><div><span>Existing closure</span><strong>{day(data.baseline.closure)}, 2026</strong></div></div>
          <div className="date-field"><CalendarDays size={19} /><label>Proposed closure
            <select disabled={busy} value={dates.proposed}
              onChange={event => {
                const proposed = event.target.value
                void act(() => refresh({ ...dates, proposed }))
              }}>
              {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}, 2026</option>)}
            </select></label></div>
          <div className="date-field date-window"><ShieldCheck size={20} /><div><span>Confirmed operating window</span><strong>{day(data.limits.earliest)}–{day(data.limits.latest)}</strong></div></div>
        </section>
        <section className="stats" aria-label="Proposed impact" aria-live="polite">
          <div className="card stat"><span className="stat-icon red"><Users size={19} /></span><div><h2>Affected students</h2><strong>{data.proposed.affected}</strong><p>{data.baseline.affected} under existing policy</p></div></div>
          <div className="card stat"><span className="stat-icon red"><Moon size={19} /></span><div><h2>Uncovered nights</h2><strong>{data.proposed.nights}</strong><p>{data.baseline.nights} under existing policy</p></div></div>
          <div className="card stat"><span className="stat-icon amber"><CircleHelp size={19} /></span><div><h2>Incomplete plans</h2><strong>{data.proposed.unknown}</strong><p>Still awaiting required stay dates</p></div></div>
        </section>

        <div className="detail-grid">
          <section className="card panel">
            <div className="panel-heading"><div><h2>Accommodation timeline</h2><p>Proposed closure begins on {day(data.proposed.closure)}.</p></div>
              <button className="secondary compact" aria-pressed={allRows} onClick={() => setAllRows(!allRows)}>{allRows ? 'Focus on impact' : 'Show all students'}</button>
            </div>
            <Timeline rows={visibleRows} closure={data.proposed.closure} />
            <div className="legend" aria-label="Timeline key"><span className="hostel">H Hostel</span><span className="alternative">A Alternative</span><span className="exception">E Exception</span><span className="gap">! Uncovered</span><span className="uncertain">? Unknown</span><span className="none">· Outside stay</span></div>
          </section>
          <div className="side-stack">
            <section className="card panel">
              <div className="section-title"><GitCompareArrows size={18} /><h2>Compare a closure</h2></div>
              <label className="comparison-label">Comparison date
                <select disabled={busy} value={dates.comparison}
                  onChange={event => {
                    const comparison = event.target.value
                    void act(() => refresh({ ...dates, comparison }))
                  }}>
                  {optionsBetween(data.limits.earliest, data.limits.latest).map(value => <option value={value} key={value}>{day(value)}</option>)}
                </select>
              </label>
              <p className="comparison-result" aria-live="polite"><strong>{data.comparison.affected} affected</strong> <span>·</span> <strong>{nightText(data.comparison.nights)} uncovered</strong></p>
              <p className="muted">{data.comparison.unknown} incomplete {data.comparison.unknown === 1 ? 'plan' : 'plans'}</p>
              <button className="secondary full" disabled={busy || data.proposed.closure === data.comparison.closure}
                onClick={() => act(() => refresh({ ...dates, proposed: dates.comparison }))}>Use comparison date <ArrowRight size={16} /></button>
            </section>
            {row && <section className="card panel">
              <div className="section-title"><Users size={18} /><h2>Student detail</h2></div>
              <label className="comparison-label">Fictional student
                <select value={selected} onChange={event => setSelected(event.target.value)}>
                  {data.proposed.rows.map(student => <option key={student.id} value={student.id}>Student {student.id}</option>)}
                </select>
              </label>
              <p className="student-status"><Status row={row} /></p>
              {row.required && <p className="muted">Required stay {dateRange(row.required)}. Departs {day(row.required.end)}.</p>}
              <p className="reason">{row.reason}</p>
              {row.gaps.length > 0 && <p className="reason">Uncovered ranges (end date excluded) {row.gaps.map(dateRange).join(', ')}.</p>}
              {row.id === data.alternative.student_id && <div className="alternative-box">
                <p><strong>{data.alternative.confirmed ? 'Alternative confirmed' : 'Pending alternative'}</strong><br />{dateRange(data.alternative)} at Cedar Guesthouse</p>
                {!data.alternative.confirmed && !readOnly && <button className="secondary full" disabled={!canWrite}
                  onClick={() => change('/confirm-alternative', request, 'Student C’s alternative stay was confirmed.')}>
                  Confirm alternative <Check size={15} /></button>}
              </div>}
            </section>}
          </div>
        </div>
        <footer>Policy v{data.policy_version} <span>·</span> Itinerary v{data.itinerary_version}
          {readOnly && <><span>·</span> Hosted read-only demo</>}</footer>
      </>}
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
        {updatesError && <p className="message bad" role="alert">Delivery status is unavailable. {updatesError}</p>}
        {!updates && !updatesError && <p role="status">Checking delivery status…</p>}
        {updates && <>
          <p className="muted">Policy v{updates.policy_version} · Itinerary v{updates.itinerary_version}</p>
          <p role="status">{updates.delivery.status === 'none' ? 'No targeted updates for this version.'
            : updates.delivery.status === 'delivered' ? `Delivered ${updates.delivery.delivered} of ${updates.delivery.expected} updates.`
            : `Delivery pending. ${updates.delivery.delivered} of ${updates.delivery.expected} updates delivered.`}</p>
          <ul className="notice-list">{updates.notices.map(notice => <li key={notice.id}><strong>Student {notice.student_id}</strong><p>{notice.message}</p></li>)}</ul>
        </>}
        <button className="secondary compact" onClick={() => {
          setUpdates(undefined)
          setUpdatesError('')
          setUpdatesRefresh(value => value + 1)
        }}>Refresh updates</button>
      </Dialog>}
    </main>
  </>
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

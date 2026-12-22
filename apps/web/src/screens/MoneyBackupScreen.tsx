import { plural, t } from '@lingui/core/macro'
import { useState, type FormEvent } from 'react'
import { Header } from '../components/Header.tsx'
import { localDay } from '../components/MonthList.tsx'
import { backupFile, backupNow, deleteServerBackup, restoreFromFile, restoreFromServer, startBackup } from '../lib/backup.ts'
import { newRecoveryCode, readRecoveryCode } from '../lib/bookBox.ts'
import { backupState, pendingOps, updateBackup, type BackupState } from '../lib/bookStore.ts'
import { formatDate } from '../lib/format.ts'
import { go, locale, useLoad } from '../lib/hooks.ts'

type Step = { at: 'start' } | { at: 'code'; code: string; server: boolean } | { at: 'check'; code: string; server: boolean } | { at: 'restore' }

/** Backing up the Money tab: setting it up, how it's going, and bringing it back. */
export function MoneyBackupScreen() {
  const [step, setStep] = useState<Step>({ at: 'start' })
  const loaded = useLoad(async () => ({ state: await backupState(), pending: (await pendingOps()).length }), [])
  if (!loaded) return <main className="screen" />
  const choose = async (server: boolean) => setStep({ at: 'code', code: await newRecoveryCode(), server })
  return (
    <main className="screen">
      <Header title={step.at === 'restore' ? t`Restore Money` : t`Back up Money`} back="/money" />
      {loaded.state ? (
        <Status state={loaded.state} pending={loaded.pending} />
      ) : step.at === 'start' ? (
        <div className="form">
          <p className="lead">{t`Your spending and budget are only on this phone. A backup lets you bring them back if you lose it.`}</p>
          <section className="notice-card">
            <h2>{t`Daily backup`}</h2>
            <p>{t`Waroo keeps a locked copy, updated about once a day when you open the app. We store it, but we can’t read it. We can see when it’s sent and roughly how big it is.`}</p>
            <button className="button primary" onClick={() => void choose(true)}>
              {t`Turn on daily backup`}
            </button>
          </section>
          <section className="notice-card">
            <h2>{t`Your own file`}</h2>
            <p>{t`Save a locked file wherever you like. Nothing goes to Waroo, but you’ll need to remember to save a new one.`}</p>
            <button className="button outline" onClick={() => void choose(false)}>
              {t`Use a file instead`}
            </button>
          </section>
          <button className="button outline" onClick={() => setStep({ at: 'restore' })}>
            {t`Restore from a backup`}
          </button>
        </div>
      ) : step.at === 'code' ? (
        <ShowNewCode code={step.code} onNext={() => setStep({ ...step, at: 'check' })} />
      ) : step.at === 'check' ? (
        <CheckCode code={step.code} server={step.server} onBack={() => setStep({ ...step, at: 'code' })} />
      ) : (
        <Restore />
      )}
    </main>
  )
}

function CodeBox({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <>
      <p className="recovery-code" data-testid="recovery-code">
        {code.split('-').map((part, i) => (
          <span key={i}>{part}</span>
        ))}
      </p>
      <button
        type="button"
        className="button outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code)
            setCopied(true)
          } catch {
            setCopied(false)
          }
        }}
      >
        <span aria-live="polite">{copied ? t`Copied` : t`Copy code`}</span>
      </button>
    </>
  )
}

function ShowNewCode({ code, onNext }: { code: string; onNext: () => void }) {
  return (
    <div className="form">
      <p className="lead">{t`This is your recovery code. Keep it in a password manager or on paper, not only on this phone.`}</p>
      <CodeBox code={code} />
      <p className="notice">{t`Waroo doesn’t have this code and can’t reset it. If you lose both this phone and the code, your backup can’t be opened by anyone.`}</p>
      <button className="button primary" onClick={onNext}>
        {t`I’ve saved it`}
      </button>
    </div>
  )
}

function CheckCode({ code, server, onBack }: { code: string; server: boolean; onBack: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const last = code.slice(-4)
  const typed = text.trim().toUpperCase().replaceAll('O', '0').replace(/[IL]/g, '1')

  async function finish(e: FormEvent) {
    e.preventDefault()
    if (typed !== last) return setError(t`That doesn’t match. Check the code you saved.`)
    setBusy(true)
    setError('')
    try {
      await startBackup(code, server)
      if (!server) await saveFile(code)
    } catch {
      // The code is set either way: the next screen shows what's still waiting, with a button to try again.
    }
  }

  return (
    <form className="form" onSubmit={finish}>
      <p className="lead">{t`Type the last 4 characters of the code you saved.`}</p>
      <label className="field">
        <span>{t`Last 4 characters`}</span>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={4} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
      </label>
      <button className="button primary" disabled={busy || typed.length !== 4}>
        {server ? t`Turn on daily backup` : t`Save the file`}
      </button>
      <button type="button" className="button outline" onClick={onBack}>
        {t`Show the code again`}
      </button>
      <p className="hint" role="alert">
        {error}
      </p>
    </form>
  )
}

/** Hands the file to the phone's share sheet where there is one (an iPhone app has no downloads bar), or downloads it. */
async function saveFile(code: string): Promise<boolean> {
  const file = await backupFile(code)
  const touch = matchMedia('(pointer: coarse)').matches
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
    } catch (err) {
      // Closed without choosing anywhere: no file was saved.
      if ((err as Error).name === 'AbortError') return false
      download(file)
    }
  } else download(file)
  await updateBackup({ lastFile: new Date().toISOString() })
  return true
}

function download(file: File) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

const when = (iso: string) => new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))

function Status({ state, pending }: { state: BackupState; pending: number }) {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [showCode, setShowCode] = useState(false)
  const [asking, setAsking] = useState(false)

  async function act(work: () => Promise<string>) {
    setBusy(true)
    setNote('')
    try {
      setNote(await work())
    } catch (err) {
      setNote((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const last = state.last ? when(state.last) : ''
  const lastFile = state.lastFile ? formatDate(localDay(state.lastFile)) : ''
  return (
    <div className="form">
      {state.server ? (
        <section className="notice-card">
          <h2>{t`Daily backup is on`}</h2>
          <p>{last ? t`Last backed up: ${last}` : t`Not backed up yet.`}</p>
          <p data-testid="waiting">
            {pending === 0
              ? t`Everything is backed up.`
              : plural(pending, { one: '# change is only on this phone.', other: '# changes are only on this phone.' })}
          </p>
          <button
            className="button primary"
            disabled={busy}
            onClick={() => void act(async () => {
              await backupNow()
              return t`Backed up.`
            })}
          >
            {t`Back up now`}
          </button>
        </section>
      ) : (
        <section className="notice-card">
          <h2>{t`Daily backup is off`}</h2>
          <p>{t`Nothing is sent to Waroo.`}</p>
          <button className="button outline" disabled={busy} onClick={() => void act(async () => {
            await startBackup(state.code, true)
            return t`Backed up.`
          })}>
            {t`Turn on daily backup`}
          </button>
        </section>
      )}
      <p className="hint" role="status">
        {note}
      </p>
      <section className="notice-card">
        <h2>{t`Your own file`}</h2>
        <p>{lastFile ? t`Last saved: ${lastFile}. It opens with your recovery code.` : t`A locked copy to keep wherever you like. It opens with your recovery code.`}</p>
        <button className="button outline" disabled={busy} onClick={() => void act(async () => ((await saveFile(state.code)) ? t`File saved.` : ''))}>
          {t`Save a file`}
        </button>
      </section>
      <section className="notice-card">
        <h2>{t`Recovery code`}</h2>
        {showCode ? <CodeBox code={state.code} /> : (
          <button className="button outline" onClick={() => setShowCode(true)}>
            {t`Show the code`}
          </button>
        )}
      </section>
      {state.server && (
        <section className="form delete-group">
          {asking ? (
            <>
              <p>{t`Delete the copy Waroo keeps and stop daily backups? What’s on this phone stays.`}</p>
              <div className="button-row">
                <button className="button outline" onClick={() => setAsking(false)}>
                  {t`Keep it`}
                </button>
                <button className="button danger-fill" disabled={busy} onClick={() => void act(async () => {
                  await deleteServerBackup()
                  setAsking(false)
                  return t`Deleted.`
                })}>
                  {t`Delete`}
                </button>
              </div>
            </>
          ) : (
            <button className="button danger" onClick={() => setAsking(true)}>
              {t`Turn off and delete the backup`}
            </button>
          )}
        </section>
      )}
    </div>
  )
}

function Restore() {
  const [text, setText] = useState('')
  const [file, setFile] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function restore(e: FormEvent) {
    e.preventDefault()
    setError('')
    const code = await readRecoveryCode(text)
    if (!code) return setError(t`That code has a typo or something missing. It’s 28 letters and numbers.`)
    setBusy(true)
    try {
      if (file) await restoreFromFile(file, code)
      else await restoreFromServer(code)
      go('/money')
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form className="form restore-form" onSubmit={restore}>
      <p className="lead">{t`Your spending and budget come back. Groups and friends aren’t in this backup, so your share of split expenses returns only once you’re back in those groups.`}</p>
      <label className="field">
        <span>{t`Recovery code`}</span>
        <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
      </label>
      <label className="field">
        <span>{t`Backup file (only if you saved your own)`}</span>
        <input type="file" onChange={(e) => setFile(e.target.files?.[0])} />
      </label>
      <button className="button primary" disabled={busy || !text.trim()}>
        {t`Restore`}
      </button>
      <p className="hint" role="alert">
        {error}
      </p>
    </form>
  )
}

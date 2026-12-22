import { t } from '@lingui/core/macro'
import { setMoneyOn } from '../lib/bookStore.ts'
import { go, useMoneyOn } from '../lib/hooks.ts'

/** Turning the Money tab on and off, in Settings. */
export function MoneyCard() {
  const on = useMoneyOn()
  if (on) {
    return (
      <>
        <a className="button outline" href="#/money/backup">
          {t`Backup`}
        </a>
        <button className="button outline" onClick={() => setMoneyOn(false)}>
          {t`Hide the Money tab`}
        </button>
        <p className="hint">{t`Hiding it deletes nothing, but daily backups pause until you show it again.`}</p>
      </>
    )
  }
  return (
    <>
      <p>{t`Keep track of your own spending against a monthly budget. Your share of group and friend expenses is counted for you. Only you can see it.`}</p>
      <button
        className="button primary"
        onClick={() => {
          setMoneyOn(true)
          go('/money')
        }}
      >
        {t`Show the Money tab`}
      </button>
    </>
  )
}

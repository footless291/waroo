import { t } from '@lingui/core/macro'
import { useMemo } from 'react'
import { AppHeader } from '../components/Header.tsx'
import { PlusIcon } from '../components/icons.tsx'
import { Pager } from '../components/Pager.tsx'
import { mainTabs, TabBar } from '../components/TabBar.tsx'
import { useGroups, useMoneyOn } from '../lib/hooks.ts'
import { ActivityPage } from './ActivityScreen.tsx'
import { FriendsPage } from './FriendsScreen.tsx'
import { MoneyPage } from './MoneyScreen.tsx'
import { HomePage } from './HomeScreen.tsx'
import { SettingsPage } from './YouScreen.tsx'

/** Friends, Groups, Activity and Settings, side by side: swipe or tap between them. */
export function MainTabs({ current, query }: { current: string; query: string }) {
  const groups = useGroups()
  const money = useMoneyOn()
  const pages = useMemo(
    () => [
      { path: '/friends', content: <FriendsPage /> },
      // Groups is where the app opens, though Friends sits first.
      { path: '/', content: <HomePage /> },
      { path: '/activity', content: <ActivityPage /> },
      ...(money ? [{ path: '/money', content: <MoneyPage /> }] : []),
      // A link like #/settings?open=wallet opens that section.
      { path: '/settings', content: <SettingsPage key={query} params={new URLSearchParams(query)} /> },
    ],
    [query, money],
  )
  const hasGroups = !!groups && groups.length > 0
  const hasFriends = !!groups && groups.some((g) => g.friend)
  return (
    <main className="tabs-shell">
      <div className="screen shell-top">
        <AppHeader />
      </div>
      <Pager pages={pages} current={current} />
      {current === '/friends' && hasFriends && (
        <a className="fab" href="#/friends/add">
          <PlusIcon />
          {t`Add a friend`}
        </a>
      )}
      {current === '/' && groups?.some((g) => !g.friend) && (
        <a className="fab" href="#/new">
          <PlusIcon />
          {t`New group`}
        </a>
      )}
      {current === '/activity' && hasGroups && (
        <a className="fab" href={groups.length === 1 ? `#/g/${groups[0]!.id}/add` : '#/add'}>
          <PlusIcon />
          {t`New expense`}
        </a>
      )}
      {current === '/money' && money && (
        <a className="fab" href="#/money/add">
          <PlusIcon />
          {t`Add spending`}
        </a>
      )}
      <TabBar tabs={mainTabs(money)} current={current} label={t`Main`} />
    </main>
  )
}

import { minorDigits, SATS } from '@waroo/ledger'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { locale } from '../lib/hooks.ts'

/**
 * The sat symbol: three stacked bars with a vertical stroke through them
 * (the "stacking sats" design). It has no Unicode character yet, so it's
 * drawn; screen readers hear "sats".
 */
export function SatsSymbol({ size = '1em' }: { size?: string }) {
  return (
    <svg className="sats-symbol" viewBox="0 0 24 32" width={size} height={size} role="img" aria-label="sats" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="butt">
      <path d="M2 10h20M2 16h20M2 22h20M12 3v5M12 24v5" />
    </svg>
  )
}

/** "¥", "$", "€": the short symbol for a currency, or its code if it has none. */
export function currencySymbol(currency: string): string {
  try {
    const parts = new Intl.NumberFormat(locale(), { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0)
    return parts.find((p) => p.type === 'currency')?.value ?? currency
  } catch {
    return currency
  }
}

/**
 * What someone typed, tidied into an amount: digits with thousands commas,
 * and a decimal point only if the currency has decimals, with no more
 * decimals than it allows. "1234567.891" in USD → "1,234,567.89".
 */
function digitsOf(currency: string): number {
  try {
    return minorDigits(currency)
  } catch {
    return 2 // an unknown code: allow two decimals, and let saving say what's wrong
  }
}

export function tidyAmount(text: string, currency: string): string {
  const digits = digitsOf(currency)
  const clean = text.replace(/[^\d.]/g, '')
  const dot = clean.indexOf('.')
  const whole = (dot === -1 ? clean : clean.slice(0, dot)).replace(/^0+(?=\d)/, '')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (dot === -1 || digits === 0) return grouped
  const fraction = clean.slice(dot + 1).replace(/\./g, '').slice(0, digits)
  return `${grouped || '0'}.${fraction}`
}

/** How many digits (and decimal points) come before position `at`. */
const countBefore = (text: string, at: number) => text.slice(0, at).replace(/[^\d.]/g, '').length

/**
 * The amount box: the currency's symbol in front (sats for BTC) and commas
 * as you type. The value it hands back is the tidied text, which
 * parseAmount reads as is.
 */
export function AmountInput({
  value,
  currency,
  onChange,
  readOnly,
  label,
  placeholder,
}: {
  value: string
  currency: string
  onChange: (text: string) => void
  readOnly?: boolean
  label?: string
  placeholder?: string
}) {
  const ref = useRef<HTMLInputElement>(null)
  const caret = useRef<number | null>(null)
  const shown = tidyAmount(value, currency)

  // Changing the currency can change what's allowed (no decimals in yen or
  // sats): hand back the tidied amount, so what's saved is what's shown.
  useEffect(() => {
    if (value !== shown && !readOnly) onChange(shown)
  }, [value, shown, readOnly, onChange])

  // Keep the cursor after the same digit it was after, though commas came or went.
  useLayoutEffect(() => {
    const input = ref.current
    if (caret.current === null || !input || document.activeElement !== input) return
    let seen = 0
    let at = 0
    while (at < shown.length && seen < caret.current) {
      if (/[\d.]/.test(shown[at]!)) seen++
      at++
    }
    input.setSelectionRange(at, at)
    caret.current = null
  }, [shown])

  const sats = currency.toUpperCase() === SATS
  return (
    <span className={`amount-box${readOnly ? ' read-only' : ''}`}>
      <span className="amount-prefix" aria-hidden={sats ? undefined : true}>
        {sats ? <SatsSymbol /> : currencySymbol(currency)}
      </span>
      <input
        ref={ref}
        className="amount-input"
        value={shown}
        onChange={(e) => {
          caret.current = countBefore(e.target.value, e.target.selectionStart ?? e.target.value.length)
          onChange(tidyAmount(e.target.value, currency))
        }}
        inputMode={digitsOf(currency) === 0 ? 'numeric' : 'decimal'}
        placeholder={placeholder ?? '0'}
        readOnly={readOnly}
        aria-label={label}
        autoComplete="off"
      />
    </span>
  )
}

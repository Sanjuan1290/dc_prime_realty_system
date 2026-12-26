import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useFetch } from '../../../../utils/useFetch'
import {
  BUYER_ADDRESS_DETAILS_MAX_LENGTH,
  formatBuyerAddress,
  getBuyerAddressDetails,
  withBuyerAddressDetails,
} from '../../../../utils/buyerAddress'

const control = 'min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100'
const parents = ['region', 'province', 'city', 'barangay']

function useAddressOptions(level, parent, enabled = true) {
  return useQuery({
    queryKey: ['buyer-address-reference', level, parent],
    queryFn: () => useFetch(`/public/buyer-forms/address-reference?${new URLSearchParams({ level, parent: parent || '' })}`, { redirectOnUnavailable: false }),
    enabled,
    staleTime: Infinity,
  })
}

function AddressFields({ title, address, legacyAddress, postalCode, required, onChange, onLegacyChange, onClear }) {
  const id = useId()
  const [countrySearch, setCountrySearch] = useState('')
  const value = address || {}
  const domestic = value.countryCode === 'PH'
  const countries = useAddressOptions('country')
  const regions = useAddressOptions('region', null, domestic)
  const provinces = useAddressOptions('province', value.regionCode, domestic && Boolean(value.regionCode))
  const cities = useAddressOptions('city', value.provinceCode || value.regionCode, domestic && Boolean(value.regionCode))
  const barangays = useAddressOptions('barangay', value.cityCode, domestic && Boolean(value.cityCode))

  const selectLocation = (level, code, options) => {
    const next = { ...value }
    if (next[`${level}Code`] && next[`${level}Code`] !== code) delete next.postalCode
    for (const field of level === 'country' ? parents : parents.slice(parents.indexOf(level) + 1)) {
      delete next[`${field}Code`]
      delete next[`${field}Name`]
    }
    next[`${level}Code`] = code
    next[`${level}Name`] = options.find(option => option.code === code)?.name || ''
    onChange(next)
  }
  const select = (label, level, query, disabled = false) => {
    const allOptions = query.data?.data || []
    const options = level === 'country' && countrySearch.trim()
      ? allOptions.filter(option => option.name.toLowerCase().includes(countrySearch.trim().toLowerCase()) || option.code === countrySearch.trim().toUpperCase())
      : allOptions
    const code = value[`${level}Code`] || ''
    const savedOption = code && !options.some(option => option.code === code)
    return (
      <label className="flex flex-col gap-1 text-xs font-bold text-slate-700">
        {label}
        <select aria-label={label} className={control} disabled={disabled || query.isError} value={code} onChange={event => {
          selectLocation(level, event.target.value, allOptions)
          if (level === 'country') setCountrySearch('')
        }}>
          <option value="">{query.isFetching ? 'Loading…' : `Select ${label.toLowerCase()}`}</option>
          {savedOption ? <option value={code}>{value[`${level}Name`] || code}</option> : null}
          {options.map(option => <option key={option.code} value={option.code}>{option.name}</option>)}
        </select>
      </label>
    )
  }
  const input = (label, field, maxLength = 300) => (
    <label key={field} className="flex flex-col gap-1 text-xs font-bold text-slate-700">
      {label}
      <input className={control} value={value[field] || ''} maxLength={maxLength} onChange={event => onChange({ ...value, [field]: event.target.value })} />
    </label>
  )
  const referenceError = [countries, regions, provinces, cities, barangays].some(query => query.isError)

  return (
    <fieldset className="min-w-0 rounded-xl border border-slate-200 p-3">
      <legend className="px-1 text-sm font-black text-slate-900">{title}{required ? ' *' : ''}</legend>
      {!address && legacyAddress ? (
        <div className="grid gap-2">
          <label htmlFor={id} className="text-xs font-bold text-slate-700">Saved address</label>
          <textarea id={id} className={control} value={legacyAddress} onChange={event => onLegacyChange(event.target.value, postalCode)} />
          <label className="flex flex-col gap-1 text-xs font-bold text-slate-700">
            Postal / ZIP code
            <input className={control} value={postalCode} onChange={event => onLegacyChange(legacyAddress, event.target.value)} />
          </label>
          <button type="button" className="justify-self-start text-xs font-bold text-blue-700" onClick={() => onChange({ postalCode })}>Use structured address fields</button>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <label className="flex flex-col gap-1 text-xs font-bold text-slate-700">
              Search countries
              <input className={control} type="search" value={countrySearch} onChange={event => setCountrySearch(event.target.value)} />
            </label>
            {select('Country', 'country', countries)}
          </div>
          {domestic ? <>
            {select('Region', 'region', regions)}
            {provinces.data?.data?.length ? select('Province', 'province', provinces) : null}
            {select('City / Municipality', 'city', cities, !value.regionCode)}
            {select('Barangay', 'barangay', barangays, !value.cityCode)}
          </> : value.countryCode ? <>
            {input('Region or state', 'regionName')}
            {input('Province', 'provinceName')}
            {input('City / Municipality', 'cityName')}
          </> : null}
          {value.countryCode ? <>
            {input('Postal / ZIP code', 'postalCode', 20)}
            <label className="col-span-full flex flex-col gap-1 text-xs font-bold text-slate-700">
              Additional address details
              <textarea
                className={control}
                rows={2}
                placeholder="Enter additional address details"
                maxLength={BUYER_ADDRESS_DETAILS_MAX_LENGTH}
                value={getBuyerAddressDetails(value)}
                onChange={event => onChange(withBuyerAddressDetails(value, event.target.value))}
              />
            </label>
          </> : null}
          {referenceError ? <p role="status" className="text-xs text-red-700">Address options could not load. Check your connection and reopen the form.</p> : null}
          {!required && address ? <button type="button" className="justify-self-start text-xs font-bold text-slate-700" onClick={onClear}>Clear permanent address</button> : null}
        </div>
      )}
    </fieldset>
  )
}

export default function BuyerAddressFields({ form, setForm, second = false, onFieldChange }) {
  const slots = second ? ['secondPresent', 'secondPermanent'] : ['present', 'permanent']
  const sameKey = second ? 'secondPermanentSameAsPresent' : 'permanentSameAsPresent'
  const addressKey = index => second ? (index ? 'secondBuyerPermanentAddress' : 'secondBuyerPresentAddress') : (index ? 'permanentAddress' : 'presentAddress')
  const zipKey = index => second ? (index ? 'secondBuyerPermanentZipCode' : 'secondBuyerPresentZipCode') : (index ? 'permanentZipCode' : 'presentZipCode')
  const same = Boolean(form.structuredAddresses?.[sameKey])
  const update = (index, address, formatted, postalCode) => {
    onFieldChange?.(addressKey(index))
    onFieldChange?.(zipKey(index))
    setForm(current => {
      const addresses = { ...current.structuredAddresses, [slots[index]]: address }
      const next = { ...current, structuredAddresses: addresses, [addressKey(index)]: formatted, [zipKey(index)]: postalCode }
      if (index === 0 && addresses[sameKey]) {
        addresses[slots[1]] = address
        next[addressKey(1)] = formatted
        next[zipKey(1)] = postalCode
      }
      return next
    })
  }
  const renderAddress = index => (
    <AddressFields
      title={index ? 'Permanent Address' : 'Present Address'}
      address={form.structuredAddresses?.[slots[index]]}
      legacyAddress={form[addressKey(index)] || ''}
      postalCode={form[zipKey(index)] || ''}
      required={!index}
      onChange={address => update(index, address, formatBuyerAddress(address), address.postalCode || '')}
      onLegacyChange={(formatted, postalCode) => update(index, null, formatted, postalCode)}
      onClear={() => update(index, null, '', '')}
    />
  )
  return (
    <div className="col-span-full grid gap-3">
      {renderAddress(0)}
      <label className="flex items-center gap-2 text-sm font-bold text-slate-700">
        <input type="checkbox" checked={same} onChange={event => {
          const checked = event.target.checked
          setForm(current => {
            const addresses = { ...current.structuredAddresses, [sameKey]: checked }
            if (!checked) return { ...current, structuredAddresses: addresses }
            addresses[slots[1]] = addresses[slots[0]] || null
            return { ...current, structuredAddresses: addresses, [addressKey(1)]: current[addressKey(0)], [zipKey(1)]: current[zipKey(0)] }
          })
        }} />
        Permanent address is the same as present
      </label>
      {same ? null : renderAddress(1)}
    </div>
  )
}

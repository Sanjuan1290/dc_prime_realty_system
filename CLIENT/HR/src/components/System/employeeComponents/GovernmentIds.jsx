import { useEffect, useState } from 'react'
import { requestApi, requestApiBlob } from '../../../utils/apiClient'
import StatusAlert from '../../Shared/StatusAlert'

const types = {
  sss: 'SSS', philhealth: 'PhilHealth', pagibig: 'Pag-IBIG', tin: 'TIN', national_id: 'Philippine National ID',
  passport: 'Passport', drivers_license: 'Driver’s License', other: 'Other Government-Issued ID',
}
const statuses = {
  not_provided: 'Not Provided', details_added: 'Details Added', document_uploaded: 'Document Uploaded',
  pending_hr_review: 'Pending HR Review', hr_reviewed: 'HR Reviewed', needs_update: 'Needs Update', rejected: 'Rejected',
}
const blank = { id_type: 'sss', id_number: '', registered_name: '', issued_on: '', expires_on: '', remarks: '' }
const button = 'rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50'
const field = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900'
const sizeLabel = bytes => `${new Intl.NumberFormat('en-PH', { maximumFractionDigits: 1 }).format(bytes / 1024)} KB`
const accept = '.jpg,.jpeg,.png,.pdf'
const mimeByExtension = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf' }

export default function GovernmentIds({ employeeId, access }) {
  const path = `/employees/${employeeId}/government-ids`
  const [records, setRecords] = useState(null)
  const [editor, setEditor] = useState(null)
  const [review, setReview] = useState(null)
  const [revealed, setRevealed] = useState({})
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)
  const [upload, setUpload] = useState(null)
  const [preview, setPreview] = useState(null)

  useEffect(() => {
    let active = true
    requestApi(path).then(response => { if (active) setRecords(response.data) })
      .catch(error => { if (active) setNotice({ type: 'error', message: error.message }) })
    return () => { active = false }
  }, [path])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])

  const refresh = async () => {
    setRecords((await requestApi(path)).data)
    setRevealed({})
  }
  const perform = async action => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try { await action() }
    catch (error) { setNotice({ type: 'error', message: error.message }) }
    finally { setBusy(false) }
  }
  const uploadFiles = (record, files, replace) => perform(async () => {
    const selected = Array.from(files)
    if (!selected.length) return
    const reason = replace ? window.prompt('Enter the reason for replacing this document.')?.trim() : ''
    if (replace && !reason) return
    let completed = 0
    try {
      for (const file of selected) {
        setUpload({ name: file.name, progress: 0 })
        const headers = {
          'Content-Type': mimeByExtension[file.name.split('.').at(-1).toLowerCase()] || 'application/octet-stream',
          'X-Document-Name': encodeURIComponent(file.name),
          ...(replace ? { 'X-Replaces-Document': String(replace.id), 'X-Replacement-Reason': encodeURIComponent(reason) } : {}),
        }
        await requestApi(`${path}/${record.id}/documents`, {
          method: 'POST', body: file, headers, onUploadProgress: progress => setUpload({ name: file.name, progress }),
        })
        completed++
      }
    } finally {
      setUpload(null)
      if (completed) await refresh()
    }
  })
  const save = () => perform(async () => {
    const { id_type, id_number, clearNumber, existing, ...fields } = editor
    const body = { ...fields, ...(id_number || clearNumber ? { id_number: clearNumber ? null : id_number } : {}) }
    await requestApi(`${path}/types/${id_type}`, { method: 'PUT', body: JSON.stringify(body) })
    setEditor(null)
    await refresh()
  })
  const documentPath = (record, document) => `${path}/${record.id}/documents/${document.id}`
  const showFile = (record, document, download) => perform(async () => {
    const data = await requestApiBlob(documentPath(record, document) + (download ? '?download=1' : ''))
    const url = URL.createObjectURL(data.blob)
    if (download) {
      const link = window.document.createElement('a')
      link.href = url
      link.download = document.download_name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    } else setPreview({ url, ...document })
  })
  const removeFile = (record, document) => perform(async () => {
    const reason = window.prompt('Enter the reason for removing this document.')?.trim()
    if (!reason) return
    await requestApi(documentPath(record, document), { method: 'DELETE', body: JSON.stringify({ reason }) })
    await refresh()
  })
  const activeFiles = record => record.documents.filter(document => document.document_status === 'active')
  const missingTypes = Object.keys(types).filter(type => !records?.some(record => record.id_type === type))
  const startEdit = record => setEditor(record ? {
    id_type: record.id_type, registered_name: record.registered_name || '', issued_on: record.issued_on || '',
    expires_on: record.expires_on || '', remarks: record.remarks || '', id_number: '', existing: true,
  } : { ...blank, id_type: missingTypes[0] })
  const updateEditor = (key, value) => setEditor(current => ({ ...current, [key]: value }))

  return <section className="col-span-full space-y-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-base font-bold text-slate-950">Government IDs &amp; Documents</h3>
      {access.manage && records && missingTypes.length > 0 && <button type="button" className={button} onClick={() => startEdit(null)}>Add Government ID</button>}
    </div>
    {notice && <StatusAlert type={notice.type} message={notice.message} onClose={() => setNotice(null)} />}
    {records && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {[
        ['Identification Records', records.length],
        ['Documents Uploaded', records.reduce((count, record) => count + activeFiles(record).length, 0)],
        ['Pending HR Review', records.filter(record => ['document_uploaded', 'pending_hr_review'].includes(record.review_status)).length],
        ['Needs Update', records.filter(record => record.review_status === 'needs_update').length],
      ].map(([label, count]) => <div key={label} className="rounded-xl border border-slate-200 bg-white p-2.5"><p className="text-xs text-slate-600">{label}</p><p className="text-lg font-bold text-slate-900">{count}</p></div>)}
    </div>}
    {!records && !notice && <p role="status" className="text-slate-500">Loading identification records…</p>}
    {records?.length === 0 && <p className="text-slate-500">No government identification records have been provided.</p>}
    {editor && <fieldset disabled={busy} className="grid gap-3 rounded-xl border border-blue-200 bg-blue-50 p-3 sm:grid-cols-2">
      <legend className="px-1 font-semibold text-blue-800">{editor.existing ? 'Edit Identification' : 'Add Identification'}</legend>
      <label>ID Type<select className={field} value={editor.id_type} disabled={editor.existing} onChange={event => updateEditor('id_type', event.target.value)}>
        {(editor.existing ? [editor.id_type] : missingTypes).map(type => <option key={type} value={type}>{types[type]}</option>)}
      </select></label>
      <label>ID Number<input className={field} type="password" autoComplete="off" maxLength={80} placeholder={editor.existing ? 'Enter a replacement number' : ''} disabled={editor.clearNumber} value={editor.id_number} onChange={event => updateEditor('id_number', event.target.value)} /></label>
      {editor.existing && <label className="col-span-full"><input type="checkbox" checked={Boolean(editor.clearNumber)} onChange={event => updateEditor('clearNumber', event.target.checked)} /> Clear stored ID number</label>}
      <label className="col-span-full">Registered Name<input className={field} maxLength={180} value={editor.registered_name} onChange={event => updateEditor('registered_name', event.target.value)} /></label>
      <label>Date Issued<input className={field} type="date" value={editor.issued_on} onChange={event => updateEditor('issued_on', event.target.value)} /></label>
      <label>Expiration Date<input className={field} type="date" value={editor.expires_on} onChange={event => updateEditor('expires_on', event.target.value)} /></label>
      <label className="col-span-full">Remarks<textarea className={field} maxLength={1000} value={editor.remarks} onChange={event => updateEditor('remarks', event.target.value)} /></label>
      <div className="col-span-full flex gap-2"><button type="button" className={button} onClick={save}>Save Identification</button><button type="button" className={button} onClick={() => setEditor(null)}>Cancel</button></div>
    </fieldset>}
    {upload && <div role="status" className="rounded-lg bg-blue-50 p-3">Uploading {upload.name} · {upload.progress}% <progress max="100" value={upload.progress} className="ml-2 align-middle" /></div>}
    {records?.map(record => <article key={record.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold text-slate-900">{types[record.id_type]}</h4>
        <span className="rounded-full bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-800">{statuses[record.review_status]}</span>
      </div>
      <p>{record.registered_name || 'Registered name missing'} · <span className="font-mono">{revealed[record.id] || record.number_masked || 'Number missing'}</span></p>
      {record.remarks && <p className="text-slate-600">{record.remarks}</p>}
      <details className="text-slate-600">
        <summary className="cursor-pointer font-semibold">View Details</summary>
        <p>Issued {record.issued_on || '—'} · Expires {record.expires_on || '—'}</p>
        {record.reviewed_at && <p>Reviewed {record.reviewed_at} · HR user {record.reviewed_by}</p>}
        {record.review_remarks && <p>{record.review_remarks}</p>}
      </details>
      <div className="flex flex-wrap gap-2">
        {access.reveal && record.has_number ? <button type="button" className={button} disabled={busy} onClick={() => {
          if (revealed[record.id]) setRevealed(value => ({ ...value, [record.id]: null }))
          else perform(async () => {
            const number = (await requestApi(`${path}/${record.id}/number`)).data.id_number
            if (number) setRevealed(value => ({ ...value, [record.id]: number }))
            else setNotice({ type: 'info', message: 'No ID number has been entered for this record.' })
          })
        }}>{revealed[record.id] ? 'Hide Number' : 'Show Number'}</button> : null}
        {access.manage && <button type="button" className={button} disabled={busy} onClick={() => startEdit(record)}>Edit Details</button>}
        {access.review && <button type="button" className={button} disabled={busy} onClick={() => setReview({ id: record.id, status: 'pending_hr_review', remarks: '' })}>Review</button>}
      </div>
      {review?.id === record.id && <fieldset disabled={busy} className="space-y-2 rounded-lg bg-slate-50 p-2">
        <label>Review status<select className={field} value={review.status} onChange={event => setReview({ ...review, status: event.target.value })}>
          {['pending_hr_review', 'hr_reviewed', 'needs_update', 'rejected'].map(status => <option key={status} value={status}>{statuses[status]}</option>)}
        </select></label>
        <label>Review remarks<textarea className={field} maxLength={1000} value={review.remarks} onChange={event => setReview({ ...review, remarks: event.target.value })} /></label>
        <div className="flex gap-2">
          <button type="button" className={button} onClick={() => perform(async () => {
            await requestApi(`${path}/${record.id}/review`, { method: 'PATCH', body: JSON.stringify(review) })
            setReview(null)
            await refresh()
          })}>Save Review</button>
          <button type="button" className={button} onClick={() => setReview(null)}>Cancel</button>
        </div>
      </fieldset>}
      {!activeFiles(record).length && <p className="text-amber-800">Supporting document missing</p>}
      <ul className="divide-y divide-slate-100">
        {record.documents.map(document => <li key={document.id} className="flex flex-wrap items-center gap-2 py-2">
          <span className="mr-auto break-all text-xs text-slate-700">
            {document.download_name} · {sizeLabel(document.file_size)} · {document.uploaded_at} · HR user {document.uploaded_by} · v{document.version} · {document.document_status}
            {document.retired_at && <span className="block text-slate-500">{document.retired_at} · {document.retirement_reason}</span>}
          </span>
          {document.document_status !== 'purged' && <>
            <button type="button" className={button} disabled={busy} onClick={() => showFile(record, document, false)}>Preview</button>
            <button type="button" className={button} disabled={busy} onClick={() => showFile(record, document, true)}>Download</button>
          </>}
          {access.manage && document.document_status === 'active' && <>
            <label className={button}>Replace<input aria-label={`Replace ${document.download_name}`} className="sr-only" type="file" accept={accept} disabled={busy} onChange={event => { uploadFiles(record, event.target.files, document); event.target.value = '' }} /></label>
            <button type="button" className={button} disabled={busy} onClick={() => removeFile(record, document)}>Remove</button>
          </>}
        </li>)}
      </ul>
      {access.manage && <label className="block cursor-pointer rounded-lg border border-dashed border-blue-300 bg-blue-50 p-2 text-blue-800" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); uploadFiles(record, event.dataTransfer.files) }}>
        Browse Files or drop JPG, PNG or PDF files
        <input aria-label={`Upload documents for ${types[record.id_type]}`} className="sr-only" type="file" accept={accept} multiple disabled={busy} onChange={event => { uploadFiles(record, event.target.files); event.target.value = '' }} />
      </label>}
    </article>)}
    {preview && <div role="dialog" aria-modal="true" aria-label="Document preview" className="fixed inset-0 z-[95] flex flex-col items-center justify-center bg-slate-950/70 p-4">
      <div className="flex max-h-full w-full max-w-4xl flex-col overflow-auto rounded-xl bg-white p-4">
        <div className="mb-3 flex justify-between gap-2"><h4 className="break-all font-bold">{preview.download_name}</h4><button type="button" className={button} onClick={() => setPreview(null)}>Close Preview</button></div>
        {preview.mime_type === 'application/pdf'
          ? <iframe src={preview.url} title={preview.download_name} className="h-[70vh] w-full" />
          : <img className="m-auto max-h-[75vh] object-contain" src={preview.url} alt={preview.download_name} />}
      </div>
    </div>}
  </section>
}

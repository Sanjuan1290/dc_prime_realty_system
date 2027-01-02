import { useState } from 'react'
import { Link, useNavigate, useParams, useLocation } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FiClock, FiDownload, FiEye, FiFileText, FiGrid, FiPlus, FiSearch, FiTrash2, FiUpload, FiX } from 'react-icons/fi'
import PageHeader from '../../components/Shared/PageHeader'
import ReviewReturnLink from '../../components/Shared/ReviewReturnLink'
import StatusAlert from '../../components/Shared/StatusAlert'
import ConfirmActionModal from '../../components/Shared/ConfirmActionModal'
import AddListingModal from '../../components/Lot_Projects/ListingComponents/AddListingModal/AddListingModal'
import ListingImportModal from '../../components/Lot_Projects/ListingComponents/ListingImportModal/ListingImportModal'
import ListingImportHistoryModal from '../../components/Lot_Projects/ListingComponents/ListingImportModal/ListingImportHistoryModal'
import ExportListingsModal from '../../components/Lot_Projects/ListingComponents/ExportListingsModal'
import CombinedListingDetails from '../../components/Lot_Projects/ListingComponents/CombinedListingDetails'
import ListingImportChoiceModal from '../../components/Lot_Projects/ListingComponents/ListingImportChoiceModal'
import {useFetch, useFetchDelete, useFetchPost, getDoubleCheckNotice} from '../../utils/useFetch'
import useCurrentUser from '../../utils/useCurrentUser'
import { hasPermission, PERMISSIONS } from '../../config/permissions'

const money = (value) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value || 0))

const statusTone = (status) => {
  if (status === 'Available') return 'bg-emerald-50 text-emerald-700 ring-emerald-100'
  if (status === 'Hold') return 'bg-amber-50 text-amber-700 ring-amber-100'
  if (status?.includes('Pending')) return 'bg-red-50 text-red-700 ring-red-100'
  if (status === 'Fully Paid') return 'bg-blue-50 text-blue-700 ring-blue-100'
  return 'bg-slate-100 text-slate-700 ring-slate-200'
}

const Listings = ({ projectSlug }) => {
  const navigate = useNavigate()
  const location = useLocation()
  const reviewReturnId = new URLSearchParams(location.search).get('reviewReturnId')
  const queryClient = useQueryClient()
  const { data: currentUserData } = useCurrentUser()
  const user = currentUserData?.user
  const canImport = hasPermission(user, PERMISSIONS.LOT_LISTINGS_IMPORT)
  const canUndoImport = hasPermission(user, PERMISSIONS.LOT_LISTINGS_IMPORT_UNDO)
  const canCreate = hasPermission(user, PERMISSIONS.LOT_LISTINGS_CREATE)
  const canBulkEdit = hasPermission(user, PERMISSIONS.LOT_LISTINGS_EDIT)
  const canPrint = hasPermission(user, PERMISSIONS.SYSTEM_PROJECTS_PRINT_PRICE_LIST)
  const canDelete = hasPermission(user, PERMISSIONS.LOT_LISTINGS_DELETE)
  const canViewProfile = hasPermission(user, PERMISSIONS.LOT_LISTING_PROFILE_VIEW)
  const canViewSystemDocuments = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENTS_VIEW)
  const canViewDocumentTemplates = hasPermission(user, PERMISSIONS.SYSTEM_DOCUMENT_TEMPLATES_VIEW)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [showAddModal, setShowAddModal] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [showImportChoice, setShowImportChoice] = useState(false)
  const [showImportHistory, setShowImportHistory] = useState(false)
  const [showExportModal, setShowExportModal] = useState(false)
  const [listingToDelete, setListingToDelete] = useState(null)
  const [alert, setAlert] = useState(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [combining, setCombining] = useState(false)
  const [selectedUnits, setSelectedUnits] = useState(() => new Map())
  const [combinationPreview, setCombinationPreview] = useState(null)
  const setUnitsChecked = (units, checked) => setSelectedUnits(current => {
    const next = new Map(current)
    for (const { id, unitCode } of units) {
      if (checked) next.set(Number(id), { id, unitCode })
      else next.delete(Number(id))
    }
    return next
  })

  const queryString = new URLSearchParams({
    saleablePackages: '1',
    ...(search.trim() ? { search: search.trim() } : {}),
    ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
  }).toString()

  const { data, isLoading, isFetching, isPlaceholderData, isError, error } = useQuery({
    queryKey: ['lot-listings', projectSlug, queryString],
    queryFn: () => useFetch(`/projects/lot-projects/${projectSlug}/listings${queryString ? `?${queryString}` : ''}`),
    enabled: Boolean(projectSlug),
    placeholderData: keepPreviousData,
  })

  const { data: documentsData, isLoading: isDocumentsLoading } = useQuery({
    queryKey: ['documents'],
    queryFn: () => useFetch('/documents/getDocuments'),
    enabled: canCreate && canViewSystemDocuments,
  })

  const { data: templatesData, isLoading: isTemplatesLoading } = useQuery({
    queryKey: ['document-templates'],
    queryFn: () => useFetch('/documents/getTemplates'),
    enabled: canCreate && canViewDocumentTemplates,
  })

  const addListingMutation = useMutation({
    mutationFn: (payload) => useFetchPost(`/projects/lot-projects/${projectSlug}/listings`, payload, {
      doubleCheck: { type: 'listing', mode: 'create', data: payload, meta: { projectName: project?.name || project?.lot_project_name || projectSlug } },
    }),
    onMutate: (payload) => {
      setAlert({ type: 'loading', message: `Preparing ${payload.unitCode || 'listing'} review...` })
    },
    onSuccess: (result) => {
      setShowAddModal(false)
      setAlert({ type: 'success', message: result?.message || 'Listing added successfully.' })
      queryClient.invalidateQueries({ queryKey: ['lot-listings', projectSlug] })
      queryClient.invalidateQueries({ queryKey: ['lot-dashboard', projectSlug] })
    },
    onError: (mutationError) => {
      setAlert(getDoubleCheckNotice(mutationError, 'Failed to add listing.'))
    },
  })

  const deleteListingMutation = useMutation({
    mutationFn: (listingId) => useFetchDelete(`/projects/lot-projects/${projectSlug}/listings/${listingId}`, { confirmationHandled: 'compact' }),
    onMutate: () => {
      setAlert({ type: 'loading', message: 'Deleting listing...' })
    },
    onSuccess: (result, listingId) => {
      setListingToDelete(null)
      setUnitsChecked([{ id: listingId }], false)
      setAlert({ type: 'success', message: result?.message || 'Listing deleted.' })
      queryClient.invalidateQueries({ queryKey: ['lot-listings', projectSlug] })
      queryClient.invalidateQueries({ queryKey: ['lot-dashboard', projectSlug] })
    },
    onError: (mutationError) => {
      setAlert(getDoubleCheckNotice(mutationError, 'Failed to delete listing.'))
    },
  })

  const listings = data?.data || []
  const totalPages = Math.max(1, Math.ceil(listings.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const paginatedListings = listings.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const pageStart = listings.length ? ((currentPage - 1) * pageSize) + 1 : 0
  const pageEnd = Math.min(currentPage * pageSize, listings.length)
  const project = data?.project || {}
  const canCombine = canBulkEdit && data?.combinationsEnabled
  const eligible = listing => !listing.combination && listing.rawStatus === 'available' && !listing.current_account_id && !listing.pending_buyer_form_submission_id && !listing.hasActiveBuyerForm
  const isSelected = listing => selectedUnits.has(Number(listing.id))
  const showCombineSelection = canCombine && combining
  const selectedOffPage = selectedUnits.size - paginatedListings.filter(isSelected).length
  const previewMutation = useMutation({
    mutationFn: ids => useFetchPost(`/projects/lot-projects/${projectSlug}/combinations/preview`, { listingIds: ids }, { confirmationHandled: 'compact' }),
    onSuccess: result => setCombinationPreview(result.data),
    onError: error => setAlert({ type: 'error', message: error.message }),
  })
  const combineMutation = useMutation({
    mutationFn: preview => useFetchPost(`/projects/lot-projects/${projectSlug}/combinations`, {
      listingIds: preview.members.map(member => member.id), previewVersion: preview.previewVersion,
    }, { confirmationHandled: 'compact' }),
    onSuccess: ({ data: group }) => {
      setCombinationPreview(null)
      setCombining(false)
      setSelectedUnits(new Map())
      setAlert({ type: 'success', message: `${group.reference} is available to hold or reserve.` })
      queryClient.invalidateQueries({ queryKey: ['lot-listings', projectSlug] })
      queryClient.invalidateQueries({ queryKey: ['lot-dashboard', projectSlug] })
      queryClient.invalidateQueries({ queryKey: ['workflow-reviews'] })
      queryClient.invalidateQueries({ queryKey: ['workflow-summary'] })
      queryClient.invalidateQueries({ queryKey: ['workflow-notifications'] })
    },
  })
  const overviewData = data?.overview || {
    total: listings.length,
    available: listings.filter((item) => item.status === 'Available').length,
    sold: listings.filter((item) => item.status?.includes('Sold') || item.status === 'Fully Paid').length,
    hold: listings.filter((item) => item.status === 'Hold').length,
  }

  const overview = [
    { label: 'Physical Lots', value: overviewData.total || 0 },
    { label: 'Available to Sell', value: overviewData.available || 0 },
    { label: 'Lots Sold', value: overviewData.sold || 0 },
    { label: 'Lots on Hold', value: overviewData.hold || 0 },
  ]

  const handleAddListing = async (payload) => {
    await addListingMutation.mutateAsync(payload)
  }

  const handleDeleteListing = (listing) => {
    const listingKey = listing.routeId || listing.id || listing.unitCode
    const unitLabel = listing.unitCode || 'this listing'

    if (!listingKey) {
      setAlert({ type: 'error', message: 'Listing ID is missing. Please refresh and try again.' })
      return
    }

    setListingToDelete({ ...listing, listingKey, unitLabel })
  }

  return (
    <main className="flex flex-col gap-6">
      <ReviewReturnLink role={user?.role} reviewId={reviewReturnId} />
      <section className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <PageHeader title={`${project.name || project.lot_project_name || 'Lot Project'} Listings / Units`} description="Database-connected inventory table with price columns, document setup, and unit profile links." icon={FiGrid} />
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setShowExportModal(true)} disabled={isLoading} className="inline-flex h-11 items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 hover:bg-slate-50 disabled:opacity-60"><FiDownload />Export Listings</button>
          {canImport ? <button type="button" onClick={() => setShowImportHistory(true)} disabled={isLoading} className="inline-flex h-11 items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"><FiClock className="h-4 w-4" />Import History</button> : null}
          {(canImport || canBulkEdit) ? <button type="button" onClick={() => setShowImportChoice(true)} disabled={isLoading} className="inline-flex h-11 items-center justify-center gap-2 rounded-2xl border border-blue-200 bg-blue-50 px-4 text-sm font-black text-blue-700 transition hover:bg-blue-100 disabled:opacity-60"><FiUpload className="h-4 w-4" />Import Excel</button> : null}
          {canCreate ? <button type="button" onClick={() => setShowAddModal(true)} disabled={isLoading || isDocumentsLoading || isTemplatesLoading} className="inline-flex h-11 items-center justify-center gap-2 rounded-2xl bg-blue-600 px-5 text-sm font-black text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"><FiPlus className="h-4 w-4" />Add Listing</button> : null}
        </div>
      </section>

      {location.state?.bulkResult ? <StatusAlert type="success" message={location.state.bulkResult} onClose={() => navigate(location.pathname, { replace: true, state: null })} /> : null}
      {alert ? <StatusAlert type={alert.type} message={alert.message} onClose={alert.type === 'loading' ? undefined : () => setAlert(null)} /> : null}
      {isLoading ? <StatusAlert type="loading" message="Loading listings from database..." /> : null}
      {!isLoading && isFetching ? <StatusAlert type="info" message="Refreshing listings..." /> : null}
      {isError ? <StatusAlert type="error" message={error?.message || 'Failed to load listings.'} /> : null}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{overview.map((item) => <div key={item.label} className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-xs font-black uppercase tracking-[0.2em] text-slate-400">{item.label}</p><p className="mt-3 text-3xl font-black text-slate-950">{isLoading ? '...' : item.value}</p></div>)}</section>

      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-5 lg:flex-row lg:items-center lg:justify-between">
          <div><h2 className="text-lg font-black text-slate-950">Unit Inventory</h2><p className="text-sm font-semibold text-slate-500">Showing {pageStart}-{pageEnd} of {listings.length} database record(s).</p></div>
          <div className="flex flex-col gap-2 sm:flex-row">
            {showCombineSelection ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={previewMutation.isPending} onClick={() => { setCombining(false); setSelectedUnits(new Map()) }} className="h-11 rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold text-slate-700 disabled:opacity-50">Cancel Selection</button>
                <button type="button" disabled={!selectedUnits.size || previewMutation.isPending} onClick={() => setSelectedUnits(new Map())} className="h-11 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-4 text-sm font-bold text-slate-700 disabled:opacity-50">Uncheck All</button>
                <button type="button" disabled={selectedUnits.size < 2 || previewMutation.isPending} onClick={() => { combineMutation.reset(); previewMutation.mutate([...selectedUnits.keys()]) }} className="h-11 whitespace-nowrap rounded-xl bg-blue-600 px-4 text-sm font-bold text-white disabled:opacity-50">{previewMutation.isPending ? 'Preparing preview…' : `Combine Selected (${selectedUnits.size})`}</button>
              </div>
            ) : canCombine ? (
              <button type="button" onClick={() => setCombining(true)} className="h-11 whitespace-nowrap rounded-xl bg-blue-600 px-4 text-sm font-bold text-white">Combine Listing</button>
            ) : null}
            <label className="relative"><FiSearch className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} placeholder="Search unit, buyer, cadastral..." className="h-11 w-full rounded-2xl border border-slate-200 bg-white pl-11 pr-3 text-sm font-semibold outline-none transition focus:border-blue-300 focus:ring-4 focus:ring-blue-50 sm:w-80" /></label>
            <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1) }} className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm font-black text-slate-700 outline-none transition focus:border-blue-300 focus:ring-4 focus:ring-blue-50"><option value="all">All Status</option><option value="available">Available</option><option value="sold">Sold / Active</option><option value="fully_paid">Fully Paid</option><option value="hold">Hold</option><option value="pending_for_cancellation">Pending Cancellation</option><option value="cancelled">Cancelled</option></select>
          </div>
        </div>

        {showCombineSelection && selectedUnits.size > 0 ? (
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
            <div className="py-1 text-xs font-bold text-slate-700">
              <p>Selected units</p>
              {selectedOffPage > 0 ? <p className="mt-0.5 font-medium text-slate-500">{selectedOffPage} off this page</p> : null}
            </div>
            <ul aria-label="Selected units" className="flex max-h-32 flex-1 flex-wrap items-start gap-2 overflow-y-auto p-0.5">
              {[...selectedUnits.values()].map(unit => (
                <li key={unit.id}>
                  <button type="button" aria-label={`Remove ${unit.unitCode} from selection`} disabled={previewMutation.isPending} onClick={() => setUnitsChecked([unit], false)} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-blue-50 px-2.5 py-1 text-xs font-bold text-blue-700 ring-1 ring-inset ring-blue-200 hover:bg-blue-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50">
                    {unit.unitCode}<FiX aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="overflow-x-auto">
          <table className="min-w-[1650px] divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50"><tr>{['Unit ID','Old Unit IDs','Cadastral Lots','Lot Type','Area','Installment Price / sqm','Cash Price / sqm','Installment TCP','Cash TCP','LMF Rate','RS','Buyer','Documents','Status','Actions'].map((head) => <th key={head} className="px-4 py-3 text-left text-xs font-black uppercase tracking-wider text-slate-500">{head}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading ? <tr><td colSpan={15} className="px-4 py-10 text-center text-sm font-semibold text-slate-500">Loading listings...</td></tr> : null}
              {!isLoading && listings.length === 0 ? <tr><td colSpan={15} className="px-4 py-10 text-center text-sm font-semibold text-slate-500">No listings found. Add your first listing for this project.</td></tr> : null}
              {!isLoading && paginatedListings.map((listing) => <tr key={listing.id || listing.unitCode} className="transition hover:bg-slate-50">
                <td className="px-4 py-4 font-black text-slate-950">
                  {showCombineSelection && eligible(listing) ? <input type="checkbox" aria-label={`Select ${listing.unitCode}`} className="mr-2 align-middle" checked={isSelected(listing)} disabled={isPlaceholderData || previewMutation.isPending} onChange={event => setUnitsChecked([listing], event.target.checked)} /> : null}
                  <span className="[overflow-wrap:anywhere]">{listing.unitLabel || listing.unitCode}</span>
                  {listing.combination ? (
                    <details className="mt-1 whitespace-nowrap text-xs font-semibold text-blue-700">
                      <summary className="cursor-pointer">{listing.combination.members.length} member lots</summary>
                      <ul>{listing.combination.members.map(member => <li key={member.id}>{member.unitId} · {member.lotType || '—'} · {member.area} sqm</li>)}</ul>
                    </details>
                  ) : null}
                </td>
                <td className="px-4 py-4 font-semibold text-slate-600">{listing.combination ? '—' : listing.oldUnitIds}</td>
                <td className="px-4 py-4"><div className="flex flex-wrap gap-1">{(listing.cadastralLots || []).length ? listing.cadastralLots.map((lot) => <span key={lot} className="rounded-lg bg-slate-100 px-2 py-1 text-xs font-black text-slate-700">{lot}</span>) : <span className="text-slate-400">-</span>}</div></td>
                <td className="px-4 py-4 font-semibold text-slate-700">{listing.lotType}</td><td className="px-4 py-4 font-semibold text-slate-700">{listing.area} sqm</td><td className="px-4 py-4 font-semibold text-slate-700">{money(listing.installmentPricePerSqm ?? listing.pricePerSqm)}</td><td className="px-4 py-4 font-semibold text-slate-700">{money(listing.cashPricePerSqm ?? listing.pricePerSqm)}</td><td className="px-4 py-4 font-black text-slate-900">{money(listing.installmentTcp ?? listing.tcp)}</td><td className="px-4 py-4 font-black text-slate-900">{money(listing.cashTcp ?? listing.tcp)}</td><td className="px-4 py-4 font-semibold text-slate-700">{listing.lmfRate}%</td><td className="px-4 py-4 font-semibold text-slate-700">{money(listing.reservationFee)}</td><td className="px-4 py-4 font-semibold text-slate-700">{listing.buyer}</td>
                <td className="px-4 py-4"><span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-3 py-1 text-xs font-black text-blue-700 ring-1 ring-blue-100"><FiFileText className="h-3.5 w-3.5" />{listing.documentStatus}</span></td>
                <td className="px-4 py-4"><span className={`rounded-full px-3 py-1 text-xs font-black ring-1 ${statusTone(listing.status)}`}>{listing.status}</span></td>
                <td className="px-4 py-4"><div className="flex flex-wrap gap-2">{canViewProfile ? <Link to={`/portal/lot-projects/${projectSlug}/listings/${listing.routeId || listing.id || listing.unitCode}`} className="inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-xs font-black text-slate-700 transition hover:bg-slate-50"><FiEye className="h-4 w-4" />Details</Link> : null}{canDelete && !listing.combination ? <button type="button" onClick={() => handleDeleteListing(listing)} disabled={deleteListingMutation.isPending} className="inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 text-xs font-black text-red-700 transition hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60"><FiTrash2 className="h-4 w-4" />Delete</button> : null}{!canViewProfile && !canDelete ? <span className="inline-flex h-9 items-center px-3 text-xs font-semibold text-slate-400">View only</span> : null}</div></td>
              </tr>)}
            </tbody>
          </table>
        </div>

        <div className="flex flex-col gap-3 border-t border-slate-200 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm font-semibold text-slate-600">Showing {pageStart}-{pageEnd} of {listings.length} records</p>
          <div className="flex flex-wrap items-center gap-2">
            <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }} className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm font-black text-slate-700">
              {[10, 20, 50].map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
            <button type="button" onClick={() => setPage(currentPage - 1)} disabled={currentPage <= 1} className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 disabled:cursor-not-allowed disabled:text-slate-300">Previous</button>
            <span className="h-9 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-black text-slate-700">Page {currentPage} of {totalPages}</span>
            <button type="button" onClick={() => setPage(currentPage + 1)} disabled={currentPage >= totalPages} className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 disabled:cursor-not-allowed disabled:text-slate-300">Next</button>
          </div>
        </div>
      </section>

      {showExportModal ? <ExportListingsModal projectSlug={projectSlug} projectName={project.name} canPrint={canPrint} onClose={() => setShowExportModal(false)} /> : null}
      {combinationPreview ? <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 p-4" role="presentation">
        <section className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-2xl bg-white p-5 shadow-xl" role="dialog" aria-modal="true" aria-labelledby="combine-preview-title">
          <h2 id="combine-preview-title" className="mb-3 text-lg font-bold">Combine {combinationPreview.members.length} listings</h2>
          <CombinedListingDetails combination={combinationPreview} />
          {combineMutation.isError ? <StatusAlert type="error" message={combineMutation.error.message} /> : null}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" disabled={combineMutation.isPending} onClick={() => setCombinationPreview(null)} className="rounded-lg border px-4 py-2 font-bold">Cancel</button>
            <button type="button" disabled={combineMutation.isPending} onClick={() => combineMutation.mutate(combinationPreview)} className="rounded-lg bg-blue-600 px-4 py-2 font-bold text-white disabled:opacity-60">Confirm Combination</button>
          </div>
        </section>
      </div> : null}
      {showAddModal && canCreate ? <AddListingModal project={project} projectDefaultDocuments={project.defaultDocuments || []} libraryDocuments={canViewSystemDocuments ? documentsData?.documents || [] : []} documentTemplates={canViewDocumentTemplates ? templatesData?.templates || [] : []} templateDocuments={canViewDocumentTemplates ? templatesData?.template_documents || [] : []} isLoadingDefaults={isDocumentsLoading || isTemplatesLoading} onClose={() => setShowAddModal(false)} onSave={handleAddListing} isSaving={addListingMutation.isPending} /> : null}
      {showImportChoice && (canImport || canBulkEdit) ? <ListingImportChoiceModal
        canCreateListings={canImport}
        canEditListings={canBulkEdit}
        onClose={() => setShowImportChoice(false)}
        onCreate={() => { setShowImportChoice(false); setShowImportModal(true) }}
        onEdit={() => { setShowImportChoice(false); navigate(`/portal/lot-projects/${projectSlug}/listings/bulk-edit`) }}
      /> : null}
      {showImportModal && canImport ? <ListingImportModal project={project} projectSlug={projectSlug} onOpenBulkEdit={canBulkEdit ? () => { setShowImportModal(false); navigate(`/portal/lot-projects/${projectSlug}/listings/bulk-edit`) } : undefined} onClose={() => setShowImportModal(false)} onImported={async () => { setShowImportModal(false); setAlert({ type: 'success', message: 'Listing import completed. You can review or undo it from Import History.' }); await queryClient.invalidateQueries({ queryKey: ['lot-listings', projectSlug] }); await queryClient.invalidateQueries({ queryKey: ['lot-dashboard', projectSlug] }); await queryClient.invalidateQueries({ queryKey: ['listing-import-history', projectSlug] }) }} /> : null}
      {showImportHistory && canImport ? <ListingImportHistoryModal projectSlug={projectSlug} canUndo={canUndoImport} onClose={() => setShowImportHistory(false)} /> : null}
      <ConfirmActionModal
        open={canDelete && Boolean(listingToDelete)}
        title={`Delete ${listingToDelete?.unitLabel || 'listing'}?`}
        message="Only a listing that has never had a buyer account can be deleted. Buyer, payment, document, and commission history must be removed through the verified account purge instead."
        confirmLabel="Delete Empty Listing"
        isPending={deleteListingMutation.isPending}
        onClose={() => {
          if (!deleteListingMutation.isPending) setListingToDelete(null)
        }}
        onConfirm={() => {
          if (listingToDelete?.listingKey) deleteListingMutation.mutate(listingToDelete.listingKey)
        }}
      />
    </main>
  )
}

export default function ProjectListings() {
  const { projectSlug } = useParams()
  return <Listings key={projectSlug} projectSlug={projectSlug} />
}





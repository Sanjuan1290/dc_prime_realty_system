import { useQuery } from '@tanstack/react-query'
import { useFetch } from '../../../../utils/useFetch'

export function useScopedProofOfIncomePrint(payload, receiptIds) {
  const sellerId = Number(payload.sellerId || payload.seller?.accredited_seller_id)
  const query = useQuery({
    queryKey: ['proof-of-income-print', sellerId, receiptIds],
    queryFn: () => useFetch(`/accredited/${sellerId}/proof-of-income-receipts?purpose=print`),
    enabled: sellerId > 0 && receiptIds.length > 0,
    gcTime: 0,
  })
  const data = query.data?.data
  const byId = new Map((data?.receipts || []).map(receipt => [Number(receipt.receiptId), receipt]))
  const receipts = receiptIds.map(id => byId.get(Number(id))).filter(Boolean)
  return {
    seller: data?.seller,
    receipts: query.isFetching || query.isError ? [] : receipts,
    message: query.isFetching ? 'Checking receipt access…'
      : query.isError ? query.error.message
        : 'No selected receipts are available within your project access.',
  }
}

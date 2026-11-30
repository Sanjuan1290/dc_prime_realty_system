import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FiUser } from 'react-icons/fi'
import { requestApiBlob } from '../../../utils/apiClient'
import { employeeInitials } from '../../../utils/employeePhoto'

export default function EmployeeAvatar({ employee, preview, className }) {
  const employeeId = employee.employee_id
  const photoVersion = employee.photo_version
  const { data } = useQuery({
    queryKey: ['employee-profile-photo', employeeId, photoVersion],
    queryFn: () => requestApiBlob(`/employees/${employeeId}/photo`),
    enabled: preview === undefined && Boolean(employeeId && photoVersion),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  const blob = data?.blob
  const [photo, setPhoto] = useState(null)
  useEffect(() => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    setPhoto({ blob, url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  const src = preview === undefined ? (photo?.blob === blob ? photo?.url : null) : preview

  return <span aria-hidden="true" className={`relative grid shrink-0 place-items-center overflow-hidden bg-blue-100 font-black text-blue-800 ${className}`}>
    {employeeInitials(employee) || <FiUser />}
    {src && <img key={src} src={src} alt="" className="absolute inset-0 h-full w-full object-cover" onError={event => { event.currentTarget.style.visibility = 'hidden' }} />}
  </span>
}

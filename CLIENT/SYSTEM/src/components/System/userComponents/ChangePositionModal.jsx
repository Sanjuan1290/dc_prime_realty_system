import { useState } from 'react'
import CreateSystemUserModal from './CreateSystemUserModal'
import DeactivateSystemUserModal from './DeactivateSystemUserModal'

const ChangePositionModal = ({ user, onClose, onSaved }) => {
  const [deactivated, setDeactivated] = useState(user.status === 'inactive')

  if (deactivated) {
    return <CreateSystemUserModal previousAccount={user} onClose={onClose} onSaved={onSaved} />
  }

  return (
    <DeactivateSystemUserModal
      user={user}
      onClose={onClose}
      onContinue={message => {
        onSaved?.(message)
        setDeactivated(true)
      }}
    />
  )
}

export default ChangePositionModal

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App'
import { hrAvailability } from './utils/apiClient'
import { refreshUnavailableQueries } from '../../shared/useApiAvailability.js'
import './index.css'
const client=new QueryClient({defaultOptions:{
  queries:{retry:false,refetchOnWindowFocus:false,refetchOnReconnect:false,retryOnMount:false,refetchIntervalInBackground:false},
  mutations:{retry:false,networkMode:'always'},
}})
refreshUnavailableQueries(hrAvailability, client)
createRoot(document.getElementById('root')).render(<StrictMode><QueryClientProvider client={client}><App/></QueryClientProvider></StrictMode>)

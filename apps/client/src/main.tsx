import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import './themes/stonehold.css'
import './lib/popupMotion.css'
import './lib/raised.css'
import App from './App.tsx'
import { initTheme } from './lib/theme'
import { initChatSize } from './lib/chatSize'
import { watchPopupExits } from './lib/popupMotion'
import ErrorBoundary from './components/ErrorBoundary'
import { watchWindowErrors } from './lib/clientErrors'
import ConfirmHost from './components/ConfirmHost'
import { markAppShell } from './lib/appShell'

markAppShell()
initTheme()
initChatSize()
watchPopupExits()
watchWindowErrors()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <ErrorBoundary where="page" variant="page">
        <App />
        <ConfirmHost />
      </ErrorBoundary>
    </BrowserRouter>
  </StrictMode>,
)
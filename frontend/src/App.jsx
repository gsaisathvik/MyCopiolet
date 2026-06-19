import React, { useState, useEffect } from 'react';
import LandingPage from './components/LandingPage';
import InterviewPanel from './components/InterviewPanel';
import Teleprompter from './components/Teleprompter';
import TopBar from './components/TopBar';
import Notetaker from './components/Notetaker';
import JobRadar from './components/JobRadar';
import './App.css';

const ipcRenderer = window.require ? window.require('electron').ipcRenderer : null;

export default function App() {
  const [windowType, setWindowType] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const winParam = params.get('window');

    if (winParam && ['teleprompter', 'topbar'].includes(winParam)) {
      return winParam;
    }
    const savedToken = localStorage.getItem('auth_token');
    const savedView = localStorage.getItem('active_window_type');
    if (savedToken && savedView && ['auth', 'overlay', 'notetaker', 'radar'].includes(savedView)) {
      return savedView;
    }
    return 'auth';
  });

  const [token, setToken] = useState(() => localStorage.getItem('auth_token'));
  const [user, setUser] = useState(() => {
    try {
      const savedUser = localStorage.getItem('auth_user');
      return savedUser ? JSON.parse(savedUser) : null;
    } catch (_) {
      return null;
    }
  });

  const [toastMessage, setToastMessage] = useState(null);
  const toastTimeoutRef = React.useRef(null);

  const showToast = (msg) => {
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    setToastMessage(msg);
    toastTimeoutRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 3000);
  };

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    };
  }, []);

  // Sync Electron window configurations on active page change
  useEffect(() => {
    if (ipcRenderer) {
      ipcRenderer.send('current-view-changed', windowType);
    }
  }, [windowType]);

  // Save active view selection to localStorage for persistence across refreshes
  useEffect(() => {
    if (windowType && ['auth', 'overlay', 'notetaker', 'radar'].includes(windowType)) {
      localStorage.setItem('active_window_type', windowType);
    }
  }, [windowType]);

  // Set document title on load/mount based on active view
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const winParam = params.get('window');

    if (winParam === 'teleprompter') {
      document.title = 'Teleprompter & Notepad';
    } else if (winParam === 'topbar') {
      document.title = 'Top Bar Overlay';
    } else {
      document.title = 'My Interview Copilot';
    }
  }, []);

  // Listen to authentication push from main process
  useEffect(() => {
    if (ipcRenderer) {
      const handleAuthSession = (_, payload) => {
        if (payload?.token) {
          setToken(payload.token);
          setUser(payload.user || null);
          localStorage.setItem('auth_token', payload.token);
          if (payload.user) localStorage.setItem('auth_user', JSON.stringify(payload.user));
        }
      };
      ipcRenderer.on('auth-session', handleAuthSession);
      return () => {
        ipcRenderer.removeListener('auth-session', handleAuthSession);
      };
    }
  }, []);

  // Web-only/fallback state recovery from localStorage
  useEffect(() => {
    const savedToken = localStorage.getItem('auth_token');
    const savedUser = localStorage.getItem('auth_user');
    if (savedToken && !token) {
      setToken(savedToken);
      if (savedUser) {
        try {
          setUser(JSON.parse(savedUser));
        } catch (_) {}
      }
    }
  }, [token]);

  // Listen to change-view event from main process
  useEffect(() => {
    if (ipcRenderer) {
      const handleChangeView = (_, viewType) => {
        setWindowType(viewType);
      };
      ipcRenderer.on('change-view', handleChangeView);
      return () => {
        ipcRenderer.removeListener('change-view', handleChangeView);
      };
    }
  }, []);

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    localStorage.removeItem('auth_token');
    localStorage.removeItem('auth_user');
    localStorage.removeItem('active_window_type');
    setWindowType('auth');
    if (ipcRenderer) {
      ipcRenderer.send('go-back-to-auth');
    }
  };

  const handleBackToLanding = () => {
    setWindowType('auth');
    if (ipcRenderer) {
      ipcRenderer.send('go-back-to-auth-keep-session');
    }
  };

  const handleGoToPanel = () => {
    setWindowType('overlay');
    if (ipcRenderer) {
      ipcRenderer.send('auth-login-success', { token, user, targetView: 'overlay' });
    }
  };

  const renderView = () => {
    switch (windowType) {
      case 'auth':
        return (
          <LandingPage
            token={token}
            user={user}
            onLogout={handleLogout}
            onGoToPanel={handleGoToPanel}
            onGoToNotetaker={() => setWindowType('notetaker')}
            onGoToJobRadar={() => setWindowType('radar')}
            showToast={showToast}
            onLoginSuccess={(tok, usr, redirectTarget) => {
              setToken(tok);
              setUser(usr);
              localStorage.setItem('auth_token', tok);
              if (usr) localStorage.setItem('auth_user', JSON.stringify(usr));
              
              let targetView = redirectTarget || 'auth';
              if (targetView !== 'auth' && targetView !== 'notetaker' && targetView !== 'overlay' && targetView !== 'radar') {
                targetView = 'auth';
              }
              
              setWindowType(targetView);
              
              if (ipcRenderer) {
                ipcRenderer.send('auth-login-success', { token: tok, user: usr, targetView });
              }
            }}
          />
        );
      case 'overlay':
        return (
          <InterviewPanel
            token={token}
            user={user}
            onLogout={handleLogout}
            onBackToLanding={handleBackToLanding}
            onGoToNotetaker={() => setWindowType('notetaker')}
            onGoToJobRadar={() => setWindowType('radar')}
            showToast={showToast}
          />
        );
      case 'notetaker':
        return (
          <Notetaker
            token={token}
            user={user}
            onLogout={handleLogout}
            onBackToLanding={handleBackToLanding}
            onGoToPanel={handleGoToPanel}
            onGoToJobRadar={() => setWindowType('radar')}
            showToast={showToast}
          />
        );
      case 'radar':
        return (
          <JobRadar
            token={token}
            user={user}
            onLogout={handleLogout}
            onBackToLanding={handleBackToLanding}
            onGoToPanel={handleGoToPanel}
            onGoToNotetaker={() => setWindowType('notetaker')}
            showToast={showToast}
          />
        );
      case 'teleprompter':
        return <Teleprompter />;
      case 'topbar':
        return <TopBar />;
      default:
        return (
          <LandingPage
            token={token}
            user={user}
            onLogout={handleLogout}
            onGoToPanel={handleGoToPanel}
            onGoToNotetaker={() => setWindowType('notetaker')}
            onGoToJobRadar={() => setWindowType('radar')}
            showToast={showToast}
            onLoginSuccess={(tok, usr, redirectTarget) => {
              setToken(tok);
              setUser(usr);
              localStorage.setItem('auth_token', tok);
              if (usr) localStorage.setItem('auth_user', JSON.stringify(usr));
              
              let targetView = redirectTarget || 'auth';
              if (targetView !== 'auth' && targetView !== 'notetaker' && targetView !== 'overlay' && targetView !== 'radar') {
                targetView = 'auth';
              }
              
              setWindowType(targetView);
              
              if (ipcRenderer) {
                ipcRenderer.send('auth-login-success', { token: tok, user: usr, targetView });
              }
            }}
          />
        );
    }
  };

  return (
    <>
      {renderView()}
      {toastMessage && (
        <div className="custom-toast-notification">
          <i className="fa-solid fa-circle-info"></i>
          <span>{toastMessage}</span>
        </div>
      )}
    </>
  );
}

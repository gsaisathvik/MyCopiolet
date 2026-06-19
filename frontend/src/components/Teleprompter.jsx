import React, { useState, useEffect, useRef } from 'react';

const ipcRenderer = window.require ? window.require('electron').ipcRenderer : null;

export default function Teleprompter() {
  const [currentQuestion, setCurrentQuestion] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [customQuestion, setCustomQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [activeMode, setActiveMode] = useState('normal'); // 'normal', 'improvise', 'example'
  
  // Persistence & Versioning state
  const [activeQuestionId, setActiveQuestionId] = useState(null);
  const [versions, setVersions] = useState([]);
  const [activeVersionIndex, setActiveVersionIndex] = useState(-1);
  const [historyList, setHistoryList] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const outputPanelRef = useRef(null);
  const isAtBottomRef = useRef(false);
  const latestAnswerRef = useRef('');

  const logRenderer = (msg) => {
    ipcRenderer?.send('log-renderer-error', {
      message: `[teleprompter-renderer] ${msg}`,
      stack: '',
      details: { isGenerating, currentQuestion, activeQuestionId }
    });
  };

  const loadHistory = async () => {
    if (ipcRenderer) {
      try {
        const res = await ipcRenderer.invoke('teleprompter-get-questions');
        if (res && res.questions) {
          setHistoryList(res.questions);
        }
      } catch (err) {
        console.error('Failed to load history list:', err.message);
      }
    }
  };

  const handleSelectHistoryItem = async (qId) => {
    if (ipcRenderer) {
      try {
        const res = await ipcRenderer.invoke('teleprompter-get-question-detail', qId);
        if (res && res.question) {
          const q = res.question;
          setActiveQuestionId(q._id);
          setCurrentQuestion(q.text);
          setVersions(q.versions || []);
          if (q.versions && q.versions.length > 0) {
            const latestIndex = q.versions.length - 1;
            setAnswer(q.versions[latestIndex].content);
            setActiveVersionIndex(latestIndex);
            setActiveMode(q.versions[latestIndex].type);
            latestAnswerRef.current = q.versions[latestIndex].content;
          } else {
            setAnswer('');
            setActiveVersionIndex(-1);
            setActiveMode('normal');
            latestAnswerRef.current = '';
          }
          setShowHistory(false);
        }
      } catch (err) {
        console.error('Failed to fetch question detail:', err.message);
      }
    }
  };

  const saveCurrentGeneration = async (finalContent) => {
    if (!ipcRenderer || !finalContent || !finalContent.trim()) return;
    setIsSaving(true);
    try {
      if (activeQuestionId) {
        // Appending to an existing question
        logRenderer(`Appending new version. questionId=${activeQuestionId}, type=${activeMode}`);
        const res = await ipcRenderer.invoke('teleprompter-save-version', {
          questionId: activeQuestionId,
          content: finalContent.trim(),
          type: activeMode
        });
        if (res && res.ok && res.question) {
          setVersions(res.question.versions || []);
          setActiveVersionIndex(res.question.versions.length - 1);
        }
      } else {
        // Saving a brand new question (Version 1)
        logRenderer(`Saving new question: "${currentQuestion.slice(0, 30)}..."`);
        const res = await ipcRenderer.invoke('teleprompter-save-question', {
          text: currentQuestion,
          content: finalContent.trim(),
          type: activeMode
        });
        if (res && res.ok && res.question) {
          setActiveQuestionId(res.question._id);
          setVersions(res.question.versions || []);
          setActiveVersionIndex(0);
        }
      }
      // Refresh history panel entries
      loadHistory();
    } catch (err) {
      console.error('Failed to persist teleprompter data:', err.message);
    } finally {
      setIsSaving(false);
    }
  };

  const handlePrevVersion = () => {
    if (activeVersionIndex > 0) {
      const nextIndex = activeVersionIndex - 1;
      setActiveVersionIndex(nextIndex);
      const v = versions[nextIndex];
      setAnswer(v.content);
      setActiveMode(v.type);
      latestAnswerRef.current = v.content;
    }
  };

  const handleNextVersion = () => {
    if (activeVersionIndex < versions.length - 1) {
      const nextIndex = activeVersionIndex + 1;
      setActiveVersionIndex(nextIndex);
      const v = versions[nextIndex];
      setAnswer(v.content);
      setActiveMode(v.type);
      latestAnswerRef.current = v.content;
    }
  };

  const handleScroll = (e) => {
    const el = e.target;
    const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 25;
    isAtBottomRef.current = isAtBottom;
  };

  const handleMinimize = () => ipcRenderer?.send('window-minimize');
  const handleClose = () => ipcRenderer?.send('window-close');

  const handleClear = () => {
    setCurrentQuestion('');
    setAnswer('');
    setIsGenerating(false);
    setActiveQuestionId(null);
    setVersions([]);
    setActiveVersionIndex(-1);
    latestAnswerRef.current = '';
  };

  const startAnswerGeneration = (qText, mode = 'normal') => {
    logRenderer(`startAnswerGeneration called. qText="${qText}", mode="${mode}", isGenerating=${isGenerating}`);
    if (!qText || !qText.trim() || isGenerating) return;
    
    setIsGenerating(true);
    setCurrentQuestion(qText.trim());
    setActiveMode(mode);
    setAnswer(''); // Show loading initially
    isAtBottomRef.current = false;
    latestAnswerRef.current = '';

    if (mode === 'normal') {
      setActiveQuestionId(null);
      setVersions([]);
      setActiveVersionIndex(-1);
    }

    if (ipcRenderer) {
      logRenderer('Sending teleprompter-generate-answer');
      ipcRenderer.send('teleprompter-generate-answer', qText.trim(), mode);
    }
  };

  const handleCapture = () => {
    logRenderer(`handleCapture clicked. isGenerating=${isGenerating}, isCapturing=${isCapturing}`);
    if (isGenerating || isCapturing) return;
    if (ipcRenderer) {
      setIsCapturing(true);
      logRenderer('Sending teleprompter-capture-request');
      ipcRenderer.send('teleprompter-capture-request');
    }
  };

  const handleImprovise = () => {
    if (currentQuestion && !isGenerating) {
      startAnswerGeneration(currentQuestion, 'improvise');
    }
  };

  const handleExample = () => {
    if (currentQuestion && !isGenerating) {
      startAnswerGeneration(currentQuestion, 'example');
    }
  };

  const handleManualSend = (e) => {
    if (e) e.preventDefault();
    const q = customQuestion.trim();
    if (q) {
      setCustomQuestion('');
      startAnswerGeneration(q, 'normal');
    }
  };

  // Wire IPC listeners and load history on mount
  useEffect(() => {
    loadHistory();

    if (!ipcRenderer) {
      logRenderer('useEffect run: ipcRenderer is not available!');
      return;
    }
    logRenderer('useEffect run: registering listeners');

    const onCapturedQuestion = (_, questionText) => {
      logRenderer(`onCapturedQuestion event received: questionText="${questionText}"`);
      setIsCapturing(false);
      if (questionText && questionText.trim() && questionText !== '—') {
        startAnswerGeneration(questionText);
      } else {
        logRenderer('No valid questionText received or questionText is empty/placeholder');
        setAnswer('No active question found on the background screen.');
        isAtBottomRef.current = false;
      }
    };

    const onTeleprompterChunk = (_, data) => {
      logRenderer(`onTeleprompterChunk event received: isStreaming=${data.isStreaming}`);
      if (data.isStreaming) {
        setAnswer(data.answer);
        latestAnswerRef.current = data.answer;
      } else {
        setIsGenerating(false);
        if (data.answer) {
          setAnswer(data.answer);
          latestAnswerRef.current = data.answer;
        }
        saveCurrentGeneration(latestAnswerRef.current);
      }
    };

    const onAiAnswerStart = (_, data) => {
      logRenderer(`onAiAnswerStart event received: question="${data?.question}"`);
      const q = data?.question || '';
      if (q) {
        setCurrentQuestion(q.trim());
        setIsGenerating(true);
        setActiveMode('normal');
        setAnswer('');
        isAtBottomRef.current = false;
        latestAnswerRef.current = '';
        setActiveQuestionId(null);
        setVersions([]);
        setActiveVersionIndex(-1);
      }
    };

    const onAiAnswer = (_, data) => {
      logRenderer(`onAiAnswer event received: panel=${data.panel}, isStreaming=${data.isStreaming}`);
      if (data.panel === 'a') {
        if (data.isStreaming) {
          setAnswer(data.answer);
          latestAnswerRef.current = data.answer;
        } else {
          setIsGenerating(false);
          if (data.answer) {
            setAnswer(data.answer);
            latestAnswerRef.current = data.answer;
          }
          // Note: Since recording session live transcription manages its own database persistence
          // under Session models, we do not double-save them here as standalone questions.
        }
      }
    };

    ipcRenderer.on('captured-question', onCapturedQuestion);
    ipcRenderer.on('teleprompter-answer-chunk', onTeleprompterChunk);
    ipcRenderer.on('ai-answer-start', onAiAnswerStart);
    ipcRenderer.on('ai-answer', onAiAnswer);

    return () => {
      logRenderer('useEffect cleanup: removing listeners');
      ipcRenderer.removeListener('captured-question', onCapturedQuestion);
      ipcRenderer.removeListener('teleprompter-answer-chunk', onTeleprompterChunk);
      ipcRenderer.removeListener('ai-answer-start', onAiAnswerStart);
      ipcRenderer.removeListener('ai-answer', onAiAnswer);
    };
  }, [isGenerating, currentQuestion, activeQuestionId, activeMode]);

  // Auto-scroll output panel to bottom when answer changes
  useEffect(() => {
    if (outputPanelRef.current && isAtBottomRef.current) {
      outputPanelRef.current.scrollTop = outputPanelRef.current.scrollHeight;
    }
  }, [answer, currentQuestion]);

  return (
    <div className="teleprompter-window-root">
      <header className="header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button className="history-toggle-btn" onClick={() => { setShowHistory(!showHistory); loadHistory(); }} title="History">
            <i className="fa-solid fa-clock-rotate-left"></i>
          </button>
          <div className="header-title">✧ Teleprompter &amp; Notepad</div>
        </div>
        <div className="window-controls">
          <button className="win-btn" onClick={handleMinimize} title="Minimize">—</button>
          <button className="win-btn win-btn-close" onClick={handleClose} title="Close">×</button>
        </div>
      </header>

      {showHistory ? (
        <div className="history-drawer">
          <div className="history-drawer-header">
            <h3>Saved Questions</h3>
            <button className="history-close-btn" onClick={() => setShowHistory(false)}>×</button>
          </div>
          <div className="history-list">
            {historyList.length === 0 ? (
              <div className="history-empty">No saved questions yet.</div>
            ) : (
              historyList.map((item) => (
                <div key={item._id} className="history-item" onClick={() => handleSelectHistoryItem(item._id)}>
                  <div className="history-item-text">{item.text}</div>
                  <div className="history-item-meta">
                    {item.versions?.length || 1} version{item.versions?.length !== 1 ? 's' : ''} • {new Date(item.createdAt).toLocaleDateString()}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <main className="content">
          <div className="output-panel" ref={outputPanelRef} onScroll={handleScroll}>
            {!currentQuestion && !answer ? (
              <div className="output-placeholder">Type a question below or click "Capture Background Question" to begin.</div>
            ) : (
              <>
                {currentQuestion && (
                  <div className="output-question">
                    {activeMode === 'improvise' ? '✨ Improvising: ' : (activeMode === 'example' ? '💡 Example: ' : 'Q: ')}
                    {currentQuestion}
                  </div>
                )}
                <div className="output-answer">
                  {isGenerating && !answer ? (
                    <div className="ai-loader">
                      <div className="ai-loader-dots"><span></span><span></span><span></span></div> 
                      Thinking...
                    </div>
                  ) : (
                    answer
                  )}
                </div>
              </>
            )}
          </div>

          {versions.length > 1 && (
            <div className="version-switcher">
              <button className="version-btn" onClick={handlePrevVersion} disabled={activeVersionIndex <= 0}>
                <i className="fa-solid fa-chevron-left"></i> Prev
              </button>
              <span className="version-info">
                Version {activeVersionIndex + 1} of {versions.length} ({versions[activeVersionIndex]?.type})
              </span>
              <button className="version-btn" onClick={handleNextVersion} disabled={activeVersionIndex >= versions.length - 1}>
                Next <i className="fa-solid fa-chevron-right"></i>
              </button>
            </div>
          )}

          <div className="controls-row">
            <button className="btn btn-capture" onClick={handleCapture} disabled={isGenerating || isCapturing}>
              {isCapturing ? '📥 Capturing...' : '📥 Capture Background Question'}
            </button>
            <button className="btn btn-clear" onClick={handleClear}>Clear</button>
          </div>

          <div className="controls-row" style={{ marginTop: '-2px' }}>
            <button className="btn btn-improvise" onClick={handleImprovise} disabled={isGenerating || !currentQuestion}>
              ✨ Improvise
            </button>
            <button className="btn btn-example" onClick={handleExample} disabled={isGenerating || !currentQuestion}>
              💡 Example
            </button>
          </div>
        </main>
      )}

      <footer className="footer">
        <form onSubmit={handleManualSend} style={{ display: 'flex', width: '100%', gap: '8px' }}>
          <input
            type="text"
            className="input-box"
            placeholder="Type custom question here..."
            value={customQuestion}
            onChange={(e) => setCustomQuestion(e.target.value)}
          />
          <button className="btn btn-send" type="submit" disabled={isGenerating}>Ask AI</button>
        </form>
      </footer>
    </div>
  );
}

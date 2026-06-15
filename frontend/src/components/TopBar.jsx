import React, { useState, useEffect } from 'react';

const ipcRenderer = window.require ? window.require('electron').ipcRenderer : null;

export default function TopBar() {
  const [currentQuestion, setCurrentQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [timerText, setTimerText] = useState('00:00:00');
  const [panelExpanded, setPanelExpanded] = useState(false);
  const [captureMode, setCaptureMode] = useState('normal');
  const [isAnalyseScreen, setIsAnalyseScreen] = useState(false);

  const handleMinimize = () => ipcRenderer?.send('window-minimize');
  const handleExit = () => ipcRenderer?.send('window-close');

  const toggleListening = () => {
    if (ipcRenderer) ipcRenderer.send('topbar-toggle-listening');
  };

  const handleClear = () => {
    setCurrentQuestion('');
    setAnswer('');
    setIsGenerating(false);
    setIsAnalyseScreen(false);
    collapsePanel();
  };

  const collapsePanel = () => {
    setPanelExpanded(false);
    if (ipcRenderer) ipcRenderer.send('topbar-resize-request', 'topbar-idle');
  };

  const expandPanel = () => {
    setPanelExpanded(true);
    if (ipcRenderer) ipcRenderer.send('topbar-resize-request', 'topbar-active');
  };

  const handleCapture = () => {
    if (isGenerating) return;
    setIsGenerating(true);
    setIsAnalyseScreen(false);
    setCaptureMode('normal');
    if (ipcRenderer) ipcRenderer.send('topbar-capture-request', 'normal');
  };

  const handleAnalyse = () => {
    if (isGenerating) return;
    setIsGenerating(true);
    setIsAnalyseScreen(true);
    setCaptureMode('improvise');
    if (ipcRenderer) ipcRenderer.send('topbar-capture-request', 'improvise');
  };

  const handleAction = (mode) => {
    if (!currentQuestion || isGenerating) return;
    setIsGenerating(true);
    setAnswer('');
    if (ipcRenderer) {
      ipcRenderer.send('topbar-generate-answer', currentQuestion, mode);
    }
  };

  // Wire IPC listeners
  useEffect(() => {
    if (!ipcRenderer) return;

    const onCapturedQuestion = (_, questionText) => {
      if (questionText && questionText.trim()) {
        setCurrentQuestion(questionText.trim());
        setAnswer(''); // Loader triggers
        expandPanel();
        if (ipcRenderer) ipcRenderer.send('topbar-generate-answer', questionText.trim(), captureMode);
      } else {
        setIsGenerating(false);
        setCurrentQuestion('No active question found.');
        setAnswer('Please make sure there is visible text or a question on the background screen.');
        expandPanel();
      }
    };

    const onTopbarChunk = (_, data) => {
      if (data.isStreaming) {
        setAnswer(data.answer);
      } else {
        setIsGenerating(false);
        if (data.answer) {
          setAnswer(data.answer);
        }
      }
    };

    const onDoCapture = (_, mode) => {
      setCaptureMode(mode || 'normal');
    };

    const onCaptureStarted = () => {
      setIsListening(true);
    };

    const onCaptureStopped = () => {
      setIsListening(false);
    };

    const onAiAnswerStart = (_, data) => {
      setCurrentQuestion(data.question);
      setAnswer('');
      expandPanel();
    };

    const onAiAnswer = (_, data) => {
      if (data.panel === 'a') {
        if (data.isStreaming) {
          setAnswer(data.answer);
        } else {
          setIsGenerating(false);
          if (data.answer) {
            setAnswer(data.answer);
          }
        }
      }
    };

    const onTimerUpdate = (_, val) => {
      setTimerText(val || '00:00:00');
    };

    ipcRenderer.on('captured-question', onCapturedQuestion);
    ipcRenderer.on('topbar-answer-chunk', onTopbarChunk);
    ipcRenderer.on('do-capture', onDoCapture);
    ipcRenderer.on('capture-started', onCaptureStarted);
    ipcRenderer.on('capture-stopped', onCaptureStopped);
    ipcRenderer.on('ai-answer-start', onAiAnswerStart);
    ipcRenderer.on('ai-answer', onAiAnswer);
    ipcRenderer.on('topbar-timer-update', onTimerUpdate);

    return () => {
      ipcRenderer.removeListener('captured-question', onCapturedQuestion);
      ipcRenderer.removeListener('topbar-answer-chunk', onTopbarChunk);
      ipcRenderer.removeListener('do-capture', onDoCapture);
      ipcRenderer.removeListener('capture-started', onCaptureStarted);
      ipcRenderer.removeListener('capture-stopped', onCaptureStopped);
      ipcRenderer.removeListener('ai-answer-start', onAiAnswerStart);
      ipcRenderer.removeListener('ai-answer', onAiAnswer);
      ipcRenderer.removeListener('topbar-timer-update', onTimerUpdate);
    };
  }, [captureMode]);

  return (
    <div className="topbar-window-root">
      {/* Horizontal Strip */}
      <div className="topbar-strip">
        <div className="brand-section">
          <span className="brand-name">Interview Bot</span>
          <button className="btn-hide" onClick={handleMinimize}>Hide</button>
        </div>

        <div className="actions-section">
          <button className="action-btn" onClick={handleCapture} disabled={isGenerating}>
            Answer Question
          </button>
          <button className="action-btn" onClick={handleAnalyse} disabled={isGenerating}>
            Analyse Screen
          </button>
        </div>

        <div className="status-section">
          <div className="listening-status">
            <div className={`status-dot ${isListening ? 'active' : ''}`}></div>
            <span>{isListening ? 'Listening' : 'Stopped'}</span>
          </div>
          <span className="timer-val">{timerText}</span>
          <button className="btn-listener-toggle" onClick={toggleListening}>
            {isListening ? 'Stop Listening' : 'Start Listening'}
          </button>
          <button className="btn-exit" onClick={handleExit}>Exit</button>
          <button className="btn-clear" onClick={handleClear}>Clear</button>
        </div>
      </div>

      {/* Expanded drop down panel */}
      {panelExpanded && (
        <div className="answer-panel">
          <button className="panel-close-btn" onClick={collapsePanel}>×</button>
          
          <div className="label-header">💬 Summarized question:</div>
          <div className="question-content">{currentQuestion || 'Waiting for question...'}</div>
          
          <div className="label-header" style={{ marginTop: '4px' }}>⭐ Answer:</div>
          <div className="answer-content">
            {isGenerating && !answer ? (
              <div className="ai-loader">
                <div className="ai-loader-dots"><span></span><span></span><span></span></div> 
                Thinking...
              </div>
            ) : (
              answer || 'Waiting for answer...'
            )}
          </div>

          {isAnalyseScreen && answer && !isGenerating && (
            <div className="topbar-analysis-actions">
              <button 
                className="btn btn-improvise" 
                onClick={() => handleAction('improvise')}
                disabled={isGenerating}
                type="button"
              >
                ✨ Improvise
              </button>
              <button 
                className="btn btn-example" 
                onClick={() => handleAction('example')}
                disabled={isGenerating}
                type="button"
              >
                💡 Example
              </button>
              <button 
                className="btn btn-clear-analysis" 
                onClick={handleClear}
                disabled={isGenerating}
                type="button"
              >
                🗑️ Clear
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

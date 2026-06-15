import React, { useState, useEffect, useRef } from 'react';

const ipcRenderer = window.require ? window.require('electron').ipcRenderer : null;

export default function Teleprompter() {
  const [currentQuestion, setCurrentQuestion] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [customQuestion, setCustomQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [activeMode, setActiveMode] = useState('normal'); // 'normal', 'improvise', 'example'
  const outputPanelRef = useRef(null);
  const isAtBottomRef = useRef(false);

  const logRenderer = (msg) => {
    ipcRenderer?.send('log-renderer-error', {
      message: `[teleprompter-renderer] ${msg}`,
      stack: '',
      details: { isGenerating, currentQuestion }
    });
  };

  const handleScroll = (e) => {
    const el = e.target;
    const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 25;
    isAtBottomRef.current = isAtBottom;
  };

  const handleMinimize = () => ipcRenderer?.send('window-minimize');
  const handleClose = () => ipcRenderer?.send('window-close');

  const updateButtonStates = () => {
    // Buttons are disabled/enabled based on isGenerating and presence of currentQuestion
  };

  const handleClear = () => {
    setCurrentQuestion('');
    setAnswer('');
    setIsGenerating(false);
  };

  const startAnswerGeneration = (qText, mode = 'normal') => {
    logRenderer(`startAnswerGeneration called. qText="${qText}", mode="${mode}", isGenerating=${isGenerating}`);
    if (!qText || !qText.trim() || isGenerating) return;
    setIsGenerating(true);
    setCurrentQuestion(qText.trim());
    setActiveMode(mode);
    setAnswer(''); // Show loading initially
    isAtBottomRef.current = false;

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

  // Wire IPC listeners
  useEffect(() => {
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
      } else {
        setIsGenerating(false);
        if (data.answer) {
          setAnswer(data.answer);
        }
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
      }
    };

    const onAiAnswer = (_, data) => {
      logRenderer(`onAiAnswer event received: panel=${data.panel}, isStreaming=${data.isStreaming}`);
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
  }, [isGenerating, currentQuestion]);

  // Auto-scroll output panel to bottom when answer changes
  useEffect(() => {
    if (outputPanelRef.current && isAtBottomRef.current) {
      outputPanelRef.current.scrollTop = outputPanelRef.current.scrollHeight;
    }
  }, [answer, currentQuestion]);

  return (
    <div className="teleprompter-window-root">
      <header className="header">
        <div className="header-title">✧ Teleprompter &amp; Notepad</div>
        <div className="window-controls">
          <button className="win-btn" onClick={handleMinimize} title="Minimize">—</button>
          <button className="win-btn win-btn-close" onClick={handleClose} title="Close">×</button>
        </div>
      </header>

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

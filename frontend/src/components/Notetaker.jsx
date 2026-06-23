import React, { useState, useEffect, useRef } from 'react';

const ipcRenderer = window.require ? window.require('electron').ipcRenderer : null;
const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/$/, '');

const languageOptions = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'hi', name: 'Hindi' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ru', name: 'Russian' },
  { code: 'tr', name: 'Turkish' },
  { code: 'nl', name: 'Dutch' },
  { code: 'ar', name: 'Arabic' },
];

export default function Notetaker({ token, user, onLogout, onBackToLanding, onGoToPanel, onGoToJobRadar, showToast }) {
  const [activeTab, setActiveTab] = useState('record'); // 'record' or 'past'
  const [rightTab, setRightTab] = useState('live'); // 'live', 'notes', or 'feedback'
  const [isRecording, setIsRecording] = useState(false);
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [interviewTitle, setInterviewTitle] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [chatMessages, setChatMessages] = useState([
    { sender: 'ai', text: 'Hi! I am your AI Interview Copilot. Start recording or type a question here to get real-time advice during your interview.' }
  ]);

  const [spokenLang, setSpokenLang] = useState('');
  const [targetLang, setTargetLang] = useState('');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [generatedNotes, setGeneratedNotes] = useState('');
  const [generatedAiNotes, setGeneratedAiNotes] = useState('');
  const [generatedFeedback, setGeneratedFeedback] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [displayedNotesLang, setDisplayedNotesLang] = useState('');
  const [pastSessions, setPastSessions] = useState([]);

  const isProcessingActiveRef = useRef(false);
  const timerRef = useRef(null);
  const chatContainerRef = useRef(null);

  const audioChunkQueueRef = useRef([]);
  const audioFlushScheduledRef = useRef(false);
  const audioContextRef = useRef(null);
  const streamRef = useRef(null);
  const processorRef = useRef(null);
  const sourceRef = useRef(null);
  const accumulatedTranscriptRef = useRef('');

  const isThinking =
    chatMessages.length > 0 &&
    chatMessages[chatMessages.length - 1].text === 'Thinking...';

  // Sync state values inside refs to be read in event listeners reliably
  const spokenLangRef = useRef('');
  const targetLangRef = useRef('');
  useEffect(() => {
    spokenLangRef.current = spokenLang;
    targetLangRef.current = targetLang;
  }, [spokenLang, targetLang]);

  // Synchronous dropdown change handlers to preserve user-gesture
  const handleSpokenLangChange = (val) => {
    setSpokenLang(val);
  };

  const handleTargetLangChange = (val) => {
    setTargetLang(val);
  };

  // Timer effect when recording
  useEffect(() => {
    if (isRecording) {
      timerRef.current = setInterval(() => {
        setTimerSeconds((prev) => prev + 1);
      }, 1000);
    } else {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isRecording]);

  // Scroll to bottom of chat when new message is added
  useEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [chatMessages]);

  const formatTimer = (totalSeconds) => {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  };

  const startRecordingWithLangs = (sp, tg) => {
    if (isRecording) return;
    setIsRecording(true);
    setTimerSeconds(0);
    setLiveTranscript('');
    setGeneratedNotes('');
    setGeneratedAiNotes('');
    setDisplayedNotesLang('');
    setGeneratedFeedback('');
    accumulatedTranscriptRef.current = '';
    setChatMessages([
      { sender: 'ai', text: `Started recording: "${interviewTitle.trim() || 'default'}". I am transcribing in ${languageOptions.find(l => l.code === sp)?.name}...` }
    ]);

    if (ipcRenderer) {
      ipcRenderer.send('interview-session-meta', { tech: interviewTitle.trim() || 'default' });
    }

    startAudioCapture(sp, tg);
  };

  const handleStartStopRecording = () => {
    if (isRecording) {
      setIsRecording(false);
      stopAudioCapture();
    } else {
      if (!spokenLang || !targetLang) {
        showToast('Please select both Spoken Language and Target Notes Language first.');
        return;
      }
      setIsRecording(true);
      setTimerSeconds(0);
      setLiveTranscript('');
      setGeneratedNotes('');
      setGeneratedAiNotes('');
      setDisplayedNotesLang('');
      setGeneratedFeedback('');
      accumulatedTranscriptRef.current = '';
      setChatMessages([
        { sender: 'ai', text: `Started recording: "${interviewTitle.trim() || 'default'}". I am transcribing in ${languageOptions.find(l => l.code === spokenLang)?.name}...` }
      ]);
      
      if (ipcRenderer) {
        ipcRenderer.send('interview-session-meta', { tech: interviewTitle.trim() || 'default' });
      }

      startAudioCapture(spokenLang, targetLang);
    }
  };

  // Audio helpers
  const float32ToInt16 = (float32) => {
    const int16 = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return int16.buffer;
  };

  // const startAudioCapture = async (spLang, tgLang) => {
  //   try {
  //     // Safe environment checks to prevent crashes if APIs are missing
  //     const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  //     if (!AudioContextClass) {
  //       throw new Error('AudioContext is not supported by your browser/client.');
  //     }
  //     if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
  //       throw new Error('Microphone access APIs are not supported or not allowed in this environment.');
  //     }

  //     // 1. Instantiate AudioContext SYNCHRONOUSLY to associate it with user-gesture
  //     const audioCtx = new AudioContextClass();
  //     audioContextRef.current = audioCtx;

  //     const constraints = {
  //       audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  //     };

  //     // 2. Request stream (runs asynchronously, but context was already initialized securely)
  //     let stream;
  //     try {
  //       stream = await navigator.mediaDevices.getUserMedia(constraints);
  //     } catch (errConstraints) {
  //       console.warn('[notetaker] getUserMedia with constraints failed, trying generic fallback:', errConstraints);
  //       try {
  //         stream = await navigator.mediaDevices.getUserMedia({ audio: {} });
  //       } catch (errFallback) {
  //         throw new Error('No microphone found or access denied.');
  //       }
  //     }
  //     streamRef.current = stream;

  //     const track = stream.getAudioTracks()[0];
  //     if (!track) {
  //       throw new Error('Microphone track missing.');
  //     }

  //     if (audioCtx.state === 'suspended') {
  //       await audioCtx.resume();
  //     }
  //     const rate = audioCtx.sampleRate;

  //     const source = audioCtx.createMediaStreamSource(stream);
  //     sourceRef.current = source;

  //     const BUFFER_SIZE = 4096;
  //     const processor = audioCtx.createScriptProcessor(BUFFER_SIZE, 1, 1);
  //     processorRef.current = processor;

  //     processor.onaudioprocess = (e) => {
  //       if (!isProcessingActiveRef.current) return;
  //       try {
  //         const inputBuffer = e.inputBuffer;
  //         if (!inputBuffer || inputBuffer.numberOfChannels < 1) return;
  //         const inputData = inputBuffer.getChannelData(0);
  //         if (!inputData || inputData.length === 0) return;

  //         // Copy the data OUT of the audio buffer immediately (it gets reused)
  //         const copy = new Float32Array(inputData.length);
  //         copy.set(inputData);
  //         audioChunkQueueRef.current.push(copy);

  //         // Schedule a flush on the main JS thread — not the audio thread
  //         if (!audioFlushScheduledRef.current) {
  //           audioFlushScheduledRef.current = true;
  //           setTimeout(() => {
  //             audioFlushScheduledRef.current = false;
  //             if (!isProcessingActiveRef.current || !ipcRenderer) return;
  //             const queue = audioChunkQueueRef.current.splice(0);
  //             for (const chunk of queue) {
  //               const int16Buffer = float32ToInt16(chunk);
  //               ipcRenderer.send('audio-chunk', new Uint8Array(int16Buffer));
  //             }
  //           }, 0);
  //         }
  //       } catch (err) {
  //         console.error('[onaudioprocess] Audio chunk processing failed:', err);
  //         isProcessingActiveRef.current = false;
  //       }
  //     };

  //     // After source.connect(processor) etc., activate the guard:
  //     isProcessingActiveRef.current = true;

  //     const gain = audioCtx.createGain();
  //     gain.gain.value = 0;

  //     source.connect(processor);
  //     processor.connect(gain);
  //     gain.connect(audioCtx.destination);

  //     const spName = languageOptions.find(l => l.code === spLang)?.name || spLang;
  //     const tgName = languageOptions.find(l => l.code === tgLang)?.name || tgLang;
  //     if (ipcRenderer) {
  //       ipcRenderer.send('capture-started', rate, 'notetaker', spLang, tgLang, spName, tgName);
  //     }
  //   } catch (err) {
  //     console.error('[notetaker] microphone capture failed:', err);
  //     showToast('Microphone access error: ' + err.message);
  //     setIsRecording(false);
  //   }
  // };

  const startAudioCapture = async (spLang, tgLang) => {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error('AudioContext not supported.');
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Microphone APIs not available.');

      const audioCtx = new AudioContextClass();
      audioContextRef.current = audioCtx;

      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
          throw new Error('No microphone found or access denied.');
        }
      }
      streamRef.current = stream;

      if (!stream.getAudioTracks()[0]) throw new Error('Microphone track missing.');
      if (audioCtx.state === 'suspended') await audioCtx.resume();

      // Load the AudioWorklet
      await audioCtx.audioWorklet.addModule('/audio-processor.js');

      const source = audioCtx.createMediaStreamSource(stream);
      sourceRef.current = source;

      const workletNode = new AudioWorkletNode(audioCtx, 'audio-processor');
      processorRef.current = workletNode;

      isProcessingActiveRef.current = true;

      workletNode.port.onmessage = (e) => {
        if (!isProcessingActiveRef.current || !ipcRenderer) return;
        try {
          const float32 = e.data;
          const int16Buffer = float32ToInt16(float32);
          ipcRenderer.send('audio-chunk', new Uint8Array(int16Buffer));
        } catch (err) {
          console.error('[worklet] chunk processing failed:', err);
        }
      };

      source.connect(workletNode);
      // No need to connect to destination — worklet runs headlessly

      const spName = languageOptions.find(l => l.code === spLang)?.name || spLang;
      const tgName = languageOptions.find(l => l.code === tgLang)?.name || tgLang;
      if (ipcRenderer) {
        ipcRenderer.send('capture-started', audioCtx.sampleRate, 'notetaker', spLang, tgLang, spName, tgName);
      }
    } catch (err) {
      console.error('[notetaker] microphone capture failed:', err);
      showToast('Microphone access error: ' + err.message);
      setIsRecording(false);
    }
  };

  const stopAudioCapture = async () => {
    isProcessingActiveRef.current = false;
    audioChunkQueueRef.current = [];
    audioFlushScheduledRef.current = false;

    if (processorRef.current) {
      try {
        processorRef.current.port.onmessage = null;
        processorRef.current.port.close();
        processorRef.current.disconnect();
      } catch (_) { }
      processorRef.current = null;
    }
    if (sourceRef.current) {
      try { sourceRef.current.disconnect(); } catch (_) { }
      sourceRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => { });
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (ipcRenderer) ipcRenderer.send('capture-stopped');

    const finalTranscript = accumulatedTranscriptRef.current;
    if (!finalTranscript.trim()) {
      setChatMessages(prev => [
        ...prev,
        { sender: 'ai', text: 'Recording stopped. No speech was detected, so notes could not be generated.' }
      ]);
      return;
    }

    setRightTab('notes');
    setIsGenerating(true);
    setChatMessages(prev => [
      ...prev,
      { sender: 'ai', text: `Recording stopped. AI is writing notes in ${languageOptions.find(l => l.code === targetLangRef.current)?.name}...` }
    ]);

    try {
      const spName = languageOptions.find(l => l.code === spokenLangRef.current)?.name || spokenLangRef.current;
      const tgName = languageOptions.find(l => l.code === targetLangRef.current)?.name || targetLangRef.current;

      if (ipcRenderer) {
        const [notesRes, aiNotesRes] = await Promise.all([
          ipcRenderer.invoke('generate-notes', {
            transcript: finalTranscript,
            spokenLanguage: spName,
            targetLanguage: tgName
          }),
          ipcRenderer.invoke('generate-ai-notes', {
            transcript: finalTranscript,
            spokenLanguage: spName,
            targetLanguage: tgName
          })
        ]);

        if (notesRes.ok) {
          setGeneratedNotes(notesRes.notes);
          setDisplayedNotesLang(tgName);
        } else {
          setGeneratedNotes('Failed to generate notes: ' + notesRes.error);
        }

        if (aiNotesRes.ok) {
          setGeneratedAiNotes(aiNotesRes.notes);
        } else {
          setGeneratedAiNotes('Failed to generate AI notes: ' + aiNotesRes.error);
        }
      }
    } catch (err) {
      console.error('Error generating notes:', err);
      setGeneratedNotes('Error calling AI note generation service.');
      setGeneratedAiNotes('Error calling AI note generation service.');
    } finally {
      setIsGenerating(false);
    }
  };

  // const stopAudioCapture = async () => {
  //   isProcessingActiveRef.current = false;
  //   audioChunkQueueRef.current = [];      // <-- add this line
  //   audioFlushScheduledRef.current = false;
  //   if (processorRef.current) {
  //     try { processorRef.current.disconnect(); } catch (_) { }
  //     processorRef.current.onaudioprocess = null;
  //     processorRef.current = null;
  //   }
  //   if (sourceRef.current) {
  //     try { sourceRef.current.disconnect(); } catch (_) { }
  //     sourceRef.current = null;
  //   }
  //   if (audioContextRef.current) {
  //     audioContextRef.current.close().catch(() => { });
  //     audioContextRef.current = null;
  //   }
  //   if (streamRef.current) {
  //     streamRef.current.getTracks().forEach(t => t.stop());
  //     streamRef.current = null;
  //   }
  //   if (ipcRenderer) {
  //     ipcRenderer.send('capture-stopped');
  //   }

  //   const finalTranscript = accumulatedTranscriptRef.current;
  //   if (!finalTranscript.trim()) {
  //     setChatMessages(prev => [
  //       ...prev,
  //       { sender: 'ai', text: 'Recording stopped. No speech was detected, so notes could not be generated.' }
  //     ]);
  //     return;
  //   }

  //   setRightTab('notes');
  //   setIsGenerating(true);
  //   setChatMessages(prev => [
  //     ...prev,
  //     { sender: 'ai', text: `Recording stopped. AI is writing notes in ${languageOptions.find(l => l.code === targetLangRef.current)?.name}...` }
  //   ]);

  //   try {
  //     const spName = languageOptions.find(l => l.code === spokenLangRef.current)?.name || spokenLangRef.current;
  //     const tgName = languageOptions.find(l => l.code === targetLangRef.current)?.name || targetLangRef.current;

  //     if (ipcRenderer) {
  //       const [notesRes, aiNotesRes] = await Promise.all([
  //         ipcRenderer.invoke('generate-notes', {
  //           transcript: finalTranscript,
  //           spokenLanguage: spName,
  //           targetLanguage: tgName
  //         }),
  //         ipcRenderer.invoke('generate-ai-notes', {
  //           transcript: finalTranscript,
  //           spokenLanguage: spName,
  //           targetLanguage: tgName
  //         })
  //       ]);

  //       if (notesRes.ok) {
  //         setGeneratedNotes(notesRes.notes);
  //         setDisplayedNotesLang(tgName);
  //       } else {
  //         setGeneratedNotes('Failed to generate notes: ' + notesRes.error);
  //       }

  //       if (aiNotesRes.ok) {
  //         setGeneratedAiNotes(aiNotesRes.notes);
  //       } else {
  //         setGeneratedAiNotes('Failed to generate AI notes: ' + aiNotesRes.error);
  //       }
  //     }
  //   } catch (err) {
  //     console.error('Error generating notes:', err);
  //     setGeneratedNotes('Error calling AI note generation service.');
  //     setGeneratedAiNotes('Error calling AI note generation service.');
  //   } finally {
  //     setIsGenerating(false);
  //   }
  // };

  // Listen for transcriptions from Electron
  useEffect(() => {
    if (!ipcRenderer) return;

    const onTranscript = (_, { source, text, isFinal }) => {
      if (text && text.trim()) {
        if (isFinal) {
          const cleanText = text.trim();
          setLiveTranscript(prev => {
            const sep = prev ? ' ' : '';
            return prev + sep + cleanText;
          });
          accumulatedTranscriptRef.current += (accumulatedTranscriptRef.current ? ' ' : '') + cleanText;
          
          setChatMessages(prev => {
            if (prev.length > 0 && prev[prev.length - 1].sender === 'user') {
              const lastMsg = prev[prev.length - 1];
              const updatedLast = {
                ...lastMsg,
                text: lastMsg.text + (lastMsg.text ? ' ' : '') + cleanText
              };
              return [...prev.slice(0, -1), updatedLast];
            } else {
              return [
                ...prev,
                { sender: 'user', text: cleanText }
              ];
            }
          });
        }
      }
    };

    const onCaptureStarted = () => {
      console.log('[notetaker] Capture started successfully in main process');
    };

    const onCaptureStopped = () => {
      console.log('[notetaker] Capture stopped successfully in main process');
    };

    const onCaptureError = (_, msg) => {
      console.error('[notetaker] Main process capture error:', msg);
      showToast('Recording error: ' + (msg || 'Connection failed'));
      setIsRecording(false);
    };

    ipcRenderer.on('transcript', onTranscript);
    ipcRenderer.on('capture-started', onCaptureStarted);
    ipcRenderer.on('capture-stopped', onCaptureStopped);
    ipcRenderer.on('capture-error', onCaptureError);

    return () => {
      ipcRenderer.removeListener('transcript', onTranscript);
      ipcRenderer.removeListener('capture-started', onCaptureStarted);
      ipcRenderer.removeListener('capture-stopped', onCaptureStopped);
      ipcRenderer.removeListener('capture-error', onCaptureError);
    };
  }, []);

  const handleSendChat = async (e) => {
    e.preventDefault();
    if (!chatInput.trim()) return;

    const userMsg = chatInput.trim();
    setChatInput('');
    setChatMessages(prev => [...prev, { sender: 'user', text: userMsg }]);
    setChatMessages(prev => [...prev, { sender: 'ai', text: 'Thinking...' }]);

    try {
      if (ipcRenderer) {
        const res = await ipcRenderer.invoke('notetaker-chat-ask', { question: userMsg });
        if (res.ok) {
          setChatMessages(prev => {
            const filtered = prev.filter(msg => msg.text !== 'Thinking...');
            return [...filtered, { sender: 'ai', text: res.answer }];
          });
        } else {
          setChatMessages(prev => {
            const filtered = prev.filter(msg => msg.text !== 'Thinking...');
            return [...filtered, { sender: 'ai', text: 'Error generating response: ' + res.error }];
          });
        }
      } else {
        setChatMessages(prev => {
          const filtered = prev.filter(msg => msg.text !== 'Thinking...');
          return [...filtered, { sender: 'ai', text: 'AI advice is only available when running inside the desktop app.' }];
        });
      }
    } catch (err) {
      console.error('Chat error:', err);
      setChatMessages(prev => {
        const filtered = prev.filter(msg => msg.text !== 'Thinking...');
        return [...filtered, { sender: 'ai', text: 'Failed to communicate with AI service.' }];
      });
    }
  };

  const fetchPastSessions = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/interview-panel-sessions`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error('Failed to load sessions');
      const data = await res.json();
      if (data && Array.isArray(data.sessions)) {
        setPastSessions(data.sessions);
      }
    } catch (err) {
      console.error('Error fetching past sessions:', err);
    }
  };

  const handleSelectPastSession = (sessId) => {
    const found = pastSessions.find(s => (s.id === sessId || s._id === sessId));
    if (found) {
      const notesText = found.payload?.notes || found.payload?.generatedNotes || 'No notes saved for this session.';
      const aiNotesText = found.payload?.aiNotes || 'No AI notes saved for this session.';
      setGeneratedNotes(notesText);
      setGeneratedAiNotes(aiNotesText);
      setDisplayedNotesLang(found.payload?.targetLanguage || '');
      setRightTab('notes');
      showToast(`Loaded notes for "${found.title || 'default'}"`);
    }
  };

  useEffect(() => {
    if (activeTab === 'past') {
      fetchPastSessions();
    }
  }, [activeTab]);

  const pastSessionsMock = [
    { id: 1, title: 'Google Technical Program Manager Practice', date: '2026-06-10', duration: '12:40' },
    { id: 2, title: 'Meta Front-End Engineer Mock', date: '2026-06-08', duration: '25:15' },
    { id: 3, title: 'Amazon System Design Session', date: '2026-06-05', duration: '40:02' }
  ];

  const displaySessions = pastSessions.map(sess => {
    const formattedDuration = sess.durationSeconds
      ? `${Math.floor(sess.durationSeconds / 60)}:${String(sess.durationSeconds % 60).padStart(2, '0')}`
      : '00:00';
    
    let formattedDate = sess.date || '';
    if (!formattedDate && sess.createdAt) {
      try {
        formattedDate = new Date(sess.createdAt).toLocaleDateString();
      } catch (_) {}
    }
    if (!formattedDate) {
      formattedDate = new Date().toLocaleDateString();
    }

    return {
      id: sess.id || sess._id,
      title: sess.title || 'Untitled Session',
      date: formattedDate,
      duration: formattedDuration
    };
  });

  return (
    <div className="interview-panel-root notetaker-root">
      {/* 1. Main Green Header (Same Nav Bar) */}
      <header className="setup-navbar">
        <div className="setup-navbar-left" onClick={onBackToLanding} style={{ cursor: 'pointer' }}>
          <div className="setup-navbar-logo"><i className="fa-solid fa-brain"></i></div>
          <div className="setup-navbar-title">My Interview Copilot</div>
        </div>

        <nav className="setup-navbar-tabs">
          <button onClick={onBackToLanding} className="setup-tab-item" type="button">
            <i className="fa-solid fa-house"></i> Home
          </button>
          <button onClick={() => showToast('Dashboard feature is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-chart-line"></i> Dashboard
          </button>
          <button onClick={() => showToast('Mock Interview feature is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-video"></i> Mock Interview
          </button>
          <button onClick={() => showToast('Meetings scheduler is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-calendar-days"></i> Meetings
          </button>
          <button onClick={() => showToast('History log is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-clock-rotate-left"></i> History
          </button>
          <button onClick={() => showToast('Reminders scheduling feature is coming soon!')} className="setup-tab-item" type="button">
            <i className="fa-solid fa-bell"></i> Reminders
          </button>
        </nav>

        <div className="setup-navbar-right">
          <button onClick={onGoToPanel} className="setup-action-btn btn-copilot" type="button">
            <i className="fa-solid fa-rocket"></i> AI Copilot
          </button>
          <button onClick={(e) => e.preventDefault()} className="setup-action-btn btn-notetaker active" type="button">
            <i className="fa-solid fa-microphone"></i> Notetaker
          </button>
          <button onClick={(e) => { e.preventDefault(); if (onGoToJobRadar) onGoToJobRadar(); }} className="setup-action-btn btn-radar" type="button">
            <i className="fa-solid fa-briefcase"></i> Job Radar
          </button>
          <div className="setup-lang-picker">
            <i className="fa-solid fa-globe"></i> US EN
          </div>
          <button onClick={onLogout} className="setup-logout-btn" type="button">
            <i className="fa-solid fa-arrow-right-from-bracket"></i> Logout
          </button>
        </div>
      </header>

      {/* 3. Main Two-Column Grid */}
      <main className="notetaker-grid">
        {/* Left Column Card */}
        <section className="notetaker-card notetaker-left-card">
          <div className="notetaker-card-header">
            <div className="notetaker-card-icon bg-green">
              <i className="fa-solid fa-microphone"></i>
            </div>
            <div className="notetaker-card-title-group">
              <h2 className="notetaker-card-title">AI Interview Notetaker</h2>
              <p className="notetaker-card-subtitle">Capture questions, answers &amp; feedback automatically</p>
            </div>
          </div>

          {/* Toggle pill buttons */}
          <div className="notetaker-pill-tabs">
            <button
              className={`notetaker-pill-btn ${activeTab === 'record' ? 'active' : ''}`}
              onClick={() => setActiveTab('record')}
              type="button"
            >
              <i className="fa-solid fa-microphone"></i> Record Interview
            </button>
            <button
              className={`notetaker-pill-btn ${activeTab === 'past' ? 'active' : ''}`}
              onClick={() => setActiveTab('past')}
              type="button"
            >
              <i className="fa-solid fa-clock-rotate-left"></i> Past Sessions
            </button>
          </div>

          {activeTab === 'record' ? (
            <div className="notetaker-record-form">
              <div className="notetaker-form-group">
                <label className="notetaker-label">Notes Name</label>
                <input
                  type="text"
                  className="notetaker-input"
                  placeholder="e.g., My Meeting Notes"
                  value={interviewTitle}
                  onChange={(e) => setInterviewTitle(e.target.value)}
                  disabled={isRecording}
                />
              </div>

              {/* TWO DROPDOWNS: Styled to match the theme perfectly */}
              <div className="notetaker-form-row" style={{ display: 'flex', gap: '16px', marginBottom: '16px' }}>
                <div className="notetaker-form-group" style={{ flex: 1, marginBottom: 0 }}>
                  <label className="notetaker-label">Spoken Language</label>
                  <select
                    className="notetaker-select"
                    value={spokenLang}
                    onChange={(e) => handleSpokenLangChange(e.target.value)}
                    disabled={isRecording}
                  >
                    <option value="">-- Spoken Language --</option>
                    {languageOptions.map(lang => (
                      <option key={lang.code} value={lang.code}>{lang.name}</option>
                    ))}
                  </select>
                </div>

                <div className="notetaker-form-group" style={{ flex: 1, marginBottom: 0 }}>
                  <label className="notetaker-label">Target Notes Language</label>
                  <select
                    className="notetaker-select"
                    value={targetLang}
                    onChange={(e) => handleTargetLangChange(e.target.value)}
                    disabled={isRecording}
                  >
                    <option value="">-- Notes Language --</option>
                    {languageOptions.map(lang => (
                      <option key={lang.code} value={lang.code}>{lang.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Timer display */}
              <div className="notetaker-timer-wrapper">
                <div className="notetaker-timer-circle">
                  <span className="notetaker-timer-val">{formatTimer(timerSeconds)}</span>
                </div>
              </div>

              {/* Start recording button */}
              <button
                className={`notetaker-action-record-btn ${isRecording ? 'recording' : ''}`}
                onClick={handleStartStopRecording}
                type="button"
              >
                <i className={`fa-solid ${isRecording ? 'fa-square' : 'fa-microphone'}`}></i>{' '}
                {isRecording ? 'Stop Recording' : 'Start Recording'}
              </button>

              <div className="notetaker-footer-note">
                <i className="fa-solid fa-lock text-gold"></i>
                <span>Audio is processed securely. AI transcribes and analyzes for interview feedback.</span>
              </div>
            </div>
          ) : (
            <div className="notetaker-past-sessions">
              <h3 className="notetaker-section-title">Your Past Sessions</h3>
              {displaySessions?.length > 0 ? displaySessions.map((sess) => (
                <div
                  className="notetaker-past-item"
                  key={sess.id}
                  onClick={() => handleSelectPastSession(sess.id)}
                  style={{ cursor: 'pointer' }}
                >
                  <div className="past-item-left">
                    <h4 className="past-title">{sess.title}</h4>
                    <span className="past-date">{sess.date}</span>
                  </div>
                  <div className="past-item-right">
                    <span className="past-duration"><i className="fa-regular fa-clock"></i> {sess.duration}</span>
                  </div>
                </div>
              )) : <div className="notetaker-empty-state">
                <div className="empty-icon">
                  <i className="fa-regular fa-clock"></i>
                </div>
                <h3>No Past Sessions Yet</h3>
                <p>Once you start recording interviews, your session history will appear here.</p>
              </div>}
            </div>
          )}
        </section>

        {/* Right Column Card */}
        <section className="notetaker-card notetaker-right-card">
          <div className="notetaker-card-header">
            <div className="notetaker-card-icon bg-green-light">
              <i className="fa-solid fa-display"></i>
            </div>
            <div className="notetaker-card-title-group">
              <h2 className="notetaker-card-title">AI Interview Copilot</h2>
              <p className="notetaker-card-subtitle">Real-time feedback &amp; coaching</p>
            </div>
            {/* Header Right Tabs */}
            <div className="notetaker-header-tabs">
              <button
                className={`notetaker-header-tab-btn ${rightTab === 'live' ? 'active' : ''}`}
                onClick={() => setRightTab('live')}
                type="button"
              >
                Live View
              </button>
              <button
                className={`notetaker-header-tab-btn ${rightTab === 'notes' ? 'active' : ''}`}
                onClick={() => setRightTab('notes')}
                type="button"
              >
                My Notes
              </button>
              <button
                className={`notetaker-header-tab-btn ${rightTab === 'ai_notes' ? 'active' : ''}`}
                onClick={() => setRightTab('ai_notes')}
                type="button"
              >
                AI Notes
              </button>
            </div>
          </div>

          <div className="notetaker-card-body">
            {rightTab === 'live' ? (
              <div className="notetaker-live-panel">
                {/* Chat window or ready state */}
                <div className="notetaker-chat-messages" ref={chatContainerRef}>
                  {isRecording || chatMessages.length > 1 ? (
                    chatMessages.map((msg, idx) => (
                      <div className={`notetaker-msg-bubble ${msg.sender}`} key={idx}>
                        <div className="msg-avatar">
                          <i className={`fa-solid ${msg.sender === 'ai' ? 'fa-robot' : 'fa-user'}`}></i>
                        </div>
                        <div className="msg-text">{msg.text}</div>
                      </div>
                    ))
                  ) : (
                    <div className="notetaker-ready-state">
                      <div className="notetaker-ready-icon-box">
                        <i className="fa-solid fa-microphone"></i>
                      </div>
                      <h3 className="notetaker-ready-title">Ready to Record</h3>
                      <p className="notetaker-ready-subtitle">
                        Select languages and start recording your interview. I'll provide real-time transcription and generate translation-aware notes.
                      </p>
                      <div className="notetaker-ready-pills">
                        <span className="ready-pill pill-green-border">
                          <i className="fa-regular fa-comment-dots"></i> Transcribe
                        </span>
                        <span className="ready-pill pill-orange">
                          <i className="fa-regular fa-star"></i> Analyze
                        </span>
                        <span className="ready-pill pill-green-fill">
                          <i className="fa-solid fa-arrow-trend-up"></i> Improve
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Bottom Chat Input Form */}
                <div className="notetaker-chat-input-area">
                  <form onSubmit={handleSendChat} className="notetaker-chat-form">
                    <input
                      type="text"
                      className="notetaker-chat-input"
                      placeholder="Ask the AI copilot for advice..."
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      disabled={isThinking}
                    />
                    <button className="notetaker-chat-send-btn" type="submit">
                      <i className="fa-solid fa-paper-plane"></i>
                    </button>
                  </form>
                  <p className="notetaker-chat-help">Ask for tips, question suggestions, or feedback on your answers</p>
                </div>
              </div>
            ) : rightTab === 'notes' ? (
              <div className="notetaker-feedback-panel" style={{ padding: '20px', overflowY: 'auto', maxHeight: '100%', width: '100%' }}>
                {isGenerating ? (
                  <div className="notetaker-ready-state" style={{ padding: '40px 0' }}>
                    <i className="fa-solid fa-spinner fa-spin" style={{ fontSize: '32px', color: '#4a9eff', marginBottom: '16px' }}></i>
                    <h3 className="notetaker-ready-title">Generating Notes</h3>
                    <p className="notetaker-ready-subtitle">AI is analyzing the speech transcript and writing your notes in {languageOptions.find(l => l.code === targetLang)?.name}...</p>
                  </div>
                ) : generatedNotes ? (
                  <div className="feedback-section" style={{ width: '100%' }}>
                    <h3 className="feedback-sec-title"><i className="fa-solid fa-note-sticky text-green"></i> My Notes {displayedNotesLang ? `(${displayedNotesLang})` : ''}</h3>
                    <div className="notetaker-notes-content" style={{ whiteSpace: 'pre-wrap', color: '#eee', lineHeight: '1.6', fontSize: '14px', background: '#252538', padding: '16px', borderRadius: '8px', border: '1px solid #3b3b52', minHeight: '200px', width: '100%' }}>
                      {generatedNotes}
                    </div>
                  </div>
                ) : (
                  <div className="notetaker-ready-state" style={{ padding: '40px 0' }}>
                    <div className="notetaker-ready-icon-box">
                      <i className="fa-solid fa-note-sticky"></i>
                    </div>
                    <h3 className="notetaker-ready-title">No Notes Yet</h3>
                    <p className="notetaker-ready-subtitle">Complete a recording session to view generated notes in your target language here.</p>
                  </div>
                )}
              </div>
            ) : (
              <div className="notetaker-feedback-panel" style={{ padding: '20px', overflowY: 'auto', maxHeight: '100%', width: '100%' }}>
                {isGenerating ? (
                  <div className="notetaker-ready-state" style={{ padding: '40px 0' }}>
                    <i className="fa-solid fa-spinner fa-spin" style={{ fontSize: '32px', color: '#4a9eff', marginBottom: '16px' }}></i>
                    <h3 className="notetaker-ready-title">Generating AI Notes</h3>
                    <p className="notetaker-ready-subtitle">AI is compiling the structured meeting notes in {languageOptions.find(l => l.code === targetLang)?.name}...</p>
                  </div>
                ) : generatedAiNotes ? (
                  <div className="feedback-section" style={{ width: '100%' }}>
                    <h3 className="feedback-sec-title"><i className="fa-solid fa-robot text-green"></i> AI Generated Notes {displayedNotesLang ? `(${displayedNotesLang})` : ''}</h3>
                    <div className="notetaker-notes-content" style={{ whiteSpace: 'pre-wrap', color: '#eee', lineHeight: '1.6', fontSize: '14px', background: '#252538', padding: '16px', borderRadius: '8px', border: '1px solid #3b3b52', minHeight: '200px', width: '100%' }}>
                      {generatedAiNotes}
                    </div>
                  </div>
                ) : (
                  <div className="notetaker-ready-state" style={{ padding: '40px 0' }}>
                    <div className="notetaker-ready-icon-box">
                      <i className="fa-solid fa-robot"></i>
                    </div>
                    <h3 className="notetaker-ready-title">No AI Notes Yet</h3>
                    <p className="notetaker-ready-subtitle">Complete a recording session to view AI-generated summary notes in your target language here.</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* 4. Footer strip */}
      <footer className="notetaker-footer-strip">
        <span><i className="fa-solid fa-lock"></i> Privacy-first AI</span>
        <span>•</span>
        <span>Personal use only</span>
        <span>•</span>
        <span>You control &amp; delete your data anytime</span>
        <span>•</span>
        <a href="#" onClick={(e) => e.preventDefault()}>Privacy</a>
        <span>•</span>
        <a href="#" onClick={(e) => e.preventDefault()}>Terms</a>
        <span>•</span>
        <a href="#" onClick={(e) => e.preventDefault()}>Support</a>
      </footer>

      {/* Floating help bubble */}
      <div className="notetaker-floating-bubble">
        <i className="fa-solid fa-comment-dots"></i>
      </div>
    </div>
  );
}

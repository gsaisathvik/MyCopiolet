import React, { useState, useEffect, useRef } from 'react';

const ipcRenderer = window.require ? window.require('electron').ipcRenderer : null;
const API_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/$/, '');
const BUFFER_SIZE = 4096;

export default function InterviewPanel({ token, user, onLogout, onBackToLanding, onGoToNotetaker, onGoToJobRadar, showToast }) {
  // Setup Overlay vs Main Panel state
  const [setupComplete, setSetupComplete] = useState(false);
  const [showReadyCard, setShowReadyCard] = useState(false);
  const [selectedTags, setSelectedTags] = useState([]);
  const [setupInputValue, setSetupInputValue] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [setupError, setSetupError] = useState('');

  const searchTimeoutRef = useRef(null);

  // Start Session Confirmation Modal states
  const [showStartSessionModal, setShowStartSessionModal] = useState(false);
  const [enableAnswerSuggestions, setEnableAnswerSuggestions] = useState(true);
  const [enableNotetaker, setEnableNotetaker] = useState(true);
  const [hasConsent, setHasConsent] = useState(false);

  // Audio Context & Capture Graph
  const [isListening, setIsListening] = useState(false);
  const [hasRecorded, setHasRecorded] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [sessionTimer, setSessionTimer] = useState('00:00:00');
  const [qsCount, setQsCount] = useState(0);
  const [answersCount, setAnswersCount] = useState(0);

  // Tab View
  const [activeTab, setActiveTab] = useState('live'); // 'live' or 'questions'

  // Transcripts & Answers State
  const [liveTranscript, setLiveTranscript] = useState([]);
  const [interimTranscript, setInterimTranscript] = useState({ speaker: '', text: '' });
  const [questionsList, setQuestionsList] = useState([]);
  const [currentQuestion, setCurrentQuestion] = useState('—');
  const [answerA, setAnswerA] = useState('Waiting to start…');
  const [answerB, setAnswerB] = useState('Waiting to start…');
  const [answerAStatus, setAnswerAStatus] = useState('Paused');
  const [answerBStatus, setAnswerBStatus] = useState('Paused');
  const [screenHidden, setScreenHidden] = useState(true);
  const [isMuted, setIsMuted] = useState(false);

  // Download states
  const [downloadTranscriptDisabled, setDownloadTranscriptDisabled] = useState(true);
  const [downloadAudioDisabled, setDownloadAudioDisabled] = useState(true);

  // Settings states & refs
  const [showSettingsDropdown, setShowSettingsDropdown] = useState(false);
  const [autoScroll, setAutoScroll] = useState(() => {
    const val = localStorage.getItem('setting_autoScroll');
    return val !== null ? val === 'true' : true;
  });
  const [showRightPanel, setShowRightPanel] = useState(() => {
    const val = localStorage.getItem('setting_showRightPanel');
    return val !== null ? val === 'true' : true;
  });
  const [manualMode, setManualMode] = useState(() => {
    const val = localStorage.getItem('setting_manualMode');
    return val !== null ? val === 'true' : false;
  });
  const [newestFirst, setNewestFirst] = useState(() => {
    const val = localStorage.getItem('setting_newestFirst');
    return val !== null ? val === 'true' : true;
  });
  const [fontSize, setFontSize] = useState(() => {
    const val = localStorage.getItem('setting_fontSize');
    return val !== null ? parseInt(val, 10) : 13;
  });

  const settingsRef = useRef(null);
  const answerARef = useRef(null);
  const answerBRef = useRef(null);
  const isAtBottomARef = useRef(false);
  const isAtBottomBRef = useRef(false);
  const recentInterviewerTextsRef = useRef([]);

  const handleScrollA = (e) => {
    const el = e.target;
    const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 25;
    isAtBottomARef.current = isAtBottom;
  };

  const handleScrollB = (e) => {
    const el = e.target;
    const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 25;
    isAtBottomBRef.current = isAtBottom;
  };

  // Refs for audio graph
  const audioContextRef = useRef(null);
  const streamsRef = useRef([]);
  const nodesRef = useRef({ system: null, mic: null, processor: null, processor2: null });
  const mediaRecorderRef = useRef(null);
  const mediaChunksRef = useRef([]);
  const timerIntervalRef = useRef(null);
  const sessionStartMsRef = useRef(null);
  const liveChatScrollRef = useRef(null);
  const lastAudioBlobRef = useRef(null);

  // Fetch Autocomplete Roles & Skills
  useEffect(() => {
    if (!setupComplete && token) {
      fetchRoleSkills('');
    }
  }, [setupComplete, token]);

  // Sync settings with localStorage
  useEffect(() => {
    localStorage.setItem('setting_autoScroll', autoScroll);
  }, [autoScroll]);

  useEffect(() => {
    localStorage.setItem('setting_showRightPanel', showRightPanel);
  }, [showRightPanel]);

  useEffect(() => {
    localStorage.setItem('setting_manualMode', manualMode);
  }, [manualMode]);

  useEffect(() => {
    localStorage.setItem('setting_newestFirst', newestFirst);
  }, [newestFirst]);

  useEffect(() => {
    localStorage.setItem('setting_fontSize', fontSize);
  }, [fontSize]);

  // Click outside listener for settings dropdown
  useEffect(() => {
    function handleClickOutside(event) {
      if (settingsRef.current && !settingsRef.current.contains(event.target)) {
        setShowSettingsDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // Cleanup autocomplete search timeout on unmount
  useEffect(() => {
    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, []);

  // Auto-scroll answers when they change
  useEffect(() => {
    if (autoScroll && answerARef.current && isAtBottomARef.current) {
      answerARef.current.scrollTop = answerARef.current.scrollHeight;
    }
  }, [answerA, autoScroll]);

  useEffect(() => {
    if (autoScroll && answerBRef.current && isAtBottomBRef.current) {
      answerBRef.current.scrollTop = answerBRef.current.scrollHeight;
    }
  }, [answerB, autoScroll]);

  const fetchRoleSkills = async (q) => {
    try {
      const url = `${API_BASE}/api/profiles/role-skills${q ? `?q=${encodeURIComponent(q)}` : ''}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error('Failed to load roles/skills');
      const data = await res.json();
      const roles = Array.isArray(data?.roles) ? data.roles.map(r => ({ name: r.name, type: 'role' })) : [];
      const skills = Array.isArray(data?.skills) ? data.skills.map(s => ({ name: s.name, type: 'skill' })) : [];
      setSuggestions([...roles, ...skills]);
    } catch (err) {
      setSetupError('Could not load roles/skills.');
    }
  };

  const handleInputChange = (e) => {
    const val = e.target.value;
    setSetupInputValue(val);

    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    if (!val.trim()) {
      // Revert to default suggestions and keep suggestions open
      fetchRoleSkills('');
      return;
    }

    searchTimeoutRef.current = setTimeout(() => {
      fetchRoleSkills(val.trim());
    }, 220);
  };

  const handleInputKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = setupInputValue.trim();
      if (v && !selectedTags.includes(v)) {
        setSelectedTags([...selectedTags, v]);
        setSetupInputValue('');
        fetchRoleSkills('');
      }
    }
  };

  const addTag = (tag) => {
    if (!selectedTags.includes(tag)) {
      setSelectedTags([...selectedTags, tag]);
    }
    setSetupInputValue('');
    fetchRoleSkills('');
  };

  const removeTag = (tag) => {
    setSelectedTags(selectedTags.filter(t => t !== tag));
  };

  const handleContinue = () => {
    const customText = setupInputValue.trim();
    let tags = [...selectedTags];
    if (customText && !tags.includes(customText)) {
      tags.push(customText);
      setSelectedTags(tags);
    }
    if (tags.length === 0) {
      setSetupError('Please add at least one role or skill.');
      return;
    }
    const payload = {
      userContextRaw: tags.join(', '),
      tags,
      domainHint: tags[0] || '',
      sessionId: 'session_' + Date.now(),
      createdAt: new Date().toISOString()
    };
    localStorage.setItem('interview_context', JSON.stringify(payload));
    setSetupError('');
    setShowReadyCard(true);
  };

  const handleSkip = () => {
    const payload = {
      userContextRaw: 'General Software Engineering',
      tags: ['General'],
      domainHint: 'General',
      sessionId: 'session_' + Date.now(),
      createdAt: new Date().toISOString()
    };
    localStorage.setItem('interview_context', JSON.stringify(payload));
    setSetupError('');
    setShowReadyCard(true);
  };

  // Dragging Header Controls
  const handleMinimize = () => ipcRenderer?.send('window-minimize');
  const handleMaximize = () => ipcRenderer?.send('window-maximize');
  const handleClose = () => ipcRenderer?.send('window-close');

  // Audio helpers
  const float32ToInt16 = (float32) => {
    const int16 = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return int16.buffer;
  };

  const getMicrophoneStream = async () => {
    const constraints = {
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    };
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (e) {
      // ignore
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: {} });
    } catch (e2) {
      // ignore
    }
    throw new Error('No microphone found.');
  };

  const startSessionTimer = () => {
    sessionStartMsRef.current = Date.now();
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    timerIntervalRef.current = setInterval(() => {
      if (!sessionStartMsRef.current) return;
      const elapsed = (Date.now() - sessionStartMsRef.current) / 1000;
      const s = Math.max(0, Math.floor(elapsed));
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const sec = s % 60;
      const timeStr = [h, m, sec].map((n) => String(n).padStart(2, '0')).join(':');
      setSessionTimer(timeStr);
      if (ipcRenderer) ipcRenderer.send('topbar-timer-update', timeStr);
    }, 500);
  };

  const stopSessionTimer = () => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    sessionStartMsRef.current = null;
    setSessionTimer('00:00:00');
    if (ipcRenderer) ipcRenderer.send('topbar-timer-update', '00:00:00');
  };

  const pauseSessionTimer = () => {
    if (timerIntervalRef.current) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    sessionStartMsRef.current = null;
  };

  const handleResetTimer = () => {
    stopSessionTimer();
    setHasRecorded(false);
    handleStartInterview();
  };

  // Start Audio Recording & Deepgram streaming
  const startAudioCapture = async () => {
    try {
      // Safe environment checks to prevent crashes if APIs are missing
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        throw new Error('AudioContext is not supported by your browser/client.');
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Screen sharing or microphone access APIs are not supported or not allowed in this environment.');
      }

      const displayStream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
      displayStream.getVideoTracks().forEach(t => { t.stop(); displayStream.removeTrack(t); });
      const micStream = await getMicrophoneStream();
      streamsRef.current = [displayStream, micStream];

      const sysTrack = displayStream.getAudioTracks()[0];
      if (!sysTrack) {
        ipcRenderer?.send('capture-error', 'Share audio must be enabled.');
        return;
      }
      const micTrack = micStream.getAudioTracks()[0];
      if (!micTrack) {
        ipcRenderer?.send('capture-error', 'Microphone track missing.');
        return;
      }

      // Apply initial mute state
      micTrack.enabled = !isMuted;

      audioContextRef.current = new AudioContextClass({ sampleRate: 16000 });
      if (audioContextRef.current.state === 'suspended') await audioContextRef.current.resume();
      const rate = audioContextRef.current.sampleRate;

      const systemSource = audioContextRef.current.createMediaStreamSource(new MediaStream([sysTrack]));
      const micSource = audioContextRef.current.createMediaStreamSource(new MediaStream([micTrack]));
      const processor = audioContextRef.current.createScriptProcessor(BUFFER_SIZE, 1, 1);
      const processor2 = audioContextRef.current.createScriptProcessor(BUFFER_SIZE, 1, 1);

      processor.onaudioprocess = (e) => {
        try {
          const inputData = e.inputBuffer.getChannelData(0);
          const int16Buffer = float32ToInt16(inputData);
          if (ipcRenderer) ipcRenderer.send('audio-chunk-interviewer', new Uint8Array(int16Buffer));
        } catch (err) {
          console.error('[onaudioprocess interviewer] processing failed:', err);
        }
      };

      processor2.onaudioprocess = (e) => {
        try {
          const inputData = e.inputBuffer.getChannelData(0);
          const int16Buffer = float32ToInt16(inputData);
          if (ipcRenderer) ipcRenderer.send('audio-chunk-candidate', new Uint8Array(int16Buffer));
        } catch (err) {
          console.error('[onaudioprocess candidate] processing failed:', err);
        }
      };

      const gain = audioContextRef.current.createGain();
      gain.gain.value = 0;

      systemSource.connect(processor);
      processor.connect(gain);
      micSource.connect(processor2);
      processor2.connect(gain);
      gain.connect(audioContextRef.current.destination);

      nodesRef.current = { system: systemSource, mic: micSource, processor, processor2 };

      // Recording Combined Audio
      const recordDest = audioContextRef.current.createMediaStreamDestination();
      const recordGainSys = audioContextRef.current.createGain();
      const recordGainMic = audioContextRef.current.createGain();
      recordGainSys.gain.value = 1;
      recordGainMic.gain.value = 1;

      systemSource.connect(recordGainSys);
      recordGainSys.connect(recordDest);
      micSource.connect(recordGainMic);
      recordGainMic.connect(recordDest);

      mediaChunksRef.current = [];
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      const recorder = new MediaRecorder(recordDest.stream, { mimeType: mime });
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) mediaChunksRef.current.push(e.data);
      };
      recorder.start(1000);
      mediaRecorderRef.current = recorder;

      if (ipcRenderer) ipcRenderer.send('capture-started', rate, 'both');
    } catch (err) {
      if (ipcRenderer) ipcRenderer.send('capture-error', err.message || 'Capture failed');
    }
  };

  const stopAudioCapture = () => {
    setStatusMsg('Saving session…');
    pauseSessionTimer();
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    
    const afterAudio = () => {
      // Teardown audio graph
      const nodes = nodesRef.current;
      [nodes.processor, nodes.processor2, nodes.system, nodes.mic].forEach(n => {
        if (n) { try { n.disconnect(); } catch (_) {} }
      });
      nodesRef.current = { system: null, mic: null, processor: null, processor2: null };
      if (audioContextRef.current) {
        audioContextRef.current.close().catch(() => {});
        audioContextRef.current = null;
      }
      streamsRef.current.forEach(s => s.getTracks().forEach(t => t.stop()));
      streamsRef.current = [];
      if (ipcRenderer) ipcRenderer.send('capture-stopped');
    };

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      const mr = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      mr.onstop = () => {
        const blob = new Blob(mediaChunksRef.current, { type: mime });
        lastAudioBlobRef.current = blob;
        mediaChunksRef.current = [];
        if (blob.size > 0) {
          blob.arrayBuffer().then((ab) => {
            if (ipcRenderer) {
              ipcRenderer.send('interview-session-audio', new Uint8Array(ab));
            }
            afterAudio();
          }).catch(() => {
            if (ipcRenderer) ipcRenderer.send('interview-session-audio', null);
            afterAudio();
          });
        } else {
          if (ipcRenderer) ipcRenderer.send('interview-session-audio', null);
          afterAudio();
        }
      };
      try {
        mr.stop();
      } catch (_) {
        lastAudioBlobRef.current = null;
        if (ipcRenderer) ipcRenderer.send('interview-session-audio', null);
        afterAudio();
      }
    } else {
      lastAudioBlobRef.current = null;
      mediaRecorderRef.current = null;
      mediaChunksRef.current = [];
      if (ipcRenderer) ipcRenderer.send('interview-session-audio', null);
      afterAudio();
    }
  };

  // Start button triggers screen media selection first
  const handleStartInterview = () => {
    if (!setupComplete) {
      setSetupComplete(false);
      setSetupError('Complete setup before starting interview.');
      return;
    }
    setStatusMsg('Select screen (Share audio), then allow microphone.');
    if (ipcRenderer) ipcRenderer.send('prepare-capture', 'both');
  };

  const onTopbarToggleListening = () => {
    if (isListening) {
      stopAudioCapture();
    } else {
      handleStartInterview();
    }
  };

  // Wire IPC renderer events
  useEffect(() => {
    if (!ipcRenderer) return;

    const onDoCapture = () => {
      startAudioCapture();
    };

    const onCaptureStarted = () => {
      setIsListening(true);
      setHasRecorded(true);
      setStatusMsg('Listening...');
      setLiveTranscript([]);
      setInterimTranscript({ speaker: '', text: '' });
      setQuestionsList([]);
      setCurrentQuestion('—');
      setQsCount(0);
      setAnswersCount(0);
      setAnswerA('Waiting for question…');
      setAnswerB('Waiting for question…');
      setAnswerAStatus('Live');
      setAnswerBStatus('Live');
      setDownloadTranscriptDisabled(true);
      setDownloadAudioDisabled(true);
      startSessionTimer();
      isAtBottomARef.current = false;
      isAtBottomBRef.current = false;

      let tech = '';
      try {
        const ctx = JSON.parse(localStorage.getItem('interview_context') || '{}');
        tech = (ctx.userContextRaw || '').trim();
      } catch (_) {}
      ipcRenderer.send('interview-session-meta', { tech });
    };

    const onCaptureStopped = () => {
      setIsListening(false);
      pauseSessionTimer();
      setAnswerAStatus('Paused');
      setAnswerBStatus('Paused');
      setStatusMsg('');

      // Enable downloads if transcripts or audio exist
      setDownloadTranscriptDisabled(false);
      if (lastAudioBlobRef.current && lastAudioBlobRef.current.size > 0) {
        setDownloadAudioDisabled(false);
      }
    };

    const onCaptureError = (_, msg) => {
      setIsListening(false);
      pauseSessionTimer();
      setAnswerAStatus('Paused');
      setAnswerBStatus('Paused');
      setStatusMsg('Error: ' + (msg || 'Capture failed'));
    };

    const onTranscript = (_, data) => {
      const source = data?.source || 'combined';
      const text = typeof data === 'string' ? data : (data?.text || '');
      const isFinal = data?.isFinal !== false;

      if (!text || !text.trim()) return;
      const cleanText = text.trim();
      const normalizedText = cleanText.toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();

      // Echo cancellation: Discard candidate speech that matches recent interviewer speech
      if (source === 'interviewer') {
        if (isFinal) {
          recentInterviewerTextsRef.current = [...recentInterviewerTextsRef.current.slice(-4), normalizedText];
        }
      } else if (source === 'candidate') {
        if (normalizedText) {
          const isEcho = recentInterviewerTextsRef.current.some(item => {
            return item.includes(normalizedText) || normalizedText.includes(item) || 
                   (item.length > 5 && normalizedText.length > 5 && (item.startsWith(normalizedText) || normalizedText.startsWith(item)));
          });
          if (isEcho) {
            console.log(`[echo-cancellation] Suppressed interviewer echo on candidate mic: "${cleanText}"`);
            return;
          }
        }
      }

      if (isFinal) {
        setInterimTranscript({ speaker: '', text: '' });
        setLiveTranscript(prev => [
          ...prev,
          { speaker: source, text: cleanText, time: sessionTimer }
        ]);
        scrollLiveToBottom();
      } else {
        setInterimTranscript({ speaker: source, text: cleanText });
        scrollLiveToBottom();
      }
    };

    const onAiAnswerStart = (_, data) => {
      const q = data?.question || '';
      if (q) {
        setCurrentQuestion(q);
        setQsCount(prev => prev + 1);
        setQuestionsList(prev => [
          ...prev,
          { question: q, index: prev.length + 1, time: sessionTimer, answerA: 'Thinking…', answerB: 'Thinking…' }
        ]);
        setAnswerA('Thinking…');
        setAnswerB('Thinking…');
        isAtBottomARef.current = false;
        isAtBottomBRef.current = false;
      }
    };

    const onAiAnswer = (_, data) => {
      const qText = data?.question || '';
      const answer = data?.answer || '';
      const isStreaming = data?.isStreaming === true;
      const panel = data?.panel === 'b' ? 'b' : 'a';

      // Update the answer within the questionsList array
      setQuestionsList(prev => prev.map(q => {
        const match = qText ? q.question === qText : q.question === currentQuestion;
        if (match) {
          return {
            ...q,
            [panel === 'a' ? 'answerA' : 'answerB']: answer
          };
        }
        return q;
      }));

      // Only update the active displayed answer if it belongs to the currently selected question
      const isForCurrentQuestion = qText ? qText === currentQuestion : true;
      if (isForCurrentQuestion) {
        if (panel === 'a') {
          setAnswerA(answer);
        } else {
          setAnswerB(answer);
        }
      }

      if (!isStreaming && panel === 'b') {
        setAnswersCount(prev => prev + 1);
      }
    };

    const onScreenShareVisibility = (_, isExcluded) => {
      setScreenHidden(isExcluded);
    };

    const onGetQuestion = () => {
      let q = currentQuestion.trim();
      if (!q || q === '—') {
        const questionPattern = /^(what|how|why|when|where|who|which|can|could|would|do|does|did|is|are|was|were)\b|\?$/i;
        // Search backwards
        for (let i = liveTranscript.length - 1; i >= 0; i--) {
          const t = liveTranscript[i].text;
          if (t && questionPattern.test(t.trim())) {
            q = t.trim();
            break;
          }
        }
        if ((!q || q === '—') && liveTranscript.length > 0) {
          q = liveTranscript[liveTranscript.length - 1].text;
        }
      }
      ipcRenderer.send('current-question-response', q);
    };

    ipcRenderer.on('do-capture', onDoCapture);
    ipcRenderer.on('capture-started', onCaptureStarted);
    ipcRenderer.on('capture-stopped', onCaptureStopped);
    ipcRenderer.on('capture-error', onCaptureError);
    ipcRenderer.on('transcript', onTranscript);
    ipcRenderer.on('ai-answer-start', onAiAnswerStart);
    ipcRenderer.on('ai-answer', onAiAnswer);
    ipcRenderer.on('screen-share-visibility-status', onScreenShareVisibility);
    ipcRenderer.on('get-current-question', onGetQuestion);
    ipcRenderer.on('topbar-toggle-listening-trigger', onTopbarToggleListening);

    // Request initial screen share visibility status
    ipcRenderer.send('get-screen-share-visibility-status');

    return () => {
      ipcRenderer.removeListener('do-capture', onDoCapture);
      ipcRenderer.removeListener('capture-started', onCaptureStarted);
      ipcRenderer.removeListener('capture-stopped', onCaptureStopped);
      ipcRenderer.removeListener('capture-error', onCaptureError);
      ipcRenderer.removeListener('transcript', onTranscript);
      ipcRenderer.removeListener('ai-answer-start', onAiAnswerStart);
      ipcRenderer.removeListener('ai-answer', onAiAnswer);
      ipcRenderer.removeListener('screen-share-visibility-status', onScreenShareVisibility);
      ipcRenderer.removeListener('get-current-question', onGetQuestion);
      ipcRenderer.removeListener('topbar-toggle-listening-trigger', onTopbarToggleListening);
    };
  }, [setupComplete, isListening, sessionTimer, currentQuestion, liveTranscript]);

  const scrollLiveToBottom = () => {
    if (!autoScroll) return;
    if (liveChatScrollRef.current) {
      requestAnimationFrame(() => {
        liveChatScrollRef.current.scrollTop = liveChatScrollRef.current.scrollHeight;
      });
    }
  };

  const handleDownloadTranscript = () => {
    if (liveTranscript.length === 0) return;
    let text = `Interview Transcript - ${new Date().toLocaleDateString()}\n`;
    text += `==========================================\n\n`;
    liveTranscript.forEach((entry) => {
      const name = entry.speaker === 'candidate' ? 'Candidate' : (entry.speaker === 'interviewer' ? 'Interviewer' : 'Transcript');
      text += `[${entry.time}] ${name}: ${entry.text}\n\n`;
    });
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `interview_transcript_${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadAudio = () => {
    if (!lastAudioBlobRef.current) return;
    const url = URL.createObjectURL(lastAudioBlobRef.current);
    const a = document.createElement('a');
    a.href = url;
    a.download = `interview_audio_${Date.now()}.webm`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleTeleprompterOpen = () => {
    ipcRenderer?.send('open-teleprompter');
  };

  const handleTopBarOpen = () => {
    ipcRenderer?.send('open-topbar');
  };

  const handleToggleScreenShare = () => {
    ipcRenderer?.send('toggle-screen-share-visibility');
  };

  const handleToggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);

    // Dynamically apply mute/unmute to the active mic stream track if it's currently running
    if (streamsRef.current && streamsRef.current[1]) {
      const micStream = streamsRef.current[1];
      const micTrack = micStream.getAudioTracks()[0];
      if (micTrack) {
        micTrack.enabled = !nextMuted;
      }
    }

    if (showToast) {
      showToast(nextMuted ? 'Microphone muted' : 'Microphone unmuted');
    }
  };

  // Back button functionality
  const handleBackToLanding = () => {
    if (onBackToLanding) {
      onBackToLanding();
    } else if (ipcRenderer) {
      ipcRenderer.send('go-back-to-auth-keep-session');
    }
  };

  const handleCopyText = (txt) => {
    if (!txt || txt === 'Waiting to start…' || txt === 'Thinking…' || txt === 'Waiting for question…') return;
    
    // 1. Try Electron native clipboard first
    try {
      const electron = window.require ? window.require('electron') : null;
      if (electron && electron.clipboard) {
        electron.clipboard.writeText(txt);
        showToast('Answer copied to clipboard!');
        return;
      }
    } catch (_) {}

    // 2. Fallback to browser navigator.clipboard
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt)
        .then(() => showToast('Answer copied to clipboard!'))
        .catch(() => {
          fallbackCopyText(txt);
        });
    } else {
      fallbackCopyText(txt);
    }
  };

  const fallbackCopyText = (txt) => {
    try {
      const textArea = document.createElement('textarea');
      textArea.value = txt;
      textArea.style.position = 'fixed';
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      showToast('Answer copied to clipboard!');
    } catch (err) {
      showToast('Failed to copy answer.');
    }
  };

  const escapeHtml = (s) => {
    return (s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  };

  return (
    <div className="interview-panel-root">
      {/* 1. Main Interview Panel layout */}
      <div className="app-shell">
        <header className="setup-navbar">
          <div className="setup-navbar-left">
            <div className="setup-navbar-logo"><i className="fa-solid fa-brain"></i></div>
            <div className="setup-navbar-title">My Interview Copilot</div>
          </div>

          <nav className="setup-navbar-tabs">
            <button onClick={handleBackToLanding} className="setup-tab-item" type="button">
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
            <button onClick={() => setSetupComplete(false)} className="setup-action-btn btn-copilot active" type="button">
              <i className="fa-solid fa-rocket"></i> AI Copilot
            </button>
            <button onClick={(e) => { e.preventDefault(); if (onGoToNotetaker) onGoToNotetaker(); }} className="setup-action-btn btn-notetaker" type="button">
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

        <div className="session-subheader-row">
          <div className="subheader-left">
            <button onClick={() => setSetupComplete(false)} className="back-to-skills-btn" type="button" title="Back to Skills">
              <i className="fa-solid fa-arrow-left"></i>
            </button>
            <span className="live-session-badge">Live Session</span>
            <span className="session-tech-text">
              {selectedTags.join(', ') || 'General Interview'}
            </span>
          </div>

          <div className="subheader-middle">
            <button onClick={handleTeleprompterOpen} className="toolbar-btn btn-teleprompter" type="button">
              <i className="fa-solid fa-file-invoice"></i> Teleprompter
            </button>
            <button onClick={handleTopBarOpen} className="toolbar-btn btn-topbar" type="button">
              <i className="fa-solid fa-window-restore"></i> Top Bar View
            </button>
            <button onClick={handleToggleScreenShare} className={`toolbar-btn btn-screen ${screenHidden ? 'hidden' : 'visible'}`} type="button">
              <i className={`fa-solid ${screenHidden ? 'fa-eye-slash' : 'fa-eye'}`}></i> Screen: {screenHidden ? 'Hidden' : 'Visible'}
            </button>
            <button onClick={handleDownloadTranscript} disabled={downloadTranscriptDisabled} className="toolbar-btn btn-download-transcript" type="button">
              <i className="fa-solid fa-file-arrow-down"></i> Download Transcript
            </button>
            <button onClick={handleDownloadAudio} disabled={downloadAudioDisabled} className="toolbar-btn btn-download-audio" type="button">
              <i className="fa-solid fa-music"></i> Download Audio
            </button>
          </div>

          <div className="subheader-right">
            <span className="session-timer-badge">{sessionTimer}</span>
            {!isListening && sessionTimer !== '00:00:00' && (
              <button onClick={handleResetTimer} className="reset-timer-btn" type="button" title="Reset Timer">
                <i className="fa-solid fa-rotate-right"></i> Reset
              </button>
            )}
            {!isListening ? (
              !hasRecorded ? (
                <button onClick={handleStartInterview} className="status-pill-btn start-recording" type="button">
                  <span className="dot"></span> Start Recording
                </button>
              ) : (
                <button onClick={handleStartInterview} className="status-pill-btn stopped" type="button">
                  <span className="dot"></span> Stopped
                </button>
              )
            ) : (
              <>
                <span className="recording-status-badge">
                  <span className="dot"></span> Recording...
                </span>
                <button onClick={stopAudioCapture} className="stop-recording-btn" type="button">
                  <i className="fa-solid fa-square"></i> Stop Recording
                </button>
              </>
            )}
            <button onClick={handleToggleMute} className={`mic-pill-btn ${!isMuted ? 'on' : 'off'}`} type="button">
              <i className={`fa-solid ${!isMuted ? 'fa-microphone' : 'fa-microphone-slash'}`}></i> {!isMuted ? 'Mic On' : 'Mic Off'}
            </button>
            <div className="settings-wrapper" ref={settingsRef}>
              <button 
                onClick={() => setShowSettingsDropdown(prev => !prev)} 
                className={`settings-gear-btn ${showSettingsDropdown ? 'active' : ''}`} 
                type="button"
              >
                <i className="fa-solid fa-gear"></i>
              </button>
              {showSettingsDropdown && (
                <div className="settings-dropdown">
                  <div className="settings-item">
                    <div className="settings-item-left">
                      <span className="settings-item-title">Auto Scroll</span>
                      <span className="settings-item-sub">Auto scroll to new messages</span>
                    </div>
                    <label className="settings-toggle">
                      <input 
                        type="checkbox" 
                        checked={autoScroll} 
                        onChange={(e) => setAutoScroll(e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>

                  <div className="settings-item">
                    <div className="settings-item-left">
                      <span className="settings-item-title">Right Panel</span>
                      <span className="settings-item-sub">Show Answer B panel</span>
                    </div>
                    <label className="settings-toggle">
                      <input 
                        type="checkbox" 
                        checked={showRightPanel} 
                        onChange={(e) => setShowRightPanel(e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>

                  <div className="settings-item">
                    <div className="settings-item-left">
                      <span className="settings-item-title">Manual Mode</span>
                      <span className="settings-item-sub">Control response generation</span>
                    </div>
                    <label className="settings-toggle">
                      <input 
                        type="checkbox" 
                        checked={manualMode} 
                        onChange={(e) => setManualMode(e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>

                  <div className="settings-item">
                    <div className="settings-item-left">
                      <span className="settings-item-title">Newest First</span>
                      <span className="settings-item-sub">Show newest at top</span>
                    </div>
                    <label className="settings-toggle">
                      <input 
                        type="checkbox" 
                        checked={newestFirst} 
                        onChange={(e) => setNewestFirst(e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>

                  <div className="settings-slider-row">
                    <div className="settings-item-slider-header">
                      <span className="settings-item-title">Font Size</span>
                      <span className="settings-font-val">{fontSize}px</span>
                    </div>
                    <input 
                      type="range" 
                      min="11" 
                      max="20" 
                      value={fontSize} 
                      onChange={(e) => setFontSize(parseInt(e.target.value, 10))} 
                      className="settings-range-input"
                      style={{ 
                        background: `linear-gradient(to right, #3b82f6 0%, #3b82f6 ${((fontSize - 11) / (20 - 11)) * 100}%, #10b981 ${((fontSize - 11) / (20 - 11)) * 100}%, #10b981 100%)`
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <main className="session-main-grid" style={{ gridTemplateColumns: showRightPanel ? '290px 1fr 1fr' : '290px 1fr' }}>
          {/* Column 1: Left (Question & History) */}
          <section className="session-panel-column col-left">
            <div className="card-question-current">
              <span className="card-lbl-blue">• CURRENT QUESTION</span>
              <div className="current-q-body">
                "{currentQuestion}"
              </div>
            </div>

            <button onClick={onTopbarToggleListening} className="btn-next-question" type="button">
              Next Question <i className="fa-solid fa-chevron-right"></i>
            </button>

            <div className="card-question-history">
              <div className="history-tabs-header">
                <button
                  onClick={() => setActiveTab('questions')}
                  className={`history-tab-btn ${activeTab === 'questions' ? 'active' : ''}`}
                  type="button"
                >
                  <i className="fa-solid fa-clock-rotate-left"></i> Questions
                  <span className="questions-count-badge">{qsCount}</span>
                </button>
                <button
                  onClick={() => setActiveTab('live')}
                  className={`history-tab-btn ${activeTab === 'live' ? 'active' : ''}`}
                  type="button"
                >
                  <i className="fa-solid fa-comment-dots"></i> Live Transcript
                </button>
              </div>

              <div className="history-tab-content">
                {activeTab === 'questions' ? (
                  <div className="questions-history-list">
                    {questionsList.length === 0 ? (
                      <div className="history-placeholder">No questions captured yet.</div>
                    ) : (
                      (newestFirst ? [...questionsList].reverse() : questionsList).map((item, idx) => (
                        <div
                          key={idx}
                          className={`history-question-item ${item.question === currentQuestion ? 'active' : ''}`}
                          onClick={() => {
                            setCurrentQuestion(item.question);
                            setAnswerA(item.answerA || 'Waiting for question…');
                            setAnswerB(item.answerB || 'Waiting for question…');
                          }}
                        >
                          {item.index}. "{item.question}"
                        </div>
                      ))
                    )}
                  </div>
                ) : (
                  <div className="live-chat-scroll" ref={liveChatScrollRef}>
                    {liveTranscript.length === 0 && !interimTranscript.text ? (
                      <div className="live-chat-placeholder">Waiting for speech…</div>
                    ) : (
                      <>
                        {liveTranscript.map((chat, idx) => (
                          <div key={idx} className={`chat-bubble chat-bubble--${chat.speaker === 'candidate' ? 'candidate' : (chat.speaker === 'interviewer' ? 'interviewer' : 'combined')}`}>
                            <div className="chat-meta">{chat.speaker === 'candidate' ? 'Candidate' : (chat.speaker === 'interviewer' ? 'Interviewer' : 'Transcript')}</div>
                            <div className="chat-text">{chat.text}</div>
                          </div>
                        ))}
                        {interimTranscript.text && (
                          <div className={`chat-bubble chat-bubble--${interimTranscript.speaker === 'candidate' ? 'candidate' : (interimTranscript.speaker === 'interviewer' ? 'interviewer' : 'combined')} chat-bubble--interim`}>
                            <div className="chat-meta">{interimTranscript.speaker === 'candidate' ? 'Candidate' : (interimTranscript.speaker === 'interviewer' ? 'Interviewer' : 'Transcript')}</div>
                            <div className="chat-text">{interimTranscript.text}</div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Column 2: Center (Answer A) */}
          <section className="session-panel-column col-answer glow-blue-left">
            <div className="answer-header-row">
              <span className="answer-title-text"><i className="fa-solid fa-bolt" style={{ color: '#3b82f6' }}></i> Answer A</span>
              <span className="badge-fastest">FASTEST</span>
            </div>
            <span className="answer-ready-status"><span className="dot"></span> READY</span>

            <div 
              ref={answerARef}
              onScroll={handleScrollA}
              className={`answer-text-body ${answerA === 'Waiting to start…' || answerA === 'Waiting for question…' ? 'muted' : ''}`}
              style={{ fontSize: `${fontSize}px` }}
            >
              {answerA}
            </div>

            <div className="answer-footer-row">
              <button onClick={() => handleCopyText(answerA)} className="btn-copy-answer" type="button">
                <i className="fa-solid fa-copy"></i> Copy
              </button>
              <div className="feedback-buttons">
                <button className="btn-feedback-thumb" type="button"><i className="fa-regular fa-thumbs-up"></i></button>
                <button className="btn-feedback-thumb" type="button"><i className="fa-regular fa-thumbs-down"></i></button>
              </div>
            </div>
          </section>

          {/* Column 3: Right (Answer B) */}
          {showRightPanel && (
            <section className="session-panel-column col-answer glow-green-left">
              <div className="answer-header-row">
                <span className="answer-title-text"><i className="fa-solid fa-layer-group" style={{ color: '#10b981' }}></i> Answer B</span>
                <span className="badge-alternative">ALTERNATIVE</span>
              </div>
              <span className="answer-ready-status"><span className="dot"></span> READY</span>

              <div 
                ref={answerBRef}
                onScroll={handleScrollB}
                className={`answer-text-body ${answerB === 'Waiting to start…' || answerB === 'Waiting for question…' ? 'muted' : ''}`}
                style={{ fontSize: `${fontSize}px` }}
              >
                {answerB}
              </div>

              <div className="answer-footer-row">
                <button onClick={() => handleCopyText(answerB)} className="btn-copy-answer" type="button">
                  <i className="fa-solid fa-copy"></i> Copy
                </button>
                <div className="feedback-buttons">
                  <button className="btn-feedback-thumb" type="button"><i className="fa-regular fa-thumbs-up"></i></button>
                  <button className="btn-feedback-thumb" type="button"><i className="fa-regular fa-thumbs-down"></i></button>
                </div>
              </div>
            </section>
          )}
        </main>
      </div>

      {statusMsg && <p id="statusMsg" style={{ display: 'block' }}>{statusMsg}</p>}

      {/* 2. Premium Setup Overlay View */}
      {!setupComplete && (
        <div className="setup-overlay">
          <header className="setup-navbar">
            <div className="setup-navbar-left">
              <div className="setup-navbar-logo"><i className="fa-solid fa-brain"></i></div>
              <div className="setup-navbar-title">My Interview Copilot</div>
            </div>

            <nav className="setup-navbar-tabs">
              <button onClick={(e) => { e.preventDefault(); handleBackToLanding(); }} className="setup-tab-item" type="button">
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
              <button onClick={(e) => e.preventDefault()} className="setup-action-btn btn-copilot active" type="button">
                <i className="fa-solid fa-rocket"></i> AI Copilot
              </button>
              <button onClick={(e) => { e.preventDefault(); if (onGoToNotetaker) onGoToNotetaker(); }} className="setup-action-btn btn-notetaker" type="button">
                <i className="fa-solid fa-microphone"></i> Notetaker
              </button>
              <button onClick={(e) => { e.preventDefault(); if (onGoToJobRadar) onGoToJobRadar(); }} className="setup-action-btn btn-radar" type="button">
                <i className="fa-solid fa-briefcase"></i> Job Radar
              </button>
              <div className="setup-lang-picker">
                <i className="fa-solid fa-globe"></i> US EN
              </div>
              <button onClick={onLogout} className="setup-logout-btn" type="button">
                Logout
              </button>
            </div>
          </header>

          {!showReadyCard && (
            <div className="setup-subheader-row">
              <div className="setup-subheader-left">
                <a href="#" onClick={(e) => { e.preventDefault(); handleBackToLanding(); }} className="badge-crumb crumb-home">
                  <i className="fa-solid fa-house"></i> Home
                </a>
                <span className="crumb-separator"><i className="fa-solid fa-chevron-right"></i></span>
                <span className="badge-crumb crumb-copilot">
                  <i className="fa-solid fa-brain" style={{ color: '#10b981' }}></i> My Interview Copilot
                </span>
              </div>
              <div className="setup-subheader-right">
                <div className="setup-warning-pill">
                  <i className="fa-solid fa-triangle-exclamation"></i>
                  <span>No guarantee of results. This is an AI practice tool only.</span>
                </div>
              </div>
            </div>
          )}

          {!showReadyCard ? (
            <div className="setup-layout-grid">
              {/* Left Column (Candidate Success Cards) */}
              <div className="setup-column">
                <div className="setup-candidate-card glow-blue">
                  <div className="candidate-avatar-container">
                    <img className="candidate-avatar" src="https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=120&h=90&fit=crop&crop=faces" alt="Candidate 1" />
                    <span className="candidate-badge badge-blue">3 Offers</span>
                    <div className="candidate-icon-left bg-blue"><i className="fa-solid fa-code"></i></div>
                    <div className="candidate-icon-right"><i className="fa-solid fa-check"></i></div>
                  </div>
                  <div className="candidate-details">
                    <h4 className="candidate-role-name">Software Engineer</h4>
                    <p className="candidate-desc">Landed FAANG role after 3 weeks</p>
                  </div>
                </div>

                <div className="setup-candidate-card glow-green">
                  <div className="candidate-avatar-container">
                    <img className="candidate-avatar" src="https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=120&h=90&fit=crop&crop=faces" alt="Candidate 2" />
                    <span className="candidate-badge badge-green">+45% Salary</span>
                    <div className="candidate-icon-left bg-green"><i className="fa-solid fa-chart-line"></i></div>
                    <div className="candidate-icon-right"><i className="fa-solid fa-check"></i></div>
                  </div>
                  <div className="candidate-details">
                    <h4 className="candidate-role-name">Financial Analyst</h4>
                    <p className="candidate-desc">Promoted to Senior Analyst</p>
                  </div>
                </div>

                <div className="setup-candidate-card glow-orange">
                  <div className="candidate-avatar-container">
                    <img className="candidate-avatar" src="https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=120&h=90&fit=crop&crop=faces" alt="Candidate 3" />
                    <span className="candidate-badge badge-orange">New Path!</span>
                    <div className="candidate-icon-left bg-orange"><i className="fa-solid fa-lightbulb"></i></div>
                    <div className="candidate-icon-right"><i className="fa-solid fa-check"></i></div>
                  </div>
                  <div className="candidate-details">
                    <h4 className="candidate-role-name">Career Switcher</h4>
                    <p className="candidate-desc">Switched careers at 35 successfully</p>
                  </div>
                </div>
              </div>

              {/* Center Setup Card Wrapper */}
              <div className="setup-center-wrapper">
                <div className="setup-card">
                  <div className="setup-icon"><i className="fa-solid fa-wand-magic-sparkles"></i></div>
                  <h1 className="setup-title">Build Interview Confidence with AI</h1>
                  <p className="setup-subtitle">Practice with our AI coach and walk into your next interview with confidence.</p>
                  
                  <h2 className="setup-label">Your Role &amp; Skills</h2>
                  <div className="setup-input-wrap">
                    <i className="fa-solid fa-briefcase setup-input-icon"></i>
                    <input
                      id="setupInput"
                      className="setup-input"
                      placeholder="Example: Java, Spring Boot, Microservices"
                      value={setupInputValue}
                      onChange={handleInputChange}
                      onKeyDown={handleInputKeyDown}
                    />
                  </div>
                  
                  {suggestions.length > 0 && (
                    <ul id="suggestList" className="suggest-list">
                      {suggestions.map((item, idx) => (
                        <li className="suggest-item" key={idx} onClick={() => addTag(item.name)}>
                          <span>{item.name}</span>
                          <span>{item.type}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  
                  <div id="chips" className="chips">
                    {selectedTags.map((tag, idx) => (
                      <span className="chip" key={idx}>
                        {tag} <button type="button" onClick={() => removeTag(tag)}><i className="fa-solid fa-xmark"></i></button>
                      </span>
                    ))}
                  </div>
                  
                  <div className="setup-helper-box">
                    <i className="fa-solid fa-wand-magic-sparkles"></i>
                    <span>We'll generate tailored AI interview questions based on your input.</span>
                  </div>

                  <div className="setup-tip-row">
                    <div className="setup-tip-line"><i className="fa-regular fa-lightbulb"></i> Try: M&A, DCF, Financial Modeling</div>
                    <div className="setup-tip-cols">
                      <div className="setup-tip-line"><i className="fa-regular fa-keyboard"></i> Separate skills with commas</div>
                      <div className="setup-tip-line" style={{ color: '#ea580c' }}><i className="fa-solid fa-lock"></i> Avoid confidential data</div>
                    </div>
                  </div>

                  <div className="setup-actions">
                    <button onClick={handleContinue} className="setup-continue" type="button">
                      Continue to AI Interview <i className="fa-solid fa-arrow-right"></i>
                    </button>
                    <button onClick={handleSkip} className="setup-skip" type="button">Skip for now</button>
                  </div>

                  {setupError && <div id="setupMsg" className="setup-msg">{setupError}</div>}

                  <div className="setup-card-footer">
                    <span>AI-Powered</span>
                    <span>Personalized</span>
                    <span>Industry-Specific</span>
                  </div>
                </div>
              </div>

              {/* Right Column (Candidate Success Cards) */}
              <div className="setup-column">
                <div className="setup-candidate-card glow-pink">
                  <div className="candidate-avatar-container">
                    <img className="candidate-avatar" src="https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=120&h=90&fit=crop&crop=faces" alt="Candidate 4" />
                    <span className="candidate-badge badge-pink">Dream Job</span>
                    <div className="candidate-icon-left bg-pink"><i className="fa-solid fa-briefcase"></i></div>
                    <div className="candidate-icon-right"><i className="fa-solid fa-check"></i></div>
                  </div>
                  <div className="candidate-details">
                    <h4 className="candidate-role-name">Product Manager</h4>
                    <p className="candidate-desc">Got PM offer from top startup</p>
                  </div>
                </div>

                <div className="setup-candidate-card glow-cyan">
                  <div className="candidate-avatar-container">
                    <img className="candidate-avatar" src="https://images.unsplash.com/photo-1519085360753-af0119f7cbe7?w=120&h=90&fit=crop&crop=faces" alt="Candidate 5" />
                    <span className="candidate-badge badge-cyan">Tech Lead</span>
                    <div className="candidate-icon-left bg-cyan"><i className="fa-solid fa-laptop-code"></i></div>
                    <div className="candidate-icon-right"><i className="fa-solid fa-check"></i></div>
                  </div>
                  <div className="candidate-details">
                    <h4 className="candidate-role-name">Full-Stack Dev</h4>
                    <p className="candidate-desc">Hired as Tech Lead in 2 months</p>
                  </div>
                </div>

                <div className="setup-candidate-card glow-indigo">
                  <div className="candidate-avatar-container">
                    <img className="candidate-avatar" src="https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?w=120&h=90&fit=crop&crop=faces" alt="Candidate 6" />
                    <span className="candidate-badge badge-indigo">5 Offers</span>
                    <div className="candidate-icon-left bg-indigo"><i className="fa-solid fa-database"></i></div>
                    <div className="candidate-icon-right"><i className="fa-solid fa-check"></i></div>
                  </div>
                  <div className="candidate-details">
                    <h4 className="candidate-role-name">Data Scientist</h4>
                    <p className="candidate-desc">Received 5 offers in one week</p>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="setup-ready-container">
              <div className="setup-ready-card">
                <button 
                  onClick={() => setShowReadyCard(false)} 
                  className="setup-ready-back-btn" 
                  type="button" 
                  title="Back to Setup"
                >
                  <i className="fa-solid fa-arrow-left"></i>
                </button>
                <div className="setup-ready-icon"><i className="fa-solid fa-brain"></i></div>
                <h1 className="setup-ready-title">Interview AI Copilot</h1>
                <p className="setup-ready-subtitle">
                  {selectedTags.join(', ') || 'General Interview Practice'}
                </p>
                <p className="setup-ready-desc">
                  Get real-time AI-powered answer suggestions and feedback during your interview practice session.
                </p>
                <button onClick={() => setShowStartSessionModal(true)} className="setup-ready-btn" type="button">
                  <i className="fa-solid fa-play"></i> Start Interview AI Copilot
                </button>
              </div>
            </div>
          )}

          <footer className="setup-footer-strip">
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

          <div className="setup-chat-bubble">
            <i className="fa-solid fa-comment-dots"></i>
          </div>

          {showStartSessionModal && (
            <div className="session-modal-overlay">
              <div className="session-modal-card">
                <div className="session-modal-header">
                  <div className="session-modal-title-row">
                    <i className="fa-solid fa-brain"></i>
                    <h3>Start Interview AI Copilot</h3>
                  </div>
                  <button 
                    className="session-modal-close-btn" 
                    onClick={() => { setShowStartSessionModal(false); setHasConsent(false); }}
                    type="button"
                  >
                    &times;
                  </button>
                </div>

                <p className="session-modal-desc">
                  The AI Copilot will listen to interview questions and generate real-time answers and feedback for practice purposes.
                </p>

                <div className="session-modal-options">
                  <div className="session-modal-option-card">
                    <div className="session-modal-option-left">
                      <div className="session-modal-option-icon">
                        <i className="fa-solid fa-bolt"></i>
                      </div>
                      <div className="session-modal-option-text">
                        <span className="session-modal-option-title">Enable AI Answer Suggestions</span>
                      </div>
                    </div>
                    <label className="settings-toggle">
                      <input 
                        type="checkbox" 
                        checked={enableAnswerSuggestions} 
                        onChange={(e) => setEnableAnswerSuggestions(e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>

                  <div className="session-modal-option-card">
                    <div className="session-modal-option-left">
                      <div className="session-modal-option-icon">
                        <i className="fa-regular fa-file-lines"></i>
                      </div>
                      <div className="session-modal-option-text">
                        <span className="session-modal-option-title">Enable Interview Notetaker</span>
                        <span className="session-modal-option-sub">Captures questions, answers, and feedback automatically.</span>
                      </div>
                    </div>
                    <label className="settings-toggle">
                      <input 
                        type="checkbox" 
                        checked={enableNotetaker} 
                        onChange={(e) => setEnableNotetaker(e.target.checked)} 
                      />
                      <span className="settings-slider"></span>
                    </label>
                  </div>
                </div>

                <div className="session-modal-divider"></div>

                <div 
                  className={`session-modal-consent-row ${hasConsent ? 'checked' : ''}`}
                  onClick={() => setHasConsent(prev => !prev)}
                >
                  <div className="session-modal-consent-checkbox"></div>
                  <span className="session-modal-consent-text">
                    By continuing, you confirm that you have obtained consent from all participants to record and analyze this interview.
                  </span>
                </div>

                <div className="session-modal-actions">
                  <button 
                    className="session-modal-btn-cancel" 
                    onClick={() => { setShowStartSessionModal(false); setHasConsent(false); }}
                    type="button"
                  >
                    Cancel
                  </button>
                  <button 
                    className="session-modal-btn-start" 
                    onClick={() => { 
                      setShowStartSessionModal(false); 
                      setSetupComplete(true); 
                    }}
                    disabled={!hasConsent}
                    type="button"
                  >
                    <i className="fa-solid fa-play" style={{ fontSize: '10px' }}></i> Start Session
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

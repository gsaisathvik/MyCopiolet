/**
 * IPC handlers - bridges renderer with Deepgram.
 * Supports single stream or dual stream (interviewer + candidate).
 */

const { ipcMain, app, desktopCapturer, screen } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { setWindowCaptureExclusion } = require('../win32-capture-exclude');
const {
  createConnection,
  startDeepgramConnection,
  sendAudioChunk,
  stopDeepgramConnection,
} = require('./deepgramService');
const {
  isInterviewQuestion,
  generateAnswer,
  extractQuestionFromOcrText,
  generateNotes,
  generateFeedback,
  generateAiNotes,
} = require('./aiAnswerGenerator');
const { secondsToHMS, persistInterviewSession } = require('./interviewSessionPersist');

function logCapture(msg) {
  try {
    const logPath = path.join(__dirname, '../renderer_error.log');
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] [capture-debug] ${msg}\n`, 'utf8');
  } catch (_) {}
}

let captureWindow = null;
let teleprompterWindow = null;
let isExcludedFromCapture = true;
let topBarWindow = null;

function getCaptureWindow() {
  if (captureWindow && !captureWindow.isDestroyed()) {
    return captureWindow;
  }
  const { BrowserWindow } = require('electron');
  const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.customType === 'copilot-main');
  if (win) captureWindow = win;
  return win;
}

function getTeleprompterWindow() {
  if (teleprompterWindow && !teleprompterWindow.isDestroyed()) {
    return teleprompterWindow;
  }
  const { BrowserWindow } = require('electron');
  const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.customType === 'teleprompter');
  if (win) teleprompterWindow = win;
  return win;
}

function getTopBarWindow() {
  if (topBarWindow && !topBarWindow.isDestroyed()) {
    return topBarWindow;
  }
  const { BrowserWindow } = require('electron');
  const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.customType === 'topbar');
  if (win) topBarWindow = win;
  return win;
}

function safeSend(win, channel, ...args) {
  if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
    try {
      win.webContents.send(channel, ...args);
    } catch (err) {
      console.warn(`[ipcHandlers] Failed to send to channel ${channel}:`, err.message);
    }
  }
}

function setTopBarWindow(win) {
  topBarWindow = win;
}

let persistToken = null;
let persistBaseUrl = null;
let sessionStartMs = null;
let sessionTech = '';
let transcriptEntries = [];
let questionsHistory = [];
let pendingSessionAudio = null;
let currentCaptureMode = '';
let spokenLanguageName = '';
let targetLanguageName = '';
let lastGeneratedNotes = '';
let lastGeneratedAiNotes = '';

let lastAnsweredQuestion = '';
let lastAnsweredTime = 0;

async function handleAudioQuestion(text) {
  if (!text) return;
  const q = text.trim();
  const cleanQ = q.toLowerCase().replace(/[^\w\s]/g, '').trim();
  const now = Date.now();

  if (lastAnsweredQuestion && (now - lastAnsweredTime < 8000)) {
    const cleanLast = lastAnsweredQuestion.toLowerCase().replace(/[^\w\s]/g, '').trim();
    if (cleanQ === cleanLast || cleanQ.includes(cleanLast) || cleanLast.includes(cleanQ)) {
      console.log(`[ai] Duplicate question ignored: "${q}"`);
      return;
    }
  }

  lastAnsweredQuestion = q;
  lastAnsweredTime = now;

  const qTimeSecs = nowSessionSecs();
  sendAiAnswerStart(q);
  const panelErr = (reason) =>
    /timeout|network|ECONNREFUSED/i.test(String(reason?.message || reason))
      ? 'Slow connection. Please check your internet and try again.'
      : 'Failed to generate answer.';
  try {
    const [resA, resB] = await Promise.allSettled([
      generateAnswer(
        q,
        'a',
        (partial) => sendAiAnswer(q, partial, true, 'a'),
        (retryMsg) => sendAiAnswer(q, retryMsg, true, 'a')
      ),
      generateAnswer(
        q,
        'b',
        (partial) => sendAiAnswer(q, partial, true, 'b'),
        (retryMsg) => sendAiAnswer(q, retryMsg, true, 'b')
      ),
    ]);
    const answerA =
      resA.status === 'fulfilled' ? (resA.value || '').trim() : panelErr(resA.reason);
    const answerB =
      resB.status === 'fulfilled' ? (resB.value || '').trim() : panelErr(resB.reason);
    sendAiAnswer(q, answerA, false, 'a');
    sendAiAnswer(q, answerB, false, 'b');
    const aiTimeA = nowSessionSecs();
    transcriptEntries.push({
      speaker: 'ai_a',
      text: answerA,
      time: secondsToHMS(aiTimeA),
      timeSecs: aiTimeA,
    });
    const aiTimeB = nowSessionSecs();
    transcriptEntries.push({
      speaker: 'ai_b',
      text: answerB,
      time: secondsToHMS(aiTimeB),
      timeSecs: aiTimeB,
    });
    questionsHistory.push({
      question: q,
      answerA,
      answerB,
      timeSecs: qTimeSecs,
      status: 'done',
    });
  } catch (err) {
    console.error('[ai] generateAnswer error:', err.message);
    const msg = panelErr(err);
    sendAiAnswer(q, msg, false, 'a');
    sendAiAnswer(q, msg, false, 'b');
    const aiTime = nowSessionSecs();
    transcriptEntries.push(
      {
        speaker: 'ai_a',
        text: msg,
        time: secondsToHMS(aiTime),
        timeSecs: aiTime,
      },
      {
        speaker: 'ai_b',
        text: msg,
        time: secondsToHMS(aiTime),
        timeSecs: aiTime,
      }
    );
    questionsHistory.push({
      question: q,
      answerA: msg,
      answerB: msg,
      timeSecs: qTimeSecs,
      status: 'done',
    });
  }
}

let pkgVersion = '1.0.0';
try {
  pkgVersion = require('../package.json').version || pkgVersion;
} catch (_) {}

function setTeleprompterWindow(win) {
  teleprompterWindow = win;
}

function setInterviewAuth(token, baseUrl) {
  persistToken = token || null;
  persistBaseUrl = baseUrl ? String(baseUrl).replace(/\/$/, '') : null;
}

function nowSessionSecs() {
  return sessionStartMs ? (Date.now() - sessionStartMs) / 1000 : 0;
}

function payloadDateTime() {
  const now = new Date();
  const date = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return { date, time };
}

function mapSpeaker(source) {
  if (source === 'candidate') return 'user';
  if (source === 'interviewer') return 'interviewer';
  return String(source || 'combined');
}

function buildSortedTranscript() {
  return [...transcriptEntries].sort((a, b) => (a.timeSecs || 0) - (b.timeSecs || 0));
}

async function runPersistAndNotify() {
  const audioBuf = pendingSessionAudio;
  pendingSessionAudio = null;

  const durationSeconds = sessionStartMs ? Math.floor((Date.now() - sessionStartMs) / 1000) : 0;
  const sortedTranscript = buildSortedTranscript();
  const questionCount = questionsHistory.length;
  const hasAudio = audioBuf && Buffer.isBuffer(audioBuf) && audioBuf.length > 0;
  const hasTranscript = sortedTranscript.length > 0;

  if (questionCount === 0 && !hasTranscript && !hasAudio) {
    safeSend(getCaptureWindow(), 'session-persist-result', {
      ok: true,
      skipped: true,
      message: 'Nothing to save (no questions, transcript, or recording).',
    });
    return;
  }

  if (!persistToken || !persistBaseUrl) {
    safeSend(getCaptureWindow(), 'session-persist-result', {
      ok: false,
      message: 'Not signed in or API URL missing. Session was not saved.',
    });
    console.error('[interview-persist] missing token or API base URL');
    return;
  }

  // Generate notes if in notetaker mode
  let notes = '';
  let aiNotes = '';
  if (currentCaptureMode === 'notetaker' && hasTranscript) {
    try {
      const fullTranscriptText = sortedTranscript.map(t => t.text).join(' ');
      notes = await generateNotes(fullTranscriptText, spokenLanguageName, targetLanguageName);
      lastGeneratedNotes = notes;

      aiNotes = await generateAiNotes(fullTranscriptText, spokenLanguageName, targetLanguageName);
      lastGeneratedAiNotes = aiNotes;
    } catch (err) {
      console.error('[persist] Failed to generate notes/aiNotes:', err.message);
    }
  }

  const { date, time } = payloadDateTime();
  let techTitle = sessionTech && sessionTech.trim() ? sessionTech.trim().slice(0, 120) : '';
  if (currentCaptureMode === 'notetaker' && (!techTitle || techTitle === 'Notetaker Session')) {
    techTitle = 'default';
  }
  const title =
    techTitle ||
    questionsHistory[0]?.question?.slice(0, 120) ||
    undefined;

  const payload = {
    date,
    time,
    version: `v${pkgVersion}`,
    name: undefined,
    notes: notes || undefined,
    aiNotes: aiNotes || undefined,
    targetLanguage: targetLanguageName || undefined,
    questions: questionsHistory.map((q) => ({
      question: q.question,
      answerA: q.answerA ?? null,
      answerB: q.answerB ?? null,
      time: secondsToHMS(q.timeSecs || 0),
      timeSecs: q.timeSecs || 0,
      status: q.status || 'done',
    })),
    transcript: sortedTranscript.map((t) => ({
      speaker: t.speaker,
      text: t.text,
      time: secondsToHMS(t.timeSecs || 0),
      timeSecs: t.timeSecs || 0,
    })),
  };

  try {
    await persistInterviewSession({
      baseUrl: persistBaseUrl,
      token: persistToken,
      tech: sessionTech || 'Interview',
      title,
      durationSeconds,
      questionCount,
      rating: 0,
      payload,
      audioBuffer: hasAudio ? audioBuf : null,
      audioFileName: 'session.webm',
    });
    safeSend(getCaptureWindow(), 'session-persist-result', {
      ok: true,
      message: 'Session saved to Past Sessions.',
    });
  } catch (err) {
    const msg = err?.message || 'Failed to save session.';
    safeSend(getCaptureWindow(), 'session-persist-result', { ok: false, message: msg });
  }
}

function setCaptureWindow(win) {
  captureWindow = win;
}

function sendTranscript(source, text, isFinal = true) {
  if (isFinal && text && String(text).trim() && sessionStartMs) {
    const timeSecs = nowSessionSecs();
    transcriptEntries.push({
      speaker: mapSpeaker(source),
      text: String(text).trim(),
      time: secondsToHMS(timeSecs),
      timeSecs,
    });
  }
  safeSend(getCaptureWindow(), 'transcript', { source, text, isFinal });
}

function sendAiAnswerStart(question) {
  safeSend(getCaptureWindow(), 'ai-answer-start', { question });
  safeSend(getTopBarWindow(), 'ai-answer-start', { question });
  safeSend(getTeleprompterWindow(), 'ai-answer-start', { question });
}

function sendAiAnswer(question, answer, isStreaming = false, panel = 'a') {
  safeSend(getCaptureWindow(), 'ai-answer', { question, answer, isStreaming, panel });
  safeSend(getTopBarWindow(), 'ai-answer', { question, answer, isStreaming, panel });
  safeSend(getTeleprompterWindow(), 'ai-answer', { question, answer, isStreaming, panel });
}

async function runPowerShellCaptureOcr() {
  const capWin = getCaptureWindow();
  const teleWin = getTeleprompterWindow();
  const topWin = getTopBarWindow();

  const overlayVisible = capWin && !capWin.isDestroyed() && capWin.isVisible();
  const teleprompterVisible = teleWin && !teleWin.isDestroyed() && teleWin.isVisible();
  const topbarVisible = topWin && !topWin.isDestroyed() && topWin.isVisible();

  const hideOverlay = overlayVisible;
  const hideTeleprompter = teleprompterVisible;
  const hideTopbar = topbarVisible;

  try {
    if (hideOverlay) {
      capWin.hide();
    }
    if (hideTeleprompter) {
      teleWin.setOpacity(0);
    }
    if (hideTopbar) {
      topWin.setOpacity(0);
    }

    // Wait a tiny bit (80ms) for OS window manager to register the opacity change and redraw the screen before capture
    await new Promise((resolve) => setTimeout(resolve, 80));

    const uniqueId = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const tempScriptPath = path.join(app.getPath('temp'), `ocr_capture_${uniqueId}.ps1`);

    const psScript = `param(
    [int]$ourProcessId
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class Win32 {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool IsWindowVisible(IntPtr hWnd);
}
"@ -ErrorAction SilentlyContinue

$tempFile = [System.IO.Path]::GetTempFileName() + ".jpg"

function Await-WinRT {
    param(
        [Parameter(Mandatory=$true)]
        $WinRtTask,
        [Parameter(Mandatory=$true)]
        [Type]$ResultType
    )
    $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | 
        Where-Object { 
            $_.Name -eq 'AsTask' -and 
            $_.GetParameters().Count -eq 1 -and 
            $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' 
        })[0]
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
}

try {
    # Find active background window bounds
    $hwnd = [Win32]::GetForegroundWindow()
    $targetRect = $null
    $attempts = 0

    while ($hwnd -ne [IntPtr]::Zero -and $attempts -lt 200) {
        if ([Win32]::IsWindowVisible($hwnd)) {
            $processId = 0
            [Win32]::GetWindowThreadProcessId($hwnd, [ref]$processId) | Out-Null
            
            $proc = Get-Process -Id $processId -ErrorAction SilentlyContinue
            $procName = if ($proc) { $proc.ProcessName.ToLower() } else { "" }
            
            $sbTitle = New-Object System.Text.StringBuilder 512
            [Win32]::GetWindowText($hwnd, $sbTitle, $sbTitle.Capacity) | Out-Null
            $title = $sbTitle.ToString().Trim()

            $sbClass = New-Object System.Text.StringBuilder 256
            [Win32]::GetClassName($hwnd, $sbClass, $sbClass.Capacity) | Out-Null
            $className = $sbClass.ToString().Trim()

            if ($processId -ne $ourProcessId -and 
                $procName -notmatch '^(zoom|teams|discord|webex|skype|slack|obs64|obs|camtasia|snagit|screenrecorder)$' -and
                $className -notmatch '^(Shell_TrayWnd|Progman|WorkerW|Button|ComboLBox|KeyboardLayoutWindow)$' -and
                $title -and 
                $title -notmatch '^(Default IME|MSCTFIME UI|Chrome Legacy Window)$' -and
                $title -notmatch '(Zoom Meeting|Zoom Video|Zoom Floating Video|Microsoft Teams.*|Discord.*|Skype.*|Slack.*|Webex.*|OBS.*)') {
                
                $rect = New-Object Win32+RECT
                if ([Win32]::GetWindowRect($hwnd, [ref]$rect)) {
                    $width = $rect.Right - $rect.Left
                    $height = $rect.Bottom - $rect.Top
                    if ($width -gt 200 -and $height -gt 200) {
                        $targetRect = $rect
                        break
                    }
                }
            }
        }
        $hwnd = [Win32]::GetWindow($hwnd, 2)
        $attempts++
    }

    # 1. Capture screen
    $screen = [System.Windows.Forms.Screen]::PrimaryScreen
    $bounds = $screen.Bounds
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bitmap.Save($tempFile, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    $graphics.Dispose()
    $bitmap.Dispose()

    # Signal that screenshot is captured
    Write-Output "SCREENSHOT_CAPTURED"

    # Load WinRT assemblies
    [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
    [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
    [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime] | Out-Null

    # Open file with WinRT StorageFile
    $storageFile = Await-WinRT -WinRtTask ([Windows.Storage.StorageFile]::GetFileFromPathAsync($tempFile)) -ResultType ([Windows.Storage.StorageFile])
    $stream = Await-WinRT -WinRtTask ($storageFile.OpenReadAsync()) -ResultType ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    $decoder = Await-WinRT -WinRtTask ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) -ResultType ([Windows.Graphics.Imaging.BitmapDecoder])
    $softwareBitmap = Await-WinRT -WinRtTask ($decoder.GetSoftwareBitmapAsync()) -ResultType ([Windows.Graphics.Imaging.SoftwareBitmap])

    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($engine) {
        $ocrResult = Await-WinRT -WinRtTask ($engine.RecognizeAsync($softwareBitmap)) -ResultType ([Windows.Media.Ocr.OcrResult])
        
        # Extract all words with coordinates to reconstruct line-by-line horizontally
        $words = @()
        foreach ($line in $ocrResult.Lines) {
            foreach ($word in $line.Words) {
                # Determine if we should filter by targetRect bounds (only on primary monitor)
                $filterByBounds = $false
                if ($targetRect -ne $null) {
                    $screen = [System.Windows.Forms.Screen]::PrimaryScreen
                    $bounds = $screen.Bounds
                    if ($targetRect.Left -ge -15 -and $targetRect.Right -le ($bounds.Width + 15) -and
                        $targetRect.Top -ge -15 -and $targetRect.Bottom -le ($bounds.Height + 15)) {
                        $filterByBounds = $true
                    }
                }
                
                if ($filterByBounds) {
                    if ($word.BoundingRect.X -lt ($targetRect.Left - 5) -or 
                        $word.BoundingRect.X -gt ($targetRect.Right + 5) -or 
                        $word.BoundingRect.Y -lt ($targetRect.Top + 80) -or 
                        $word.BoundingRect.Y -gt ($targetRect.Bottom - 10)) {
                        continue
                    }
                }
                $words += [PSCustomObject]@{
                    Text = $word.Text
                    X = $word.BoundingRect.X
                    Y = $word.BoundingRect.Y
                    Height = $word.BoundingRect.Height
                }
            }
        }

        $ocrText = ""
        if ($words.Count -gt 0) {
            $sortedWords = $words | Sort-Object Y, X
            $lines = @()
            $currentLine = @()
            $lastY = -1

            foreach ($w in $sortedWords) {
                if ($lastY -eq -1) {
                    $currentLine += $w
                    $lastY = $w.Y
                } elseif ([Math]::Abs($w.Y - $lastY) -le ($w.Height * 0.7)) {
                    $currentLine += $w
                } else {
                    $lines += ,($currentLine | Sort-Object X)
                    $currentLine = @($w)
                    $lastY = $w.Y
                }
            }
            if ($currentLine.Count -gt 0) {
                $lines += ,($currentLine | Sort-Object X)
            }

            foreach ($line in $lines) {
                $lineText = ($line | ForEach-Object { $_.Text }) -join " "
                $ocrText += $lineText + "\`r\`n"
            }
        }

        Write-Output "OCR_START"
        Write-Output $ocrText
        Write-Output "OCR_END"
    } else {
        Write-Output "No OCR engine found"
    }
} catch {
    Write-Error $_.Exception.Message
} finally {
    if (Test-Path $tempFile) {
        Remove-Item $tempFile -Force
    }
}
`;

    fs.writeFileSync(tempScriptPath, psScript, 'utf8');

    return new Promise((resolve, reject) => {
      const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tempScriptPath, process.pid.toString()]);
      let stdout = '';
      let stderr = '';
      let windowsRestored = false;

      function restoreWindows() {
        if (windowsRestored) return;
        windowsRestored = true;
        const capWin = getCaptureWindow();
        const teleWin = getTeleprompterWindow();
        const topWin = getTopBarWindow();
        if (hideOverlay && capWin && !capWin.isDestroyed()) {
          capWin.showInactive();
        }
        if (hideTeleprompter && teleWin && !teleWin.isDestroyed()) {
          teleWin.setOpacity(1);
        }
        if (hideTopbar && topWin && !topWin.isDestroyed()) {
          topWin.setOpacity(1);
        }
      }

      child.stdout.on('data', (data) => {
        const str = data.toString();
        stdout += str;
        if (str.includes('SCREENSHOT_CAPTURED')) {
          restoreWindows();
        }
      });

      child.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      child.on('close', (code) => {
        restoreWindows();

        try {
          if (fs.existsSync(tempScriptPath)) fs.unlinkSync(tempScriptPath);
        } catch (err) {
          console.error('[ocr-win] Failed to cleanup temp script:', err.message);
        }

        if (code !== 0) {
          reject(new Error(`PowerShell exited with code ${code}: ${stderr}`));
          return;
        }

        const match = stdout.match(/OCR_START\r?\n([\s\S]*?)\r?\nOCR_END/);
        if (match) {
          resolve(match[1].trim());
        } else {
          resolve('');
        }
      });
    });
  } catch (err) {
    const capWin = getCaptureWindow();
    const teleWin = getTeleprompterWindow();
    const topWin = getTopBarWindow();
    if (hideOverlay && capWin && !capWin.isDestroyed()) {
      capWin.showInactive();
    }
    if (hideTeleprompter && teleWin && !teleWin.isDestroyed()) {
      teleWin.setOpacity(1);
      setWindowCaptureExclusion(teleWin, isExcludedFromCapture);
    }
    if (hideTopbar && topWin && !topWin.isDestroyed()) {
      topWin.setOpacity(1);
      setWindowCaptureExclusion(topWin, isExcludedFromCapture);
    }
    throw err;
  }
}

async function captureDesktopScreenshotFallback() {
  const capWin = getCaptureWindow();
  const teleWin = getTeleprompterWindow();
  const topWin = getTopBarWindow();

  const overlayVisible = capWin && !capWin.isDestroyed() && capWin.isVisible();
  const teleprompterVisible = teleWin && !teleWin.isDestroyed() && teleWin.isVisible();
  const topbarVisible = topWin && !topWin.isDestroyed() && topWin.isVisible();

  const hideOverlay = overlayVisible;
  const hideTeleprompter = teleprompterVisible;
  const hideTopbar = topbarVisible;

  try {
    if (hideOverlay) {
      capWin.hide();
    }
    if (hideTeleprompter) {
      teleWin.setOpacity(0);
    }
    if (hideTopbar) {
      topWin.setOpacity(0);
    }

    await new Promise((resolve) => setTimeout(resolve, 150));

    const primaryDisplay = screen.getPrimaryDisplay();
    const { width, height } = primaryDisplay.size;
    const scaleFactor = primaryDisplay.scaleFactor || 1;
    const captureWidth = Math.round(width * scaleFactor);
    const captureHeight = Math.round(height * scaleFactor);

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: captureWidth, height: captureHeight },
    });

    if (sources && sources.length > 0) {
      const primaryScreen = sources[0];
      const thumbnail = primaryScreen.thumbnail;
      if (thumbnail && !thumbnail.isEmpty()) {
        return thumbnail.toJPEG(90);
      }
    }
  } catch (err) {
    console.error('[ipcHandlers] captureDesktopScreenshotFallback error:', err);
  } finally {
    const capWin = getCaptureWindow();
    const teleWin = getTeleprompterWindow();
    const topWin = getTopBarWindow();
    if (hideOverlay && capWin && !capWin.isDestroyed()) {
      capWin.showInactive();
    }
    if (hideTeleprompter && teleWin && !teleWin.isDestroyed()) {
      teleWin.setOpacity(1);
    }
    if (hideTopbar && topWin && !topWin.isDestroyed()) {
      topWin.setOpacity(1);
    }
  }
  return null;
}

async function performCaptureAndOcr() {
  if (process.platform === 'win32') {
    try {
      logCapture('Running runPowerShellCaptureOcr...');
      const text = await runPowerShellCaptureOcr();
      logCapture(`runPowerShellCaptureOcr returned text length: ${text?.length}`);
      if (text !== null && text !== undefined) {
        try {
          fs.writeFileSync(path.join(__dirname, '../debug_ocr.txt'), text, 'utf8');
        } catch (_) {}
        return text;
      }
    } catch (err) {
      logCapture(`runPowerShellCaptureOcr threw error: ${err.message}`);
    }
  }

  try {
    logCapture('Running Tesseract fallback...');
    const imageBuffer = await captureDesktopScreenshotFallback();
    if (imageBuffer) {
      logCapture('Tesseract fallback: captured screenshot buffer successfully');
      const { createWorker } = require('tesseract.js');
      logCapture('Creating Tesseract worker...');
      const worker = await createWorker('eng', 1, {
        langPath: path.join(__dirname, '..'), // Folder containing eng.traineddata
        cachePath: path.join(__dirname, '..'),
      });
      logCapture('Running Tesseract recognition...');
      const result = await worker.recognize(imageBuffer);
      await worker.terminate();
      const text = result.data?.text || '';
      logCapture(`Tesseract completed. Text length: ${text?.length}`);
      try {
        fs.writeFileSync(path.join(__dirname, '../debug_ocr.txt'), text, 'utf8');
      } catch (_) {}
      return text;
    } else {
      logCapture('Tesseract fallback: failed to capture screenshot buffer');
    }
  } catch (err) {
    logCapture(`Tesseract fallback failed: ${err.message}`);
  }
  return '';
}

function deduplicateQuestions(text) {
  if (!text) return '';
  const lines = text.split('\n');
  const seen = new Set();
  const result = [];

  for (let line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    
    // Normalize string for comparison: lowercase, remove non-alphanumeric, collapse spaces
    const normalized = trimmed.toLowerCase()
      .replace(/^[0-9]+[\.\-\s]*/, '') // Remove leading numbers (e.g. "2. what is..." -> "what is...")
      .replace(/[^\w\s]/g, '')         // Remove punctuation
      .replace(/\s+/g, ' ')            // Normalize whitespace
      .trim();

    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(trimmed);
    }
  }

  return result.join('\n');
}

function setupIpcHandlers() {
  let audioChunkCount = 0;
  let interviewerConn = null;
  let candidateConn = null;

  ipcMain.on('toggle-screen-share-visibility', () => {
    isExcludedFromCapture = !isExcludedFromCapture;
  });

  ipcMain.on('interview-session-meta', (_, meta) => {
    if (meta && typeof meta.tech === 'string') {
      sessionTech = meta.tech.trim();
    }
  });

  ipcMain.on('interview-session-audio', (_, data) => {
    pendingSessionAudio = toBuffer(data);
  });

  ipcMain.on('prepare-capture', async (_, mode) => {
    if (!process.env.DEEPGRAM_API_KEY) {
      safeSend(getCaptureWindow(), 'capture-error', 'Set DEEPGRAM_API_KEY in .env');
      return;
    }
    safeSend(getCaptureWindow(), 'do-capture', mode);
  });

  const BATCH_CHUNKS = 2;
  const BATCH_FLUSH_MS = 180;
  const interviewerBuf = [];
  const candidateBuf = [];
  let interviewerFlushTimer = null;
  let candidateFlushTimer = null;

  function flushInterviewer() {
    interviewerFlushTimer = null;
    if (interviewerBuf.length === 0 || !interviewerConn?.send) return;
    const combined = Buffer.concat(interviewerBuf.splice(0, interviewerBuf.length));
    if (combined.length > 0) interviewerConn.send(combined);
  }

  function flushCandidate() {
    candidateFlushTimer = null;
    if (candidateBuf.length === 0 || !candidateConn?.send) return;
    const combined = Buffer.concat(candidateBuf.splice(0, candidateBuf.length));
    if (combined.length > 0) candidateConn.send(combined);
  }

  ipcMain.on('audio-chunk', (_, data) => {
    const buffer = toBuffer(data);
    if (buffer && buffer.length > 0) {
      audioChunkCount++;
      sendAudioChunk(buffer);
    }
  });

  ipcMain.on('audio-chunk-interviewer', (_, data) => {
    const buffer = toBuffer(data);
    if (!buffer || buffer.length === 0 || !interviewerConn?.send) return;
    interviewerBuf.push(buffer);
    if (interviewerBuf.length >= BATCH_CHUNKS) {
      flushInterviewer();
    } else if (!interviewerFlushTimer) {
      interviewerFlushTimer = setTimeout(flushInterviewer, BATCH_FLUSH_MS);
    }
  });

  ipcMain.on('audio-chunk-candidate', (_, data) => {
    const buffer = toBuffer(data);
    if (!buffer || buffer.length === 0 || !candidateConn?.send) return;
    candidateBuf.push(buffer);
    if (candidateBuf.length >= BATCH_CHUNKS) {
      flushCandidate();
    } else if (!candidateFlushTimer) {
      candidateFlushTimer = setTimeout(flushCandidate, BATCH_FLUSH_MS);
    }
  });

  ipcMain.on('capture-started', async (_, sampleRate, mode, languageCode, targetLanguageCode, spokenLanguage, targetLanguage) => {
    const rate = sampleRate || 44100;

    transcriptEntries = [];
    questionsHistory = [];
    pendingSessionAudio = null;
    sessionStartMs = Date.now();
    currentCaptureMode = mode || '';
    spokenLanguageName = spokenLanguage || '';
    targetLanguageName = targetLanguage || '';
    lastGeneratedNotes = '';
    lastGeneratedAiNotes = '';

    if (mode === 'both') {
      interviewerConn = await createConnection(
        'interviewer',
        rate,
        async (text, isFinal) => {
          if (text) {
            sendTranscript('interviewer', text, isFinal);
            if (isFinal && isInterviewQuestion(text)) {
              handleAudioQuestion(text);
            }
          }
        },
        (err) => console.error('[deepgram] interviewer error:', err ? (err.message || err) : 'unknown error')
      );
      candidateConn = await createConnection(
        'candidate',
        rate,
        async (text, isFinal) => {
          if (text) {
            sendTranscript('candidate', text, isFinal);
          }
        },
        (err) => console.error('[deepgram] candidate error:', err ? (err.message || err) : 'unknown error')
      );

      if (!interviewerConn || !candidateConn) {
        safeSend(getCaptureWindow(), 'capture-error', 'Failed to start Deepgram');
        return;
      }
    } else {
      const started = await startDeepgramConnection(
        rate,
        async (text, isFinal) => {
          if (text) {
            sendTranscript('combined', text, isFinal);
            if (mode !== 'notetaker' && isFinal && isInterviewQuestion(text)) {
              handleAudioQuestion(text);
            }
          }
        },
        (err) => console.error('[deepgram] error:', err ? (err.message || err) : 'unknown error'),
        () => {},
        languageCode
      );
      if (!started) {
        safeSend(getCaptureWindow(), 'capture-error', 'Failed to start Deepgram');
        return;
      }
    }

    safeSend(getCaptureWindow(), 'capture-started', mode);
    safeSend(getTopBarWindow(), 'capture-started', mode);
  });

  ipcMain.on('capture-stopped', async () => {
    audioChunkCount = 0;
    if (interviewerFlushTimer) clearTimeout(interviewerFlushTimer);
    if (candidateFlushTimer) clearTimeout(candidateFlushTimer);
    interviewerBuf.length = 0;
    candidateBuf.length = 0;
    if (interviewerConn?.stop) {
      await interviewerConn.stop();
      interviewerConn = null;
    }
    if (candidateConn?.stop) {
      await candidateConn.stop();
      candidateConn = null;
    }
    await stopDeepgramConnection();

    await runPersistAndNotify();
    sessionStartMs = null;

    safeSend(getCaptureWindow(), 'capture-stopped');
    safeSend(getTopBarWindow(), 'capture-stopped');
  });

  ipcMain.on('capture-error', (_, msg) => {
    safeSend(getCaptureWindow(), 'capture-error', msg || 'Capture failed');
  });

  ipcMain.on('teleprompter-capture-request', async (event) => {
    logCapture('teleprompter-capture-request received');
    try {
      logCapture('Calling performCaptureAndOcr...');
      const ocrText = await performCaptureAndOcr();
      logCapture(`performCaptureAndOcr completed. Raw text length: ${ocrText?.length}`);
      if (ocrText && ocrText.trim()) {
        logCapture('Extracting active question from OCR...');
        const extracted = await extractQuestionFromOcrText(ocrText);
        logCapture(`Extracted question: "${extracted}"`);
        const deduplicated = deduplicateQuestions(extracted);
        logCapture(`Deduplicated question: "${deduplicated}"`);
        if (!event.sender.isDestroyed()) {
          event.sender.send('captured-question', deduplicated || null);
        }
        return;
      } else {
        logCapture('performCaptureAndOcr returned empty/null text');
      }
    } catch (err) {
      logCapture(`Capture/OCR failed: ${err.message}\nStack: ${err.stack}`);
      console.error('[teleprompter-capture] Background screenshot capture / OCR failed:', err);
    }

    if (!event.sender.isDestroyed()) {
      event.sender.send('captured-question', null);
    }
  });

  ipcMain.on('current-question-response', (event, questionText) => {
    if (!event.sender.isDestroyed()) {
      event.sender.send('captured-question', questionText);
    }
  });

  ipcMain.on('teleprompter-generate-answer', async (event, question, mode = 'normal') => {
    logCapture(`teleprompter-generate-answer received. question: "${question.slice(0, 50)}...", mode: "${mode}"`);
    try {
      await generateAnswer(
        question,
        'a', // Panel A prompt
        (partial) => {
          if (!event.sender.isDestroyed()) {
            logCapture(`teleprompter-generate-answer yielding chunk length: ${partial.length}`);
            event.reply('teleprompter-answer-chunk', { answer: partial, isStreaming: true });
          }
        },
        null,
        mode
      );
      if (!event.sender.isDestroyed()) {
        logCapture('teleprompter-generate-answer generation complete');
        event.reply('teleprompter-answer-chunk', { answer: '', isStreaming: false });
      }
    } catch (err) {
      logCapture(`teleprompter-generate-answer generation failed: ${err.message}`);
      console.error('[teleprompter-ai] Error generating answer:', err.message);
      if (!event.sender.isDestroyed()) {
        event.reply('teleprompter-answer-chunk', { answer: 'Failed to generate answer: ' + err.message, isStreaming: false });
      }
    }
  });

  ipcMain.on('topbar-capture-request', async (event, mode = 'normal') => {
    try {
      console.log('[topbar-capture] Hiding windows and capturing screenshot...');
      const ocrText = await performCaptureAndOcr();
      console.log('[topbar-capture] OCR completed. Extracted raw text length:', ocrText.length);
      if (ocrText && ocrText.trim()) {
        console.log('[topbar-capture] Extracting active question from OCR text...');
        const extracted = await extractQuestionFromOcrText(ocrText);
        console.log('[topbar-capture] Extracted question text:', extracted);
        const deduplicated = deduplicateQuestions(extracted);
        console.log('[topbar-capture] Deduplicated question text:', deduplicated);
        if (!event.sender.isDestroyed()) {
          event.sender.send('captured-question', deduplicated || null);
        }
        return;
      }
    } catch (err) {
      console.error('[topbar-capture] Background screenshot capture / OCR failed:', err);
    }

    if (!event.sender.isDestroyed()) {
      event.sender.send('captured-question', null);
    }
  });

  ipcMain.on('topbar-generate-answer', async (event, question, mode = 'normal') => {
    try {
      await generateAnswer(
        question,
        'a', // Panel A prompt
        (partial) => {
          if (!event.sender.isDestroyed()) {
            event.reply('topbar-answer-chunk', { answer: partial, isStreaming: true });
          }
        },
        null,
        mode
      );
      if (!event.sender.isDestroyed()) {
        event.reply('topbar-answer-chunk', { answer: '', isStreaming: false });
      }
    } catch (err) {
      console.error('[topbar-ai] Error generating answer:', err.message);
      if (!event.sender.isDestroyed()) {
        event.reply('topbar-answer-chunk', { answer: 'Failed to generate answer: ' + err.message, isStreaming: false });
      }
    }
  });

  ipcMain.on('topbar-resize-request', (event, mode) => {
    const topWin = getTopBarWindow();
    if (!topWin || topWin.isDestroyed()) return;
    if (mode === 'topbar-idle') {
      topWin.setSize(1000, 45);
    } else if (mode === 'topbar-active') {
      topWin.setSize(1000, 550);
    }
  });

  ipcMain.on('topbar-toggle-listening', () => {
    safeSend(getCaptureWindow(), 'topbar-toggle-listening-trigger');
  });

  ipcMain.on('topbar-timer-update', (_, timerText) => {
    safeSend(getTopBarWindow(), 'topbar-timer-update', timerText);
  });

  ipcMain.handle('generate-notes', async (event, { transcript, spokenLanguage, targetLanguage }) => {
    if (lastGeneratedNotes) {
      const notes = lastGeneratedNotes;
      lastGeneratedNotes = '';
      return { ok: true, notes };
    }
    try {
      const notes = await generateNotes(transcript, spokenLanguage, targetLanguage);
      return { ok: true, notes };
    } catch (err) {
      console.error('[generate-notes] error:', err.message);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('generate-ai-notes', async (event, { transcript, spokenLanguage, targetLanguage }) => {
    if (lastGeneratedAiNotes) {
      const notes = lastGeneratedAiNotes;
      lastGeneratedAiNotes = '';
      return { ok: true, notes };
    }
    try {
      const notes = await generateAiNotes(transcript, spokenLanguage, targetLanguage);
      return { ok: true, notes };
    } catch (err) {
      console.error('[generate-ai-notes] error:', err.message);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('notetaker-chat-ask', async (event, { question }) => {
    try {
      const answer = await generateAnswer(question, 'a', null, null, 'improvise');
      return { ok: true, answer };
    } catch (err) {
      console.error('[notetaker-chat] Error:', err.message);
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('teleprompter-save-question', async (event, { text, content, type }) => {
    if (!persistToken || !persistBaseUrl) {
      throw new Error('Not logged in.');
    }
    const res = await fetch(`${persistBaseUrl}/api/teleprompter/questions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${persistToken}`,
      },
      body: JSON.stringify({ text, content, type }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error?.message || `Server error ${res.status}`);
    }
    return await res.json();
  });

  ipcMain.handle('teleprompter-save-version', async (event, { questionId, content, type }) => {
    if (!persistToken || !persistBaseUrl) {
      throw new Error('Not logged in.');
    }
    const res = await fetch(`${persistBaseUrl}/api/teleprompter/questions/${questionId}/versions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${persistToken}`,
      },
      body: JSON.stringify({ content, type }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error?.message || `Server error ${res.status}`);
    }
    return await res.json();
  });

  ipcMain.handle('teleprompter-get-questions', async () => {
    if (!persistToken || !persistBaseUrl) {
      throw new Error('Not logged in.');
    }
    const res = await fetch(`${persistBaseUrl}/api/teleprompter/questions`, {
      headers: {
        Authorization: `Bearer ${persistToken}`,
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error?.message || `Server error ${res.status}`);
    }
    return await res.json();
  });

  ipcMain.handle('teleprompter-get-question-detail', async (event, questionId) => {
    if (!persistToken || !persistBaseUrl) {
      throw new Error('Not logged in.');
    }
    const res = await fetch(`${persistBaseUrl}/api/teleprompter/questions/${questionId}`, {
      headers: {
        Authorization: `Bearer ${persistToken}`,
      },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error?.message || `Server error ${res.status}`);
    }
    return await res.json();
  });
}

function toBuffer(data) {
  if (data == null) return null;
  if (Buffer.isBuffer(data)) return data;
  
  try {
    if (data instanceof ArrayBuffer) {
      return Buffer.from(new Uint8Array(data));
    }
    if (data instanceof Uint8Array || data instanceof Int16Array || data instanceof Float32Array) {
      return Buffer.from(data.buffer, data.byteOffset || 0, data.byteLength);
    }
    if (data && typeof data === 'object' && data.byteLength !== undefined) {
      if (data.buffer instanceof ArrayBuffer) {
        return Buffer.from(data.buffer, data.byteOffset || 0, data.byteLength);
      }
      return Buffer.from(Uint8Array.from(data));
    }
    return Buffer.from(data);
  } catch (e) {
    console.error('[toBuffer] Error converting data to Buffer:', e);
    return null;
  }
}

function getBackgroundWindowTitle() {
  const psScript = `
$code = @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class Win32 {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
Add-Type -TypeDefinition $code -ErrorAction Stop

$teleprompterHwnd = [Win32]::GetForegroundWindow()
$hwnd = $teleprompterHwnd
$attempts = 0
$resultObj = $null
$bgHwnd = [IntPtr]::Zero

while ($hwnd -ne [IntPtr]::Zero -and $attempts -lt 100 -and $null -eq $resultObj) {
    $sb = New-Object System.Text.StringBuilder 512
    $len = [Win32]::GetWindowText($hwnd, $sb, $sb.Capacity)
    $title = $sb.ToString()
    
    $processId = 0
    [Win32]::GetWindowThreadProcessId($hwnd, [ref]$processId) | Out-Null
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    $procName = if ($process) { $process.ProcessName } else { "" }

    if ($title -and $procName -match "chrome|msedge|brave|firefox|opera|safari|iexplore|notepad") {
        if ($title -notmatch '^(Default IME|MSCTFIME UI|Chrome Legacy Window|ConfPopup.*|New Tab|Google|YouTube|Untitled|New Document)$') {
            $bgHwnd = $hwnd
            $resultObj = @{ Process = $procName; Title = $title }
        }
    }
    $hwnd = [Win32]::GetWindow($hwnd, 2)
    $attempts++
}

$clipText = ""
if ($bgHwnd -ne [IntPtr]::Zero) {
    # Bring the background window to the foreground, copy, and restore teleprompter
    [Win32]::SetForegroundWindow($bgHwnd) | Out-Null
    Start-Sleep -Milliseconds 150
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.SendKeys]::SendWait("^c")
        Start-Sleep -Milliseconds 150
        $clipText = [System.Windows.Forms.Clipboard]::GetText()
    } catch {}
    [Win32]::SetForegroundWindow($teleprompterHwnd) | Out-Null
}

if ($resultObj) {
    if ($clipText -and $clipText.Trim()) {
        $resultObj.Clipboard = $clipText.Trim()
    }
    Write-Output "JSON_START"
    $resultObj | ConvertTo-Json -Compress
    Write-Output "JSON_END"
} else {
    Write-Output "No resultObj found"
}
`;

  const uniqueId = `${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  const tempFilePath = path.join(app.getPath('temp'), `temp_script_${uniqueId}.ps1`);
  fs.writeFileSync(tempFilePath, psScript, 'utf8');

  return new Promise((resolve) => {
    const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tempFilePath]);
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    child.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    child.on('close', (code) => {
      try {
        if (fs.existsSync(tempFilePath)) {
          fs.unlinkSync(tempFilePath);
        }
      } catch (err) {
        console.error('[ipcHandlers] Failed to delete temp file:', err);
      }

      if (code !== 0) {
        console.error('[ipcHandlers] PowerShell exited with code:', code, 'stderr:', stderr);
        resolve(null);
        return;
      }

      try {
        const match = stdout.match(/JSON_START\r?\n([\s\S]*?)\r?\nJSON_END/);
        if (match) {
          resolve(JSON.parse(match[1].trim()));
        } else {
          resolve(null);
        }
      } catch (e) {
        resolve(null);
      }
    });
  });
}

function cleanTitle(title) {
  if (!title) return '';
  let clean = title.replace(/\0/g, '').replace(/^\*/, '').trim();
  
  const suffixes = [
    / - Google Search$/i,
    / - Bing Search$/i,
    / - DuckDuckGo Search$/i,
    / - Yahoo Search$/i,
    / - Google Chrome$/i,
    / - Microsoft Edge$/i,
    / - Brave$/i,
    / - Mozilla Firefox$/i,
    / - Opera$/i,
    / - YouTube$/i,
    / - Slack$/i,
    / - Discord$/i,
    / \| WhatsApp$/i,
    / - Search$/i,
    / - Notepad$/i,
    / - Notepad\+\+$/i,
  ];

  let prev = '';
  while (clean !== prev) {
    prev = clean;
    for (const pattern of suffixes) {
      clean = clean.replace(pattern, '').trim();
    }
  }
  
  return clean;
}

module.exports = {
  setupIpcHandlers,
  setCaptureWindow,
  setInterviewAuth,
  setTeleprompterWindow,
  setTopBarWindow,
};

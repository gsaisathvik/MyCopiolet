/**
 * Persist live interview sessions to the same API as the web Live Interview Panel.
 * Runs in the main process to avoid browser CORS.
 */

function secondsToHMS(totalSecs) {
  const s = Math.max(0, Math.floor(Number(totalSecs) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return [h, m, sec].map((n) => String(n).padStart(2, '0')).join(':');
}

function logFailure(label, status, bodySnippet) {
  const snippet = (bodySnippet || '').slice(0, 500);
  console.error(`[interview-persist] ${label} failed`, { status, bodySnippet: snippet });
}

async function readErrorSnippet(res) {
  try {
    const t = await res.text();
    return t || '';
  } catch (_) {
    return '';
  }
}

/**
 * @param {object} opts
 * @param {string} opts.baseUrl - API origin, no trailing slash
 * @param {string} opts.token - JWT
 * @param {string} opts.tech
 * @param {string} [opts.title]
 * @param {number} opts.durationSeconds
 * @param {number} opts.questionCount
 * @param {object} opts.payload - date, time, version, name, questions, transcript
 * @param {Buffer|null} [opts.audioBuffer]
 * @param {string} [opts.audioFileName]
 */
async function persistInterviewSession(opts) {
  const {
    baseUrl,
    token,
    tech,
    title,
    durationSeconds,
    questionCount,
    rating = 0,
    payload,
    audioBuffer,
    audioFileName = 'session.webm',
  } = opts;

  if (!baseUrl || !token) {
    throw new Error('Missing API base URL or auth token.');
  }

  const createUrl = `${baseUrl}/api/interview-panel-sessions`;
  const body = {
    tech: tech || 'Interview',
    title: title || undefined,
    durationSeconds: Math.max(0, Math.floor(durationSeconds || 0)),
    durationDisplay: secondsToHMS(durationSeconds || 0),
    questionCount: Math.max(0, Math.floor(questionCount || 0)),
    rating,
    payload,
  };

  const createRes = await fetch(createUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  if (createRes.status === 401) {
    const snip = await readErrorSnippet(createRes);
    logFailure('POST create session', createRes.status, snip);
    throw new Error('Session expired. Please sign in again.');
  }

  if (!createRes.ok) {
    const snip = await readErrorSnippet(createRes);
    logFailure('POST create session', createRes.status, snip);
    throw new Error(`Could not save session (${createRes.status}).`);
  }

  let createJson;
  try {
    createJson = await createRes.json();
  } catch (_) {
    createJson = null;
  }
  const sessionId = createJson?.session?.id;
  if (!sessionId) {
    logFailure('POST create session', createRes.status, JSON.stringify(createJson));
    throw new Error('Invalid response: missing session id.');
  }

  if (audioBuffer && Buffer.isBuffer(audioBuffer) && audioBuffer.length > 0) {
    const audioUrl = `${baseUrl}/api/interview-panel-sessions/${sessionId}/audio`;
    const form = new FormData();
    const u8 = audioBuffer instanceof Uint8Array ? audioBuffer : new Uint8Array(audioBuffer);
    const blob = new Blob([u8], { type: 'audio/webm' });
    form.append('file', blob, audioFileName);

    const audioRes = await fetch(audioUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: form,
    });

    if (audioRes.status === 401) {
      const snip = await readErrorSnippet(audioRes);
      logFailure('POST session audio', audioRes.status, snip);
      throw new Error('Session expired while uploading audio. Please sign in again.');
    }
    if (audioRes.status === 413) {
      const snip = await readErrorSnippet(audioRes);
      logFailure('POST session audio', audioRes.status, snip);
      throw new Error('Recording is too large to upload (server limit ~200MB).');
    }
    if (!audioRes.ok) {
      const snip = await readErrorSnippet(audioRes);
      logFailure('POST session audio', audioRes.status, snip);
      throw new Error(`Could not upload recording (${audioRes.status}).`);
    }
  }

  return { sessionId };
}

module.exports = {
  secondsToHMS,
  persistInterviewSession,
};

/**
 * Deepgram WebSocket streaming transcription service.
 * Supports multiple connections (e.g. interviewer + candidate).
 */

const { createClient } = require('@deepgram/sdk');

const ENCODING = 'linear16';
const KEEP_ALIVE_INTERVAL_MS = 5000;

const connections = new Map();

/**
 * Create a Deepgram live transcription connection.
 * @param {string} id - Unique connection ID (e.g. 'interviewer', 'candidate')
 * @param {number} sampleRate - Audio sample rate (e.g. 44100)
 * @param {Function} onTranscript - Called with (text, isFinal) when transcript is received
 * @param {Function} onError - Called with (error) on errors
 * @returns {Promise<{send: Function, stop: Function}>} - Connection handle
 */
async function createConnection(id, sampleRate, onTranscript, onError, language = 'en-US') {
  const apiKey = process.env.DEEPGRAM_API_KEY;
  if (!apiKey) {
    const err = new Error('DEEPGRAM_API_KEY environment variable is not set');
    if (onError) onError(err);
    return null;
  }

  const rate = sampleRate || 44100;
  const MAX_CONNECT_ATTEMPTS = 3;
  const CONNECT_RETRY_DELAY_MS = 3000;

  // Map standard 2-letter codes to region tags for Deepgram stability
  let dgLanguage = language || 'en-US';
  if (dgLanguage === 'en') dgLanguage = 'en-US';
  if (dgLanguage === 'zh') dgLanguage = 'zh-CN';
  if (dgLanguage === 'pt') dgLanguage = 'pt-BR';

  console.log('[deepgram] Starting connection', id, 'sample_rate=' + rate, 'language=' + dgLanguage);

  for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt++) {
  try {
    const deepgram = createClient(apiKey);
    const connection = deepgram.listen.live({
      model: 'nova-2',
      language: dgLanguage,
      smart_format: true,
      interim_results: true,
      encoding: ENCODING,
      sample_rate: rate,
    });

    let keepAliveInterval = null;

    connection.on('open', () => {
      console.log('[deepgram]', id, 'connected');
      keepAliveInterval = setInterval(() => {
        if (connection?.keepAlive) {
          try { connection.keepAlive(); } catch (_) {}
        }
      }, KEEP_ALIVE_INTERVAL_MS);
    });

    connection.on('Results', (data) => {
      if (data.channel?.alternatives?.[0]) {
        const transcript = data.channel.alternatives[0].transcript?.trim();
        if (transcript) {
          const isFinal = data.is_final === true || data.speech_final === true;
          if (onTranscript) onTranscript(transcript, isFinal);
        }
      }
    });

    connection.on('error', (err) => {
      console.error('[deepgram]', id, 'error:', err);
      if (onError) onError(err);
    });

    connection.on('close', () => {
      if (keepAliveInterval) {
        clearInterval(keepAliveInterval);
      }
      connections.delete(id);
    });

    connections.set(id, { connection, keepAliveInterval: () => keepAliveInterval });

    return {
      send: (audioData) => {
        try {
          const buffer = Buffer.isBuffer(audioData)
            ? audioData
            : Buffer.from(audioData instanceof ArrayBuffer ? new Uint8Array(audioData) : audioData);
          if (buffer.length > 0) connection.send(buffer);
        } catch (err) {
          if (onError) onError(err);
        }
      },
      stop: async () => {
        if (keepAliveInterval) clearInterval(keepAliveInterval);
        try {
          connection.finish?.();
          connection.requestClose?.();
        } catch (_) {}
        connections.delete(id);
      },
    };
  } catch (err) {
    console.error('[deepgram] Failed to start', id, 'attempt', attempt, err);
    if (attempt < MAX_CONNECT_ATTEMPTS && /timeout|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|network/i.test(String(err.message || err))) {
      await new Promise((r) => setTimeout(r, CONNECT_RETRY_DELAY_MS));
    } else {
      if (onError) onError(err);
      return null;
    }
  }
  }
  return null;
}

/**
 * Legacy single-connection API (for non-both modes).
 */
async function startDeepgramConnection(sampleRate, onTranscript, onError, onStatus, language) {
  const conn = await createConnection('default', sampleRate, onTranscript, onError, language);
  if (!conn) return false;
  connections.set('default', conn);
  return true;
}

function sendAudioChunk(audioData) {
  const conn = connections.get('default');
  if (conn?.send) conn.send(audioData);
}

async function stopDeepgramConnection() {
  const conn = connections.get('default');
  if (conn?.stop) await conn.stop();
  connections.delete('default');
}

module.exports = {
  createConnection,
  startDeepgramConnection,
  sendAudioChunk,
  stopDeepgramConnection,
};

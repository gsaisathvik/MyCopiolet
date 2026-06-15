/**
 * AI answer generator using OpenAI GPT.
 * Detects interview questions and generates short answers.
 */

const OpenAI = require('openai');

const openaiClient = process.env.OPENAI_API_KEY
  ? new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      timeout: 90000,
      maxRetries: 4,
    })
  : null;

const groqClient = process.env.GROQ_API_KEY
  ? new OpenAI({
      apiKey: process.env.GROQ_API_KEY,
      baseURL: 'https://api.groq.com/openai/v1',
      timeout: 90000,
      maxRetries: 4,
    })
  : null;

let openaiFailed = false;
let groqFailed = false;

function getClientAndModel(panel) {
  if (groqClient && openaiClient) {
    if (panel === 'a') {
      return { client: openaiClient, model: 'gpt-4o-mini' };
    } else {
      return { client: groqClient, model: 'llama-3.3-70b-versatile' };
    }
  }

  if (groqClient) {
    return { client: groqClient, model: 'llama-3.3-70b-versatile' };
  }

  if (openaiClient) {
    return { client: openaiClient, model: 'gpt-4o-mini' };
  }

  throw new Error('Neither GROQ_API_KEY nor OPENAI_API_KEY environment variable is set');
}

function getOcrClientAndModel() {
  if (openaiClient) {
    return { client: openaiClient, model: 'gpt-4o-mini' };
  }
  if (groqClient) {
    return { client: groqClient, model: 'llama-3.3-70b-versatile' };
  }
  throw new Error('Neither GROQ_API_KEY nor OPENAI_API_KEY environment variable is set');
}

// Patterns that indicate an interview QUESTION (send to OpenAI)
const QUESTION_INDICATORS = [
  /\?$/,                                                    // Ends with ?
  /^(what|how|why|when|where|who|which|can|could|would|do|does|did|is|are|was|were)\b/i,
  /tell me about/i,
  /describe\s/i,
  /explain\s/i,
  /give me an example/i,
  /walk me through/i,
  /talk about/i,
  /tell us about/i,
  /what do you think/i,
  /how would you/i,
  /what's your (experience|approach|opinion)/i,
  /could you (explain|describe|tell)/i,
  /would you (mind|like to)/i,
];

// Patterns that indicate NOT a question - do NOT send to OpenAI
const NON_QUESTION_INDICATORS = [
  /^(okay|ok|yes|yeah|yep|sure|alright|right|good|great|nice|thanks|thank you)/i,
  /^(uh|um|hmm|well|so|and|but|or)\s*$/i,
  /^(hello|hi|hey|good morning|good afternoon|good evening)/i,
  /^(bye|goodbye|see you|thank you for your time)/i,
  /^(i see|i understand|got it|makes sense)/i,
  /^(go ahead|please continue|carry on)/i,
  /^(that's (fine|good|great|interesting))/i,
  /^(no problem|of course|absolutely)/i,
  /^[a-z]{1,3}\s*$/i,  // Very short single words
];

/**
 * Detect if the transcribed text is an interview question worth sending to OpenAI.
 * @param {string} text - Transcribed speech text
 * @returns {boolean}
 */
function isInterviewQuestion(text) {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (trimmed.length < 12) return false;  // Too short to be a real question

  // First: reject non-questions (greetings, acknowledgments, filler)
  if (NON_QUESTION_INDICATORS.some((p) => p.test(trimmed))) return false;

  // Then: must match at least one question indicator
  return QUESTION_INDICATORS.some((pattern) => pattern.test(trimmed));
}

/** US English — matches Answer A panel */
const SYSTEM_PROMPT_A = `You are an expert interview coach. Give highly detailed, comprehensive, and thorough answers in US English that demonstrate a deep and complete understanding of the topic. Focus on explaining the "why" and "how" in depth. Elaborate on key concepts, best practices, underlying architectures, and edge cases to provide complete, top-tier responses. Do NOT use markdown symbols like asterisks (**) or headers (###). Present text cleanly in plain layout. If multiple questions are asked in a list, you MUST answer each question in the list clearly, prefixing each answer with its corresponding number (e.g. 1. [Answer for question 1], 2. [Answer for question 2]) with clean line breaks between them.`;

/** Distinct alternative for Answer B panel */
const SYSTEM_PROMPT_B = `You are an expert interview coach. Give a highly detailed, comprehensive, structured, and deeply understanding answer that offers a genuinely different angle, alternative perspective, or technical emphasis than a typical US-style response. Use international English where natural. Elaborate on key concepts, technical trade-offs, and best practices to provide a complete, high-quality response. Do NOT use markdown symbols like asterisks (**) or headers (###). Present text cleanly in plain layout. If multiple questions are asked in a list, you MUST answer each question in the list clearly, prefixing each answer with its corresponding number (e.g. 1. [Answer for question 1], 2. [Answer for question 2]) with clean line breaks between them.`;

const MAX_RETRIES = 4;
const RETRY_DELAY_MS = 4000;

/**
 * @param {'a'|'b'} panel
 */
function systemPromptForPanel(panel) {
  return panel === 'b' ? SYSTEM_PROMPT_B : SYSTEM_PROMPT_A;
}

/**
 * Generate a short interview answer using GPT with streaming.
 * Retries on network errors for slow/unstable connections.
 * @param {string} question - The interview question
 * @param {'a'|'b'} panel - Answer A vs B (different system prompts)
 * @param {function(string): void} onChunk - Callback for each streamed chunk
 * @param {function(string): void} onRetry - Callback when retrying (e.g. "Retrying...")
 * @returns {Promise<string>} - Full generated answer
 */
async function generateAnswer(question, panel, onChunk = null, onRetry = null, mode = 'normal') {
  let systemPrompt = systemPromptForPanel(panel);
  let maxTokens = 450; // Increased default maxTokens from 80 to 450 for detailed answers without cut-offs
  let queryText = question;
  
  const lines = question.split('\n').map(l => l.trim()).filter(Boolean);
  const questionStarters = /(?:^|\s)(?:what|how|why|who|which|can|could|would|explain|describe|tell me|give me|walk me|reversing)\b/gi;
  const starterMatches = question.match(questionStarters) || [];
  const isMultiQuestion = lines.length > 1 || starterMatches.length > 1 || (question.match(/\?/g) || []).length > 1 || /1\..+2\./.test(question.replace(/\s+/g, ' '));

  if (isMultiQuestion) {
    maxTokens = 1500;
    const questionsList = lines.length > 1 
      ? lines.map((q, idx) => `${idx + 1}. ${q}`).join('\n')
      : question;

    queryText = `The user has asked multiple questions. You MUST answer EACH AND EVERY ONE of the questions individually. Do not skip any question. Do not combine them. Answer them in order, prefixing each answer with its number.

Questions to answer:
${questionsList}

Instructions:
1. Provide a clear, separate answer for each question.
2. Prefix each answer with its corresponding number (e.g., "1. [Answer]", "2. [Answer]").
3. Put clean double line breaks between the answers so they are easy to read.
4. If code is requested, provide the clean code block.
5. You MUST answer all of the questions.`;
  }

  if (mode === 'improvise') {
    systemPrompt = `You are an expert interview coach. Give a highly detailed, comprehensive, deeply understanding, and improvised answer to the question. Focus on explaining the "why" and "how" in depth, and elaborate on key technical trade-offs, architecture, and concepts. Do NOT use markdown formatting symbols such as asterisks (**) or headers (###). Present text cleanly using standard capitalized headings and line breaks, with no markup tags. If multiple questions are asked, you MUST answer each question clearly and in detail, prefixing each answer with its corresponding number (e.g. 1. [Detailed answer for question 1], 2. [Detailed answer for question 2]) with clean line breaks between them.`;
    maxTokens = isMultiQuestion ? 1500 : 600;
  } else if (mode === 'example') {
    systemPrompt = `You are an expert interview coach. Provide a concrete, detailed, real-world scenario example that shows a deep understanding of the question. Make it practical, comprehensive, and easy to understand. Do NOT use markdown formatting symbols such as asterisks (**) or headers (###). Present text cleanly using simple line breaks and plain layout. If multiple questions are asked, you MUST provide examples for each of them, prefixing each example with its corresponding number (e.g. 1. [Example for question 1], 2. [Example for question 2]) with clean line breaks between them.`;
    maxTokens = isMultiQuestion ? 1500 : 600;
  }

  let providers = [];
  if (groqClient && openaiClient) {
    if (openaiFailed) {
      providers = [{ client: groqClient, model: 'llama-3.3-70b-versatile', name: 'Groq' }];
    } else if (groqFailed) {
      providers = [{ client: openaiClient, model: 'gpt-4o-mini', name: 'OpenAI' }];
    } else if (panel === 'a') {
      providers = [
        { client: openaiClient, model: 'gpt-4o-mini', name: 'OpenAI' },
        { client: groqClient, model: 'llama-3.3-70b-versatile', name: 'Groq' }
      ];
    } else {
      providers = [
        { client: groqClient, model: 'llama-3.3-70b-versatile', name: 'Groq' },
        { client: openaiClient, model: 'gpt-4o-mini', name: 'OpenAI' }
      ];
    }
  } else if (groqClient && !groqFailed) {
    providers = [{ client: groqClient, model: 'llama-3.3-70b-versatile', name: 'Groq' }];
  } else if (openaiClient && !openaiFailed) {
    providers = [{ client: openaiClient, model: 'gpt-4o-mini', name: 'OpenAI' }];
  } else {
    throw new Error('Neither GROQ_API_KEY nor OPENAI_API_KEY environment variable is set');
  }

  let lastError = null;
  for (const provider of providers) {
    const { client, model, name } = provider;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const stream = await client.chat.completions.create({
          model: model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: queryText },
          ],
          max_tokens: maxTokens,
          temperature: 0.5,
          stream: true,
        });

        let full = '';
        for await (const chunk of stream) {
          const content = chunk.choices?.[0]?.delta?.content ?? '';
          if (content) {
            full += content;
            if (onChunk) onChunk(full);
          }
        }
        return full.trim();
      } catch (err) {
        lastError = err;
        const isAuthError = err.status === 401 || /key|auth|unauthorized|api_key/i.test(err.message || '');
        if (isAuthError) {
          console.warn(`[ai] Provider ${name} failed with auth/key error, trying fallback...`);
          if (name === 'OpenAI') openaiFailed = true;
          if (name === 'Groq') groqFailed = true;
          break; // Try next provider
        }

        const isRetryable = /timeout|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|EPIPE|ENETUNREACH|network|fetch|socket hang up/i.test(String(err.message || err));
        if (attempt < MAX_RETRIES && isRetryable) {
          if (onRetry) onRetry(`Retrying (${attempt}/${MAX_RETRIES})...`);
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        } else {
          break; // Try next provider
        }
      }
    }
  }
  throw lastError;
}

/**
 * Extract the active question(s) from OCR text.
 * Uses the active text LLM (Groq llama-3.3-70b-versatile or OpenAI gpt-4o-mini).
 * @param {string} ocrText - Recognized text from the screen
 * @returns {Promise<string>} - The extracted question(s) text
 */
async function extractQuestionFromOcrText(ocrText) {
  if (!ocrText || !ocrText.trim()) return '';

  let providers = [];
  if (openaiClient && !openaiFailed) {
    providers.push({ client: openaiClient, model: 'gpt-4o-mini', name: 'OpenAI' });
  }
  if (groqClient && !groqFailed) {
    providers.push({ client: groqClient, model: 'llama-3.3-70b-versatile', name: 'Groq' });
  }

  if (providers.length === 0) {
    throw new Error('Neither GROQ_API_KEY nor OPENAI_API_KEY environment variable is set or working');
  }

  const systemPrompt = `You are a helpful assistant. You will be given OCR text recognized from a user's screen.
Your goal is to look at the OCR text and extract ALL the actual questions/queries that are written on the screen.

Exclude any user interface text from the Teleprompter/Notepad application itself. For example, you MUST ignore:
- "Type a question below or click Capture Background Question to begin"
- "Capture Background Question"
- "Type custom question here"
- "Ask AI", "Clear", "Improvise", "Example"
- Any other button text, titles, or placeholder text from the overlay UI itself.

Exclude any questions or parts of questions that are located in window title bars, browser or editor tab headers (for example, tab names like "what i...", "Untitled", "what is python"), browser URLs, taskbar items, or desktop icon names. Only extract actual questions/queries written inside the main document body, text editor contents, or main page area.
Do NOT construct questions by combining random words from separate desktop icon names or background labels (e.g., if the screen has desktop icons named "What is" and "python" or "Flask", do NOT combine them to extract "what is python"). Only extract questions that are written as continuous, coherent sentences or list items in the main document content.

If the same question appears multiple times on the screen (for example, once in a tab title/header and once in the document body), you MUST deduplicate it and return it only ONCE in the list.

Correct any obvious OCR typos, missing characters, or recognition errors in the questions (for example, if OCR misreads 'javascript' as 'avascri t' or '🗲avascri t', or 'django' as 'djangq', or 'palindrom' as 'alindrom', you MUST correct them to their proper standard spelling like 'javascript', 'django', 'palindrome'). 
When correcting typos, you MUST preserve the original query structure and intent exactly (do NOT change "give me code of..." to "what is..."). Do NOT invent, assume, or add any new questions that were not actually written on the screen (do NOT add "Give me code of an anagram"). Do NOT include any annotations, commentary, or explanation of your corrections (such as "corrected to", "corrected spelling of", or "Note:..."). Just output the final corrected question text directly.

The output MUST contain ONLY the final corrected questions, one per line. Do NOT include any introductory text (like "Here are the questions:"), explanatory text, notes (like "Note: ..."), bullet points, or formatting. You MUST output each question on its own separate line using a newline character. Do NOT join them into a single line or paragraph. If you cannot find any questions, return an empty string.`;

  let lastError = null;
  for (const provider of providers) {
    const { client, model, name } = provider;
    try {
      const response = await client.chat.completions.create({
        model: model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `Here is the OCR text from the screen:\n\n${ocrText}` },
        ],
        max_tokens: 250,
        temperature: 0.1,
      });

      return response.choices?.[0]?.message?.content?.trim() || '';
    } catch (err) {
      lastError = err;
      console.warn(`[ocr] Provider ${name} failed to extract question:`, err.message);
      const isAuthError = err.status === 401 || /key|auth|unauthorized|api_key/i.test(err.message || '');
      if (isAuthError) {
        if (name === 'OpenAI') openaiFailed = true;
        if (name === 'Groq') groqFailed = true;
      }
      // Try next provider
    }
  }
  throw lastError;
}

/**
 * Generate notes from the transcript in the target language.
 * @param {string} transcript - The transcribed speech text
 * @param {string} spokenLanguage - Spoken language name/code
 * @param {string} targetLanguage - Target notes language name/code
 * @returns {Promise<string>} - Generated notes
 */
async function generateNotes(transcript, spokenLanguage, targetLanguage) {
  if (!transcript || !transcript.trim()) {
    return 'No transcript available to generate notes.';
  }

  let providers = [];
  if (openaiClient && !openaiFailed) {
    providers.push({ client: openaiClient, model: 'gpt-4o-mini', name: 'OpenAI' });
  }
  if (groqClient && !groqFailed) {
    providers.push({ client: groqClient, model: 'llama-3.3-70b-versatile', name: 'Groq' });
  }

  if (providers.length === 0) {
    throw new Error('Neither GROQ_API_KEY nor OPENAI_API_KEY environment variable is set');
  }

  const systemPrompt = `You are an expert AI meeting assistant.
Your goal is to write notes of exactly what the user spoke. Translate and format the spoken words into polished, highly readable notes.
The transcript was spoken in "${spokenLanguage}".
You MUST generate the notes completely in "${targetLanguage}".

CRITICAL INSTRUCTIONS:
1. Write the notes directly, capturing the user's spoken content.
2. NEVER describe the speaker in the third person. Do NOT use words like "The speaker", "The user", "The applicant", "The presenter", "The candidate", "The meeting commenced", or similar.
3. Write using the exact same first-person perspective ('I', 'me', 'my', 'we') as the speaker, or as direct bulleted statements of the spoken ideas.
4. Do NOT use meeting summary templates. Do NOT write sections like "Executive Summary", "Key Points & Details", "Summary of QA / Discussion", "Action Items & Next Steps" unless they were explicitly spoken.
5. If the transcript is brief or simple, just clean it up (correcting grammar, typos, punctuation) and write it down directly in the first person, translated into the target language.
6. If the transcript is long or complex, organize it into logical sections with clean headers, but maintain the first-person perspective or direct action/statement style throughout.`;

  const queryText = `Here is the transcript of what was spoken:\n\n${transcript}\n\nPlease generate the notes in "${targetLanguage}".`;

  let lastError = null;
  for (const provider of providers) {
    const { client, model, name } = provider;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await client.chat.completions.create({
          model: model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: queryText },
          ],
          max_tokens: 1500,
          temperature: 0.5,
        });

        return response.choices?.[0]?.message?.content?.trim() || '';
      } catch (err) {
        lastError = err;
        const isAuthError = err.status === 401 || /key|auth|unauthorized|api_key/i.test(err.message || '');
        if (isAuthError) {
          if (name === 'OpenAI') openaiFailed = true;
          if (name === 'Groq') groqFailed = true;
          break;
        }

        const isRetryable = /timeout|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|EPIPE|ENETUNREACH|network|fetch|socket hang up/i.test(String(err.message || err));
        if (attempt < MAX_RETRIES && isRetryable) {
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        } else {
          break;
        }
      }
    }
  }
  throw lastError;
}

/**
 * Generate constructive feedback from the transcript in the target language.
 * @param {string} transcript - The transcribed speech text
 * @param {string} spokenLanguage - Spoken language name/code
 * @param {string} targetLanguage - Target notes language name/code
 * @returns {Promise<string>} - Generated feedback
 */
async function generateFeedback(transcript, spokenLanguage, targetLanguage) {
  if (!transcript || !transcript.trim()) {
    return 'No transcript available to generate feedback.';
  }

  let providers = [];
  if (openaiClient && !openaiFailed) {
    providers.push({ client: openaiClient, model: 'gpt-4o-mini', name: 'OpenAI' });
  }
  if (groqClient && !groqFailed) {
    providers.push({ client: groqClient, model: 'llama-3.3-70b-versatile', name: 'Groq' });
  }

  if (providers.length === 0) {
    throw new Error('Neither GROQ_API_KEY nor OPENAI_API_KEY environment variable is set');
  }

  const systemPrompt = `You are an expert interview coach.
Analyze the transcript of the user's speech (spoken in "${spokenLanguage}").
Provide constructive feedback with Key Strengths and Areas to Improve in "${targetLanguage}".
Do NOT use asterisks (**) or markdown headers with hashes (###) if they break plain layout. Present the feedback clearly using standard plain text layout.`;

  const queryText = `Here is the transcript of the user's speech:\n\n${transcript}\n\nPlease analyze it and return the feedback in "${targetLanguage}".`;

  let lastError = null;
  for (const provider of providers) {
    const { client, model, name } = provider;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await client.chat.completions.create({
          model: model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: queryText },
          ],
          max_tokens: 800,
          temperature: 0.5,
        });

        return response.choices?.[0]?.message?.content?.trim() || '';
      } catch (err) {
        lastError = err;
        const isAuthError = err.status === 401 || /key|auth|unauthorized|api_key/i.test(err.message || '');
        if (isAuthError) {
          if (name === 'OpenAI') openaiFailed = true;
          if (name === 'Groq') groqFailed = true;
          break;
        }

        const isRetryable = /timeout|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|EPIPE|ENETUNREACH|network|fetch|socket hang up/i.test(String(err.message || err));
        if (attempt < MAX_RETRIES && isRetryable) {
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        } else {
          break;
        }
      }
    }
  }
  throw lastError;
}

/**
 * Generate structured meeting summary notes from the transcript in the target language.
 * @param {string} transcript - The transcribed speech text
 * @param {string} spokenLanguage - Spoken language name/code
 * @param {string} targetLanguage - Target notes language name/code
 * @returns {Promise<string>} - Generated structured meeting summary notes
 */
async function generateAiNotes(transcript, spokenLanguage, targetLanguage) {
  if (!transcript || !transcript.trim()) {
    return 'No transcript available to generate AI notes.';
  }

  let providers = [];
  if (openaiClient && !openaiFailed) {
    providers.push({ client: openaiClient, model: 'gpt-4o-mini', name: 'OpenAI' });
  }
  if (groqClient && !groqFailed) {
    providers.push({ client: groqClient, model: 'llama-3.3-70b-versatile', name: 'Groq' });
  }

  if (providers.length === 0) {
    throw new Error('Neither GROQ_API_KEY nor OPENAI_API_KEY environment variable is set');
  }

  const systemPrompt = `You are an expert AI secretary and meeting assistant.
Your goal is to analyze the meeting transcript and generate structured, comprehensive meeting notes.
The transcript was spoken in "${spokenLanguage}".
You MUST generate the notes completely in "${targetLanguage}".

Please structure the notes with the following sections:
1. Executive Summary: A high-level overview of what was discussed.
2. Key Points & Details: A detailed bulleted list of the main points, concepts, and details mentioned.
3. Summary of QA / Discussion: A summary of any discussions held, questions asked, or self-directed statements.
4. Action Items & Next Steps: A list of any proposed tasks, decisions, or action items discussed.`;

  const queryText = `Here is the transcript of what was spoken:\n\n${transcript}\n\nPlease generate the structured meeting notes in "${targetLanguage}".`;

  let lastError = null;
  for (const provider of providers) {
    const { client, model, name } = provider;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        const response = await client.chat.completions.create({
          model: model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: queryText },
          ],
          max_tokens: 1500,
          temperature: 0.5,
        });

        return response.choices?.[0]?.message?.content?.trim() || '';
      } catch (err) {
        lastError = err;
        const isAuthError = err.status === 401 || /key|auth|unauthorized|api_key/i.test(err.message || '');
        if (isAuthError) {
          if (name === 'OpenAI') openaiFailed = true;
          if (name === 'Groq') groqFailed = true;
          break;
        }

        const isRetryable = /timeout|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED|EPIPE|ENETUNREACH|network|fetch|socket hang up/i.test(String(err.message || err));
        if (attempt < MAX_RETRIES && isRetryable) {
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        } else {
          break;
        }
      }
    }
  }
  throw lastError;
}

module.exports = {
  isInterviewQuestion,
  generateAnswer,
  extractQuestionFromOcrText,
  generateNotes,
  generateFeedback,
  generateAiNotes,
};

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const multer = require('multer');
require('dotenv').config();

const db = require('./db');

const app = express();
const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'fallback-secret-for-jwt-development';

// Ensure uploads folder exists
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Middlewares
app.use(cors());
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));

// Request Logger
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// Serve uploaded audio files
app.use('/uploads', express.static(UPLOADS_DIR));

// JWT Authentication Middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  if (!token) {
    return res.status(401).json({ error: { message: 'Access denied. Token missing.' } });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      console.warn('JWT verification failed:', err.message);
      return res.status(401).json({ error: { message: 'Session expired or invalid token. Please login again.', code: 'UNAUTHORIZED' } });
    }
    req.user = user;
    next();
  });
}

// ----------------- ROUTES -----------------

// 1. Auth: User Register
app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, name } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: { message: 'Email and password are required.' } });
    }

    const existingUser = await db.getUserByEmail(email);
    if (existingUser) {
      return res.status(400).json({ error: { message: 'Email is already registered.' } });
    }

    const user = await db.createUser(email, password, name);
    res.status(201).json({ message: 'User registered successfully', user });
  } catch (err) {
    console.error('Registration error:', err.message);
    res.status(500).json({ error: { message: 'Internal server error.' } });
  }
});

// 2. Auth: User Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: { message: 'Email and password are required.' } });
    }

    const user = await db.getUserByEmail(email);
    if (!user) {
      return res.status(401).json({ error: { message: 'Invalid email or password.' } });
    }

    const isValidPassword = bcrypt.compareSync(password, user.password);
    if (!isValidPassword) {
      return res.status(401).json({ error: { message: 'Invalid email or password.' } });
    }

    // Generate JWT Token (valid for 30 days)
    const token = jwt.sign(
      { userId: user.id || user._id, email: user.email, name: user.name },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({
      token,
      user: {
        id: user.id || user._id,
        email: user.email,
        name: user.name
      }
    });
  } catch (err) {
    console.error('Login error:', err.message);
    res.status(500).json({ error: { message: 'Internal server error during authentication.' } });
  }
});

// 3. Profiles: Get Role & Skills
app.get('/api/profiles/role-skills', authenticateToken, async (req, res) => {
  try {
    const query = req.query.q || '';
    const result = await db.searchRolesAndSkills(query);
    res.json(result);
  } catch (err) {
    console.error('Role & skills lookup error:', err.message);
    res.status(500).json({ error: { message: 'Failed to retrieve roles and skills.' } });
  }
});

// 4. Session Persistence: Create Session
app.post('/api/interview-panel-sessions', authenticateToken, async (req, res) => {
  try {
    const sessionData = req.body;
    if (!sessionData) {
      return res.status(400).json({ error: { message: 'Session data is required.' } });
    }

    const newSession = await db.createSession(sessionData, req.user.userId);
    res.status(201).json({
      ok: true,
      message: 'Session created successfully.',
      session: {
        id: newSession.id,
        title: newSession.title
      }
    });
  } catch (err) {
    console.error('Create session error:', err.message);
    res.status(500).json({ error: { message: 'Failed to save interview session metadata.' } });
  }
});

// Multer Storage Setup for Audio Files
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.webm';
    const baseName = `${req.params.id}_audio_${Date.now()}`;
    cb(null, `${baseName}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024 } // 200MB max file size limit
});

// 5. Session Persistence: Upload Audio Recording
app.post('/api/interview-panel-sessions/:id/audio', authenticateToken, upload.single('file'), async (req, res) => {
  try {
    const sessionId = req.params.id;
    if (!req.file) {
      return res.status(400).json({ error: { message: 'Audio file is missing.' } });
    }

    const relativePath = `uploads/${req.file.filename}`;
    await db.updateSessionAudio(sessionId, relativePath);

    console.log(`[Audio Upload] Saved audio for session ${sessionId} to ${req.file.path}`);
    res.json({
      ok: true,
      message: 'Audio recording uploaded successfully.',
      audioUrl: `http://localhost:${PORT}/${relativePath}`
    });
  } catch (err) {
    console.error('Audio upload error:', err.message);
    // Cleanup file if error occurred
    if (req.file && fs.existsSync(req.file.path)) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
    }
    res.status(500).json({ error: { message: err.message || 'Failed to upload session audio.' } });
  }
});

// 6. Session Persistence: Retrieve Past Sessions
app.get('/api/interview-panel-sessions', authenticateToken, async (req, res) => {
  try {
    const sessions = await db.getSessionsByUser(req.user.userId);
    res.json({ sessions });
  } catch (err) {
    console.error('Retrieve sessions error:', err.message);
    res.status(500).json({ error: { message: 'Failed to retrieve past interview sessions.' } });
  }
});

// 7. Teleprompter: Get all questions (metadata only)
app.get('/api/teleprompter/questions', authenticateToken, async (req, res) => {
  try {
    const questions = await db.getTeleprompterQuestions(req.user.userId);
    res.json({ questions });
  } catch (err) {
    console.error('Retrieve teleprompter questions error:', err.message);
    res.status(500).json({ error: { message: 'Failed to retrieve teleprompter questions.' } });
  }
});

// 8. Teleprompter: Get single question with full versions
app.get('/api/teleprompter/questions/:id', authenticateToken, async (req, res) => {
  try {
    const question = await db.getTeleprompterQuestionDetail(req.user.userId, req.params.id);
    if (!question) {
      return res.status(404).json({ error: { message: 'Question not found.' } });
    }
    res.json({ question });
  } catch (err) {
    console.error('Retrieve teleprompter question detail error:', err.message);
    res.status(500).json({ error: { message: 'Failed to retrieve question detail.' } });
  }
});

// 9. Teleprompter: Create a new question and its version 1
app.post('/api/teleprompter/questions', authenticateToken, async (req, res) => {
  try {
    const { text, content, type } = req.body;
    if (!text || !content) {
      return res.status(400).json({ error: { message: 'Text and content are required.' } });
    }
    const question = await db.createTeleprompterQuestion(req.user.userId, text, content, type || 'normal');
    res.status(201).json({ ok: true, question });
  } catch (err) {
    console.error('Create teleprompter question error:', err.message);
    res.status(500).json({ error: { message: 'Failed to create teleprompter question.' } });
  }
});

// 10. Teleprompter: Add new version to existing question
app.post('/api/teleprompter/questions/:id/versions', authenticateToken, async (req, res) => {
  try {
    const { content, type } = req.body;
    if (!content || !type) {
      return res.status(400).json({ error: { message: 'Content and type are required.' } });
    }
    const question = await db.appendTeleprompterVersion(req.user.userId, req.params.id, content, type);
    res.json({ ok: true, question });
  } catch (err) {
    console.error('Add teleprompter version error:', err.message);
    res.status(500).json({ error: { message: 'Failed to append version.' } });
  }
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('Unhandled server error:', err);
  res.status(500).json({ error: { message: 'An unexpected error occurred on the server.' } });
});

// Start Server
app.listen(PORT, () => {
  console.log(`==========================================`);
  console.log(` Copilot Backend Server is online!`);
  console.log(` Port: ${PORT}`);
  console.log(` API URL: http://localhost:${PORT}`);
  console.log(` Database: MongoDB`);
  console.log(` Default User: gsathvik333@gmail.com`);
  console.log(` Default Password: password123`);
  console.log(`==========================================`);
});

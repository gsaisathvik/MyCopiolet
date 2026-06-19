const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const MONGODB_URI = process.env.MONGODB_URI || process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/overlay-ai';

console.log('[db] Connecting to MongoDB at:', MONGODB_URI);
mongoose.connect(MONGODB_URI).then(() => {
  console.log('[db] Connected to MongoDB successfully.');
  seedDb();
}).catch(err => {
  console.error('[db] MongoDB connection error:', err);
});

// User Schema
const UserSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true },
  name: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});

// Session Schema
const SessionSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  tech: { type: String, default: 'Interview' },
  title: { type: String, default: 'Live Session' },
  durationSeconds: { type: Number, default: 0 },
  durationDisplay: { type: String, default: '00:00:00' },
  questionCount: { type: Number, default: 0 },
  rating: { type: Number, default: 0 },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} },
  audioFilePath: { type: String, default: null },
  createdAt: { type: Date, default: Date.now }
});

// Role Schema
const RoleSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true }
});

// Skill Schema
const SkillSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true }
});

// Teleprompter Question Schema with embedded versions
const TeleprompterQuestionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  text: { type: String, required: true },
  versions: [{
    version: { type: Number, required: true },
    type: { type: String, enum: ['normal', 'improvise', 'example'], default: 'normal' },
    content: { type: String, required: true },
    createdAt: { type: Date, default: Date.now }
  }],
  createdAt: { type: Date, default: Date.now }
});

TeleprompterQuestionSchema.index({ userId: 1, createdAt: -1 });

const User = mongoose.model('User', UserSchema);
const Session = mongoose.model('Session', SessionSchema);
const Role = mongoose.model('Role', RoleSchema);
const Skill = mongoose.model('Skill', SkillSchema);
const TeleprompterQuestion = mongoose.model('TeleprompterQuestion', TeleprompterQuestionSchema);

// Automatic DB seeding
async function seedDb() {
  try {
    // 1. Seed Roles
    const roleCount = await Role.countDocuments();
    if (roleCount === 0) {
      console.log('[db] Seeding default roles...');
      const defaultRoles = [
        { name: 'Java Developer' },
        { name: 'Spring Boot Engineer' },
        { name: 'Fullstack Engineer' },
        { name: 'Backend Developer' },
        { name: 'Frontend Developer' },
        { name: 'DevOps Engineer' },
        { name: 'Solution Architect' },
        { name: 'Python Developer' },
        { name: 'Data Engineer' },
        { name: 'QA Automation Engineer' }
      ];
      await Role.insertMany(defaultRoles);
    }

    // 2. Seed Skills
    const skillCount = await Skill.countDocuments();
    if (skillCount === 0) {
      console.log('[db] Seeding default skills...');
      const defaultSkills = [
        { name: 'Java' }, { name: 'Spring Boot' }, { name: 'Microservices' },
        { name: 'REST APIs' }, { name: 'Hibernate / JPA' }, { name: 'JavaScript' },
        { name: 'Node.js' }, { name: 'Express' }, { name: 'React' },
        { name: 'TypeScript' }, { name: 'Python' }, { name: 'Django' },
        { name: 'SQL' }, { name: 'PostgreSQL' }, { name: 'MongoDB' },
        { name: 'AWS' }, { name: 'Docker' }, { name: 'Kubernetes' },
        { name: 'CI/CD' }, { name: 'System Design' },
        { name: 'OOP (Object Oriented Programming)' }, { name: 'Data Structures' },
        { name: 'Algorithms' }
      ];
      await Skill.insertMany(defaultSkills);
    }

    // 3. Seed Default User: gsathvik333@gmail.com / password123
    const userCount = await User.countDocuments();
    if (userCount === 0) {
      console.log('[db] Seeding default user: gsathvik333@gmail.com');
      const hashedPassword = bcrypt.hashSync('password123', 10);
      const defaultUser = new User({
        email: 'gsathvik333@gmail.com',
        password: hashedPassword,
        name: 'Sathvik G'
      });
      await defaultUser.save();
    }
  } catch (err) {
    console.error('[db] Error seeding MongoDB:', err);
  }
}

// Export database operations wrapper
module.exports = {
  User,
  Session,
  Role,
  Skill,
  TeleprompterQuestion,

  // Users
  getUserByEmail: async (email) => {
    return await User.findOne({ email: email.toLowerCase() });
  },

  createUser: async (email, password, name = '') => {
    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) {
      throw new Error('User already exists');
    }
    const hashedPassword = bcrypt.hashSync(password, 10);
    const newUser = new User({
      email: email.toLowerCase(),
      password: hashedPassword,
      name
    });
    await newUser.save();
    return { id: newUser._id, email: newUser.email, name: newUser.name };
  },

  // Role & Skills lookup
  searchRolesAndSkills: async (query) => {
    const q = (query || '').toLowerCase().trim();
    if (!q) {
      const roles = await Role.find({});
      const skills = await Skill.find({});
      return { roles, skills };
    }
    const roles = await Role.find({ name: { $regex: q, $options: 'i' } });
    const skills = await Skill.find({ name: { $regex: q, $options: 'i' } });
    return { roles, skills };
  },

  // Sessions
  createSession: async (sessionData, userId) => {
    const newSession = new Session({
      id: 'session_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9),
      userId,
      tech: sessionData.tech || 'Interview',
      title: sessionData.title || 'Live Session',
      durationSeconds: Number(sessionData.durationSeconds) || 0,
      durationDisplay: sessionData.durationDisplay || '00:00:00',
      questionCount: Number(sessionData.questionCount) || 0,
      rating: Number(sessionData.rating) || 0,
      payload: sessionData.payload || {},
      audioFilePath: null
    });
    await newSession.save();
    return newSession;
  },

  updateSessionAudio: async (sessionId, audioPath) => {
    const session = await Session.findOne({ id: sessionId });
    if (!session) {
      throw new Error('Session not found');
    }
    session.audioFilePath = audioPath;
    await session.save();
    return session;
  },

  getSessionsByUser: async (userId) => {
    return await Session.find({ userId })
      .sort({ createdAt: -1 });
  },

  // Teleprompter Helpers
  getTeleprompterQuestions: async (userId) => {
    return await TeleprompterQuestion.find({ userId })
      .select('text createdAt versions.version versions.type versions.createdAt')
      .sort({ createdAt: -1 });
  },

  getTeleprompterQuestionDetail: async (userId, questionId) => {
    return await TeleprompterQuestion.findOne({ _id: questionId, userId });
  },

  createTeleprompterQuestion: async (userId, text, content, type = 'normal') => {
    const newQuestion = new TeleprompterQuestion({
      userId,
      text,
      versions: [{
        version: 1,
        type,
        content
      }]
    });
    await newQuestion.save();
    return newQuestion;
  },

  appendTeleprompterVersion: async (userId, questionId, content, type) => {
    const question = await TeleprompterQuestion.findOne({ _id: questionId, userId });
    if (!question) {
      throw new Error('Question not found');
    }
    const nextVal = question.versions.length + 1;
    question.versions.push({
      version: nextVal,
      type,
      content
    });
    await question.save();
    return question;
  }
};
